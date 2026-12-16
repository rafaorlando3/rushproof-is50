/// B4 Embedded Python for RushProof. Synthetic sample data only. No stock change.
/// DecideJson picks the first eligible lot: same SKU and warehouse, quantity > 0,
/// available_on <= as_of (null counts as stored, like the native query),
/// expires_on > ship_by + 21 days (strict cutoff), then earliest expiry, then lot id.
/// DecideJson never imports iris, so tests/test_embedded_expiry.py runs this exact body offline.
/// DecideFromInventory runs the same decision on SC_Data.ProductInventory inside IRIS.
/// CompareWithNative and CompareAll confront it with RushProof.LotREST.Find on the same rows. Read only.
/// SelfTest replays XData SampleCases inside IRIS. The native route and the installer are untouched.
Class RushProof.ExpiryDecision Extends %RegisteredObject
{

ClassMethod DecideJson(payload As %String) As %String [ Language = python ]
{
    import json
    import math
    import re
    from datetime import date, timedelta

    iso_day = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")

    def parse_day(value):
        if not isinstance(value, str) or iso_day.fullmatch(value) is None:
            return None
        try:
            parsed = date.fromisoformat(value)
        except ValueError:
            return None
        return parsed if parsed.isoformat() == value else None

    def dump(body):
        return json.dumps(body, sort_keys=True, separators=(",", ":"), allow_nan=False)

    def invalid(error):
        return dump({"status": "invalid_request", "error": error})

    def bad_key(value):
        return not isinstance(value, str) or value == "" or len(value) > 80

    try:
        request = json.loads(payload)
    except (TypeError, ValueError):
        return invalid("payload must be a JSON object")
    if not isinstance(request, dict):
        return invalid("payload must be a JSON object")

    sku = request.get("sku")
    warehouse = request.get("warehouse")
    as_of = request.get("as_of")
    ship_by = request.get("ship_by")
    if ship_by is None or ship_by == "":
        ship_by = as_of

    if bad_key(sku) or bad_key(warehouse):
        return invalid("sku and warehouse are required")
    as_of_day = parse_day(as_of)
    ship_day = parse_day(ship_by)
    if as_of_day is None or ship_day is None:
        return invalid("as_of and ship_by must be ISO dates")
    if ship_day < as_of_day:
        return invalid("ship_by must be on or after as_of")
    try:
        cutoff_day = ship_day + timedelta(days=21)
    except OverflowError:
        return invalid("ship_by is out of range")
    lots = request.get("lots")
    if not isinstance(lots, list):
        return invalid("lots must be a list")

    rejected = {
        "expires_on_or_before_cutoff": 0,
        "expiry_unknown": 0,
        "invalid_record": 0,
        "not_available_yet": 0,
        "not_positive": 0,
        "other_sku_or_warehouse": 0,
    }
    boundary = []
    eligible = []
    for lot in lots:
        if not isinstance(lot, dict):
            rejected["invalid_record"] += 1
            continue
        lot_id = lot.get("lot_id")
        if not isinstance(lot_id, str) or not lot_id.strip():
            rejected["invalid_record"] += 1
            continue
        if lot.get("sku") != sku or lot.get("warehouse") != warehouse:
            rejected["other_sku_or_warehouse"] += 1
            continue
        quantity = lot.get("quantity")
        if isinstance(quantity, bool) or not isinstance(quantity, (int, float)):
            rejected["invalid_record"] += 1
            continue
        if isinstance(quantity, float) and not math.isfinite(quantity):
            rejected["invalid_record"] += 1
            continue
        if quantity <= 0:
            rejected["not_positive"] += 1
            continue
        available_unknown = lot.get("available_on") is None
        if not available_unknown:
            available_day = parse_day(lot.get("available_on"))
            if available_day is None:
                rejected["invalid_record"] += 1
                continue
            if available_day > as_of_day:
                rejected["not_available_yet"] += 1
                continue
        if lot.get("expires_on") is None:
            rejected["expiry_unknown"] += 1
            continue
        expires_day = parse_day(lot.get("expires_on"))
        if expires_day is None:
            rejected["invalid_record"] += 1
            continue
        if expires_day <= cutoff_day:
            rejected["expires_on_or_before_cutoff"] += 1
            if expires_day == cutoff_day:
                boundary.append(lot_id)
            continue
        eligible.append((expires_day, lot_id.upper(), lot_id, quantity, available_unknown))

    eligible.sort(key=lambda item: item[:3])
    result = {
        "sku": sku,
        "warehouse": warehouse,
        "as_of": as_of,
        "ship_by": ship_by,
        "cutoff_exclusive": cutoff_day.isoformat(),
    }
    evidence = {
        "engine": "RushProof.ExpiryDecision.DecideJson",
        "rule": "available_on <= as_of and expires_on > ship_by + 21 days",
        "considered": len(lots),
        "eligible": len(eligible),
        "rejected": rejected,
        "boundary_excluded": sorted(boundary)[:10],
        "boundary_excluded_count": len(boundary),
        "chosen_available_on_unknown": False,
    }
    if eligible:
        expires_day, _, lot_id, quantity, available_unknown = eligible[0]
        result["status"] = "eligible"
        result["lot_id"] = lot_id
        result["expires_on"] = expires_day.isoformat()
        result["quantity"] = quantity
        evidence["chosen_available_on_unknown"] = available_unknown
    else:
        result["status"] = "no_eligible_lot"
        result["lot_id"] = None
        result["expires_on"] = None
        result["quantity"] = None
    result["evidence"] = evidence
    return dump(result)
}

ClassMethod DecideFromInventory(sku As %String, warehouse As %String, asOf As %String, shipBy As %String = "") As %String [ Language = python ]
{
    import json
    import iris

    def number(value):
        if value is None or isinstance(value, bool):
            return None
        if isinstance(value, (int, float)):
            return value
        try:
            parsed = float(str(value))
        except ValueError:
            return None
        return int(parsed) if parsed.is_integer() else parsed

    request = {"sku": sku, "warehouse": warehouse, "as_of": asOf, "ship_by": shipBy, "lots": []}
    sql = (
        "SELECT uid, TO_CHAR(expirationDate,'YYYY-MM-DD'), quantity, TO_CHAR(storageDate,'YYYY-MM-DD') "
        "FROM SC_Data.ProductInventory WHERE productId = ? AND siteLocationId = ?"
    )
    try:
        rows = list(iris.sql.exec(sql, sku, warehouse))
    except Exception as exc:
        failure = {
            "status": "unavailable",
            "error": "inventory query failed: " + type(exc).__name__,
            "sku": sku,
            "warehouse": warehouse,
            "as_of": asOf,
            "ship_by": shipBy or asOf,
        }
        return json.dumps(failure, sort_keys=True, separators=(",", ":"))
    for row in rows:
        request["lots"].append({
            "lot_id": None if row[0] is None else str(row[0]),
            "sku": sku,
            "warehouse": warehouse,
            "quantity": number(row[2]),
            "available_on": row[3] or None,
            "expires_on": row[1] or None,
        })
    return iris.cls("RushProof.ExpiryDecision").DecideJson(json.dumps(request))
}

/// Parity against the native ObjectScript lookup on the same SCO rows. Read only.
ClassMethod CompareWithNative(sku As %String, warehouse As %String, asOf As %String, shipBy As %String = "") As %String
{
    if shipBy="" { set shipBy=asOf }
    set result = {"sku":(sku),"warehouse":(warehouse),"as_of":(asOf),"ship_by":(shipBy)}
    if '##class(RushProof.LotREST).ParseDate(asOf,.asOfDate)||'##class(RushProof.LotREST).ParseDate(shipBy,.shipDate)||(shipDate<asOfDate) {
        do result.%Set("match",0,"boolean"),result.%Set("reason","request rejected before lookup")
        quit result.%ToJSON()
    }
    set native = ##class(RushProof.LotREST).Find(sku,warehouse,asOf,shipBy,$zdate(shipDate+21,3))
    set embedded = ##class(%DynamicObject).%FromJSON(..DecideFromInventory(sku,warehouse,asOf,shipBy))
    set fields = $listbuild("status","lot_id","expires_on","quantity","cutoff_exclusive")
    set diff = []
    for i=1:1:$listlength(fields) {
        set key = $list(fields,i)
        if native.%Get(key)'=embedded.%Get(key) { do diff.%Push(key) }
    }
    do result.%Set("match",(diff.%Size()=0),"boolean")
    do result.%Set("differences",diff),result.%Set("native",native),result.%Set("embedded",embedded)
    quit result.%ToJSON()
}

/// Runs CompareWithNative for every SKU and warehouse pair in SC_Data.ProductInventory.
ClassMethod CompareAll(asOf As %String, shipBy As %String = "") As %String
{
    set summary = {"as_of":(asOf),"ship_by":(shipBy),"pairs":0,"mismatches":[]}
    set stmt = ##class(%SQL.Statement).%New()
    set sc = stmt.%Prepare("SELECT DISTINCT %EXACT(productId), %EXACT(siteLocationId) FROM SC_Data.ProductInventory")
    if $SYSTEM.Status.IsError(sc) {
        do summary.%Set("error","inventory query failed")
        quit summary.%ToJSON()
    }
    set rs = stmt.%Execute()
    while rs.%Next() {
        set check = ##class(%DynamicObject).%FromJSON(..CompareWithNative(rs.%GetData(1),rs.%GetData(2),asOf,shipBy))
        set summary.pairs = summary.pairs + 1
        if 'check.match { do summary.mismatches.%Push(check) }
    }
    if rs.%SQLCODE<0 { do summary.%Set("error","inventory scan failed") }
    quit summary.%ToJSON()
}

ClassMethod SelfTest() As %String [ Language = python ]
{
    import json
    import iris

    missing = object()

    def get_path(obj, dotted):
        for part in dotted.split("."):
            if not isinstance(obj, dict) or part not in obj:
                return missing
            obj = obj[part]
        return obj

    xdata = iris.cls("%Dictionary.CompiledXData")._OpenId("RushProof.ExpiryDecision||SampleCases")
    try:
        stream = xdata.Data
    except AttributeError:
        return json.dumps({"cases": 0, "passed": 0, "failed": [{"case": "*", "reason": "SampleCases not compiled"}]})
    chunks = []
    while not stream.AtEnd:
        chunks.append(stream.Read(32000))
    cases = json.loads("".join(chunks))
    decide = iris.cls("RushProof.ExpiryDecision").DecideJson
    failed = []
    for case in cases:
        got = json.loads(decide(json.dumps(case["input"])))
        for path, want in sorted(case["expect"].items()):
            have = get_path(got, path)
            if have is missing or have != want:
                failed.append({"case": case["name"], "path": path, "want": want,
                               "have": None if have is missing else have})
    names = {item["case"] for item in failed}
    summary = {"cases": len(cases), "passed": len(cases) - len(names), "failed": failed}
    return json.dumps(summary, sort_keys=True, separators=(",", ":"))
}

XData SampleCases [ MimeType = application/json ]
{
[
  {"name": "strict_boundary_excludes_exactly_21_days",
   "input": {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11", "lots": [
     {"lot_id": "L-EDGE", "sku": "PART001", "warehouse": "WH-1", "quantity": 40, "available_on": "2026-12-01", "expires_on": "2027-01-01"},
     {"lot_id": "L-NEXT", "sku": "PART001", "warehouse": "WH-1", "quantity": 12, "available_on": "2026-12-01", "expires_on": "2027-01-02"}]},
   "expect": {"status": "eligible", "lot_id": "L-NEXT", "expires_on": "2027-01-02", "quantity": 12,
              "cutoff_exclusive": "2027-01-01", "evidence.boundary_excluded": ["L-EDGE"]}},
  {"name": "earliest_expiry_then_lot_id",
   "input": {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11", "lots": [
     {"lot_id": "L-B", "sku": "PART001", "warehouse": "WH-1", "quantity": 3, "available_on": "2026-12-01", "expires_on": "2027-01-05"},
     {"lot_id": "L-A", "sku": "PART001", "warehouse": "WH-1", "quantity": 7, "available_on": "2026-12-01", "expires_on": "2027-01-05"},
     {"lot_id": "L-C", "sku": "PART001", "warehouse": "WH-1", "quantity": 9, "available_on": "2026-12-01", "expires_on": "2027-02-01"}]},
   "expect": {"status": "eligible", "lot_id": "L-A", "quantity": 7}},
  {"name": "not_yet_available_is_skipped",
   "input": {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11", "lots": [
     {"lot_id": "L-LATE", "sku": "PART001", "warehouse": "WH-1", "quantity": 50, "available_on": "2026-12-12", "expires_on": "2027-01-03"},
     {"lot_id": "L-NOW", "sku": "PART001", "warehouse": "WH-1", "quantity": 5, "available_on": "2026-12-11", "expires_on": "2027-01-20"}]},
   "expect": {"status": "eligible", "lot_id": "L-NOW", "evidence.rejected.not_available_yet": 1}},
  {"name": "zero_quantity_and_other_scope_are_skipped",
   "input": {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11", "lots": [
     {"lot_id": "L-ZERO", "sku": "PART001", "warehouse": "WH-1", "quantity": 0, "available_on": "2026-12-01", "expires_on": "2027-01-03"},
     {"lot_id": "L-OTHER", "sku": "PART002", "warehouse": "WH-1", "quantity": 9, "available_on": "2026-12-01", "expires_on": "2027-01-03"},
     {"lot_id": "L-WH", "sku": "PART001", "warehouse": "WH-2", "quantity": 9, "available_on": "2026-12-01", "expires_on": "2027-01-03"},
     {"lot_id": "L-OK", "sku": "PART001", "warehouse": "WH-1", "quantity": 4, "available_on": "2026-12-01", "expires_on": "2027-01-30"}]},
   "expect": {"status": "eligible", "lot_id": "L-OK", "evidence.rejected.not_positive": 1,
              "evidence.rejected.other_sku_or_warehouse": 2}},
  {"name": "no_eligible_lot_returns_nulls",
   "input": {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11", "lots": [
     {"lot_id": "L-EDGE", "sku": "PART001", "warehouse": "WH-1", "quantity": 40, "available_on": "2026-12-01", "expires_on": "2027-01-01"},
     {"lot_id": "L-SOON", "sku": "PART001", "warehouse": "WH-1", "quantity": 40, "available_on": "2026-12-01", "expires_on": "2026-12-20"}]},
   "expect": {"status": "no_eligible_lot", "lot_id": null, "expires_on": null, "quantity": null,
              "evidence.rejected.expires_on_or_before_cutoff": 2, "evidence.boundary_excluded": ["L-EDGE"]}},
  {"name": "later_ship_by_moves_the_cutoff",
   "input": {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11", "ship_by": "2026-12-22", "lots": [
     {"lot_id": "L-12", "sku": "PART001", "warehouse": "WH-1", "quantity": 117, "available_on": "2026-12-11", "expires_on": "2027-01-12"},
     {"lot_id": "L-13", "sku": "PART001", "warehouse": "WH-1", "quantity": 117, "available_on": "2026-12-11", "expires_on": "2027-01-13"}]},
   "expect": {"status": "eligible", "lot_id": "L-13", "cutoff_exclusive": "2027-01-12",
              "evidence.boundary_excluded": ["L-12"]}},
  {"name": "unknown_expiry_never_qualifies",
   "input": {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11", "lots": [
     {"lot_id": "L-NOEXP", "sku": "PART001", "warehouse": "WH-1", "quantity": 9, "available_on": "2026-12-01", "expires_on": null}]},
   "expect": {"status": "no_eligible_lot", "evidence.rejected.expiry_unknown": 1}},
  {"name": "unknown_storage_date_counts_as_stored_like_native",
   "input": {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11", "lots": [
     {"lot_id": "L-NULLAVAIL", "sku": "PART001", "warehouse": "WH-1", "quantity": 2, "available_on": null, "expires_on": "2027-01-10"}]},
   "expect": {"status": "eligible", "lot_id": "L-NULLAVAIL", "evidence.chosen_available_on_unknown": true}},
  {"name": "ship_by_before_as_of_is_invalid",
   "input": {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11", "ship_by": "2026-12-10", "lots": []},
   "expect": {"status": "invalid_request", "error": "ship_by must be on or after as_of"}},
  {"name": "malformed_date_is_invalid",
   "input": {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-1", "lots": []},
   "expect": {"status": "invalid_request", "error": "as_of and ship_by must be ISO dates"}}
]
}

}
