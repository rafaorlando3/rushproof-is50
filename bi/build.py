"""Generate a Power BI project from a validated B8 snapshot. No remote calls."""
import argparse
import base64
import json
import zlib
from hashlib import sha256
from pathlib import Path

from bi.dispatch import project

FABRIC = "https://developer.microsoft.com/json-schemas/fabric/"
BASE = FABRIC + "item/report/definition/"
COLUMNS = {
    "Methods": "Method",
    "Orders": "OrderID Order ShipDate Change InPlan:int InFEFO:int Baskets:int Fixed:int",
    "Swaps": "OrderID Order ShipDate Change Baskets:int",
    "Trace": "OrderID Method Part Lot LotID Expiry Units:int",
    "Sales": "OrderID Product Cents:int Quantity:int",
    "Parts": "Part",
    "Stock": "LotID Part Units:int Expiry Expiring:int Valid:int",
    "Earlier": "OrderID ShipDate",
    "Receipts": "ShipmentID Part Supplier Timely:int",
}
INTEGER = "#,0"
PERCENT = "0.0%"
USD = '"$"#,0.00'
MEASURES = {
    "Orders": {
        "Protected": ("SUM(Orders[Fixed])", INTEGER),
        "Other shared": ("[Shared] - [Protected]", INTEGER),
        "Plan only": ('IF(SELECTEDVALUE(Methods[Method]) = "Plan", [Gained])', INTEGER),
        "FEFO only": ('IF(SELECTEDVALUE(Methods[Method]) = "FEFO", [Displaced])', INTEGER),
        "Scope": ("COUNTROWS(Orders)", INTEGER),
        "Proposed": ("SUM(Orders[InPlan])", INTEGER),
        "Baseline": ("SUM(Orders[InFEFO])", INTEGER),
        "Difference": ("[Proposed] - [Baseline]", "+0;-0;0"),
        "Shared": ('COALESCE(CALCULATE(COUNTROWS(Orders), KEEPFILTERS(Orders[Change] = "Shared")), 0)', INTEGER),
        "Gained": ('COALESCE(CALCULATE(COUNTROWS(Orders), KEEPFILTERS(Orders[Change] = "Added")), 0)', INTEGER),
        "Displaced": ('COALESCE(CALCULATE(COUNTROWS(Orders), KEEPFILTERS(Orders[Change] = "Displaced")), 0)', INTEGER),
        "Plan baskets": ("SUMX(Orders, Orders[Baskets] * Orders[InPlan])", INTEGER),
        "FEFO baskets": ("SUMX(Orders, Orders[Baskets] * Orders[InFEFO])", INTEGER),
    },
    "Trace": {
        "Picked": ("IF(ISFILTERED(Swaps), CALCULATE(SUM(Trace[Units]), "
                   "KEEPFILTERS(TREATAS(VALUES(Swaps[OrderID]), Trace[OrderID]))), SUM(Trace[Units]))", INTEGER)
    },
    "Stock": {
        "Near expiry": ("DIVIDE(CALCULATE(SUM(Stock[Units]), Stock[Expiring] = 1), "
                        "CALCULATE(SUM(Stock[Units]), Stock[Valid] = 1))", PERCENT)
    },
    "Sales": {"Order value": ("DIVIDE(SUM(Sales[Cents]), 100)", USD),
              "Realized revenue": ("BLANK()", USD)},
    "Earlier": {"Past due": ("COUNTROWS('Earlier')", INTEGER)},
    "Receipts": {
        "Inbound": ("DISTINCTCOUNT(Receipts[ShipmentID])", INTEGER),
        "On time": ("CALCULATE([Inbound], Receipts[Timely] = 1)", INTEGER),
        "Timeliness": ("DIVIDE(COALESCE([On time], 0), [Inbound])", PERCENT)
    }
}


def emit(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def table(name, rows):
    columns = []
    for token in COLUMNS[name].split():
        key = token.split(":")[0]
        columns.append({"name":key, "dataType":"int64" if token.endswith(":int") else "string",
                        "sourceColumn":key, "summarizeBy":"none"})
    payload = json.dumps(rows, separators=(",", ":")).encode()
    packed = zlib.compress(payload, 9)[2:-4]
    raw = base64.b64encode(packed).decode()
    segments = " & ".join(json.dumps(raw[i:i+16000]) for i in range(0, len(raw), 16000))
    types = ", ".join('{"' + c["name"] + '", ' +
                      ('Int64.Type' if c["dataType"] == "int64" else 'type text') + '}' for c in columns)
    fields = json.dumps([c["name"] for c in columns]).replace("[", "{").replace("]", "}")
    expr = ["let", "    Encoded = " + segments + ",",
            "    Rows = Json.Document(Binary.Decompress(Binary.FromText(Encoded, BinaryEncoding.Base64), Compression.Deflate)),",
            "    Imported = Table.FromRows(Rows, " + fields + "),",
            "    Typed = Table.TransformColumnTypes(Imported, {" + types + '}, "en-US")',
            "in", "    Typed"]
    result = dict(name=name, columns=columns, partitions=[
        dict(name=name, mode="import", source={"type":"m", "expression":expr})])
    if name in MEASURES:
        result["measures"] = [dict(name=k, expression=e, formatString=f)
                              for k,(e,f) in MEASURES[name].items()]
    return result


def model(data, live=False):
    edges = [("Orders", "OrderID", t) for t in ("Swaps","Trace","Sales")]
    edges += [("Parts", "Part", t) for t in ("Stock","Receipts")]
    rels = [dict(name=a+"To"+b, fromTable=b, fromColumn=k, toTable=a, toColumn=k,
                 crossFilteringBehavior="oneDirection", fromCardinality="many", toCardinality="one")
            for a,k,b in edges]
    tables = [table(k, data[k]) for k in COLUMNS]
    if live:
        code = Path(__file__).with_name("check_inventory.pq").read_text().splitlines()
        tables.append(dict(name="LiveCheck", columns=[dict(name="VerifiedLots",dataType="int64",
                           sourceColumn="VerifiedLots",summarizeBy="none")],
                           partitions=[dict(name="LiveCheck",mode="import",source=dict(type="m",expression=code))]))
    return dict(name="RushProof", compatibilityLevel=1600,
                model=dict(culture="en-US", defaultPowerBIDataSourceVersion="powerBI_V3",
                           tables=tables, relationships=rels))


def literal(value):
    if isinstance(value, str):
        text = "'" + value.replace("'", "''") + "'"
    elif isinstance(value, bool):
        text = str(value).lower()
    else:
        text = str(value)+"D"
    return {"expr":{"Literal":{"Value":text}}}


def color(hexcode):
    return {"solid":{"color":literal(hexcode)}}


def props(**kwargs):
    return [{"properties":kwargs}]


def projection(name):
    t, k = name.split(".")
    kind = "Measure" if k in MEASURES.get(t, {}) else "Column"
    col = {"Expression":{"SourceRef":{"Entity":t}}, "Property":k}
    return {"field":{kind:col},"queryRef":name,"nativeQueryRef":k}


def visual(page, n, kind, rect, title, fields, tint="#FFFFFF", ink="#1C1917"):
    key = sha256((page + str(n)).encode()).hexdigest()[:20]
    x,y,w,h = rect
    objects = dict(
        title=props(show=literal(True), text=literal(title), fontColor=color(ink),
                    fontSize=literal(12), bold=literal(True), fontFamily=literal("Segoe UI")),
        general=props(altText=literal(title + ". " + ", ".join(c.split(".")[1] for c in fields))),
        background=props(show=literal(True), color=color(tint), transparency=literal(0)),
        border=props(show=literal(True), color=color("#E3DED6"), radius=literal(12)))
    if kind == "barChart":
        state = {"Category":{"projections":[projection(fields[0])]},
                 "Y":{"projections":[projection(f) for f in fields[1:]]}}
    else:
        state = {"Values":{"projections":[projection(f) for f in fields]}}
    attrs = {}
    if kind == "card":
        attrs = dict(labels=props(color=color(ink), fontSize=literal(26), labelDisplayUnits=literal(1)),
                     categoryLabels=props(show=literal(False)))
    elif kind == "barChart":
        attrs = dict(labels=props(show=literal(True), labelDisplayUnits=literal(1)),
                     legend=props(show=literal(len(fields)>2), position=literal("Top")),
                     valueAxis=props(show=literal(False)), categoryAxis=props(show=literal(True)))
        attrs["dataPoint"] = [{"selector":{"metadata":field}, "properties":{"fill":color(shade)}}
                              for field,shade in zip(fields[1:],["#2C5E4F","#A8C3B8","#1C1917","#9B1C1C"])]
    elif kind == "slicer":
        attrs = dict(data=props(mode=literal("Dropdown")),header=props(show=literal(False)))
    elif kind == "tableEx":
        attrs = dict(columnHeaders=props(fontColor=color("#57534E"),fontSize=literal(11)),
                     grid=props(rowPadding=literal(3), gridVertical=literal(False)),
                     values=props(fontColorPrimary=color("#1C1917"),backColorSecondary=color("#F5F3EF")))
    return {"$schema":BASE+"visualContainer/2.1.0/schema.json", "name":key,
            "position":dict(x=x, y=y, width=w, height=h, z=n*1000, tabOrder=n*1000),
            "visual":dict(visualType=kind, query=dict(queryState=state),
                          visualContainerObjects=objects, objects=attrs, drillFilterOtherVisuals=True)}


def pages():
    decision = [
        ("slicer",(24,20,284,76),"Simulation   /   Order status",["Orders.Change"]),
        ("slicer",(324,20,244,76),"Ship date",["Orders.ShipDate"]),
        ("slicer",(584,20,240,76),"Order",["Orders.Order"]),
        ("slicer",(840,20,416,76),"Trace only   /   Method",["Trace.Method"]),
    ]
    for i,(label,measure) in enumerate([("Orders in scope","Scope"),("Proposed plan","Proposed"),
                                        ("FEFO baseline","Baseline"),("Net change","Difference")]):
        decision.append(("card",(24+i*312,112,296,104),label,["Orders."+measure],
                         "#E6EFEA" if i in (1,3) else "#FFFFFF","#224F43" if i in (1,3) else "#1C1917"))
    decision += [
        ("barChart",(24,232,540,150),"Which promises change?",
         ["Methods.Method","Orders.Protected","Orders.Other shared","Orders.Plan only","Orders.FEFO only"]),
        ("tableEx",(580,232,676,150),"117 PART001 assumed · expiry 13 Jan 2027 unconfirmed · over 21 days",
         ["Orders.Shared","Orders.Gained","Orders.Displaced","Orders.Plan baskets","Orders.FEFO baskets"],"#FCEFD8","#7A4206"),
        ("tableEx",(24,398,472,298),"Select a changed order to inspect its lots",
         ["Swaps.Change","Swaps.ShipDate","Swaps.Order","Swaps.Baskets"]),
        ("tableEx",(512,398,744,298),"Lot evidence   /   Assumed is not physical stock",
         ["Orders.Order","Trace.Method","Trace.Part","Trace.Lot","Trace.Expiry","Trace.Picked"])
    ]
    diag = [
        ("slicer",(24,20,296,76),"02   /   Ship date · sales",["Orders.ShipDate"]),
        ("slicer",(336,20,296,76),"Product · sales",["Sales.Product"]),
        ("slicer",(648,20,296,76),"Part · stock and inbound",["Parts.Part"]),
        ("slicer",(960,20,296,76),"Supplier · inbound only",["Receipts.Supplier"]),
        ("card",(24,112,296,104),"On time · inbound",["Receipts.Timeliness"],"#E6EFEA","#224F43"),
        ("card",(336,112,296,104),"Expiring in 21 days",["Stock.Near expiry"]),
        ("card",(648,112,296,104),"Order value · USD",["Sales.Order value"]),
        ("card",(960,112,296,104),"Past due · before 11 Dec",["Earlier.Past due"],"#FCEFD8","#7A4206"),
        ("tableEx",(24,232,344,344),"Stock   /   valid units only",["Parts.Part","Stock.Near expiry"]),
        ("barChart",(384,232,392,344),"Sales   /   order value, not revenue",["Sales.Product","Sales.Order value"]),
        ("tableEx",(792,232,464,344),"Receipts   /   distinct shipments",["Receipts.Supplier","Receipts.On time","Receipts.Inbound","Receipts.Timeliness"]),
        ("tableEx",(24,592,1232,104),"No invoices. Realized revenue unavailable. Past due means open with no shipment linked, not proven late delivery.",
         ["Earlier.Past due","Sales.Realized revenue"],"#F5F3EF","#57534E")
    ]
    return {"01 Dispatch proof":decision, "02 Diagnostics":diag}


def build(out, data, live=False):
    report = out / "RushProof.Report"
    sm = out / "RushProof.SemanticModel"
    definition = report / "definition"
    emit(out / "RushProof.pbip",{"$schema":FABRIC+"pbip/pbipProperties/1.0.0/schema.json",
        "version":"1.0","artifacts":[{"report":{"path":report.name}}],"settings":{"enableAutoRecovery":True}})
    emit(sm / "definition.pbism",{"$schema":FABRIC+"item/semanticModel/definitionProperties/1.0.0/schema.json",
        "version":"1.0","settings":{}})
    emit(sm / "model.bim", model(data, live))
    emit(report / "definition.pbir",{"$schema":FABRIC+"item/report/definitionProperties/2.0.0/schema.json",
        "version":"4.0","datasetReference":{"byPath":{"path":"../"+sm.name}}})
    emit(definition / "version.json",{"$schema":BASE+"versionMetadata/1.0.0/schema.json","version":"2.0.0"})
    emit(definition / "report.json",{"$schema":BASE+"report/2.0.0/schema.json","themeCollection":{}})
    order = []
    for label, visuals in pages().items():
        pid = sha256(label.encode()).hexdigest()[:20]
        order.append(pid)
        path = definition / "pages" / pid
        emit(path/"page.json",{"$schema":BASE+"page/2.0.0/schema.json","name":pid,"displayName":label,
            "displayOption":"FitToPage","height":720,"width":1280,
            "objects":{"background":props(color=color("#F5F3EF"),transparency=literal(0))}})
        for n, spec in enumerate(visuals):
            v = visual(pid, n, *spec)
            emit(path / "visuals" / v["name"] / "visual.json", v)
    emit(definition / "pages/pages.json",{"$schema":BASE+"pagesMetadata/1.0.0/schema.json",
                                        "pageOrder":order,"activePageName":order[0]})


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("source", type=Path)
    a.add_argument("dataset", type=Path)
    a.add_argument("destination", type=Path)
    a.add_argument("--live", action="store_true", help="Add a mandatory native Health Insight inventory check")
    opts = a.parse_args()
    build(opts.destination, project(opts.source,opts.dataset), live=opts.live)
