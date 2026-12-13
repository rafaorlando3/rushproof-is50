"""Dispatch check before buying: purchase orders due at a warehouse that still miss units (simulation only).

`unlinked`: due purchase orders with units still missing and no shipment line linked to any of their lines.
            Check whether they were dispatched before buying again.
`trace`:    lines of one SKU whose whole remaining balance sits on exactly one Shipped leg to the same
            warehouse with an ETA before the cutoff day. Track that shipment.
A partial conference list, not availability: nothing here says the units exist or will arrive.
Only Delivered legs with a delivery date up to the cutoff, at the same warehouse, reduce what is missing.
Incoherent or ambiguous rows raise ValueError; nothing is guessed. Two queries, read only.
"""
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation

PURCHASE_LINES = """
SELECT po.uid AS po_id, po.supplierId AS supplier_id, po.shipToLocationId AS warehouse_id,
       po.requestedDeliveryDate AS due, pol.uid AS line_id, pol.purchaseOrderId AS line_po_id,
       pol.lineNumber AS line_number, pol.productId AS sku, pol.quantity AS quantity
FROM SC_Data.PurchaseOrder po
JOIN SC_Data.PurchaseOrderLine pol ON pol.purchaseOrderId = po.uid
WHERE po.shipToLocationId = ? AND po.requestedDeliveryDate < ?
"""

SHIPMENT_LINES = """
SELECT l.uid AS shipment_line_id, l.supplyShipmentId AS shipment_id, l.purchaseOrderId AS po_id,
       l.purchaseOrderLineId AS line_id, l.productId AS sku, l.quantityShipped AS quantity,
       s.uid AS shipment_uid, s.supplierId AS supplier_id, s.status AS status,
       s.destinationLocationId AS warehouse_id, s.estimatedTimeOfArrival AS eta, s.deliveredDateTime AS delivered_on
FROM SC_Data.SupplyShipmentLine l
JOIN SC_Data.PurchaseOrder po ON po.uid = l.purchaseOrderId
LEFT JOIN SC_Data.SupplyShipment s ON s.uid = l.supplyShipmentId
WHERE po.shipToLocationId = ? AND po.requestedDeliveryDate < ?
"""


def _sql(text):
    return " ".join(text.split())


def _row(raw):
    return {str(key).lower(): value for key, value in raw.items()}


def _id(value, what):
    text = "" if value is None else str(value).strip()
    if not text:
        raise ValueError(f"{what} has no identity")
    return text


def _day(value, what, required=True):
    if value is None or str(value).strip() == "":
        if required:
            raise ValueError(f"{what} has no date")
        return None
    try:
        return datetime.fromisoformat(str(value).strip()).date().isoformat()
    except ValueError as error:
        raise ValueError(f"{what} has an invalid date: {value}") from error


def _units(value, what):
    try:
        units = Decimal(str(value))
    except (InvalidOperation, TypeError) as error:
        raise ValueError(f"{what} has an invalid quantity: {value}") from error
    if units != units.to_integral_value() or units < 0:
        raise ValueError(f"{what} must be a whole, non-negative quantity: {value}")
    return int(units)


def _keep(store, key, value, what):
    if key in store and store[key] != value:
        raise ValueError(f"Ambiguous duplicate {what}: {key}")
    store[key] = value


def build_dispatch(client, warehouse, as_of, sku, names):
    cutoff = date.fromisoformat(str(as_of)).isoformat()
    before = (date.fromisoformat(cutoff) + timedelta(days=1)).isoformat() + " 00:00:00"
    warehouse = _id(warehouse, "warehouse")
    sku = _id(sku, "sku")
    names = names or {}

    # 1. Purchase order lines due by the cutoff at this warehouse.
    orders, lines, numbers = {}, {}, {}
    for raw in client.query(_sql(PURCHASE_LINES), [warehouse, before]):
        row = _row(raw)
        po = _id(row["po_id"], "purchase order")
        line = _id(row["line_id"], f"purchase order line of {po}")
        if _id(row["line_po_id"], f"purchase order of line {line}") != po:
            raise ValueError(f"Purchase order line {line} belongs to another order")
        due = _day(row["due"], f"purchase order {po}")
        if _id(row["warehouse_id"], f"warehouse of {po}") != warehouse or due > cutoff:
            continue  # defensive: the SQL filter already excludes these
        _keep(orders, po, (_id(row["supplier_id"], f"supplier of {po}"), due), "purchase order")
        number = int(_units(row["line_number"], f"line number of {line}"))
        value = (po, number, _id(row["sku"], f"sku of {line}"), _units(row["quantity"], f"quantity of {line}"))
        _keep(lines, line, value, "purchase order line")
        _keep(numbers, (po, number), line, "line number")

    # 2. Every shipment line linked to those orders, any status and destination.
    legs = {}
    for raw in client.query(_sql(SHIPMENT_LINES), [warehouse, before]):
        row = _row(raw)
        po = _id(row["po_id"], "purchase order of a shipment line")
        if po not in orders:
            continue
        leg = _id(row["shipment_line_id"], f"shipment line of {po}")
        line = None if row.get("line_id") is None or str(row["line_id"]).strip() == "" else str(row["line_id"]).strip()
        known = row.get("shipment_uid") is not None and str(row["shipment_uid"]).strip() != ""
        value = dict(
            po=po, line=line, sku=_id(row["sku"], f"sku of shipment line {leg}"),
            quantity=_units(row["quantity"], f"quantity of shipment line {leg}"),
            shipment=_id(row["shipment_id"], f"shipment of line {leg}") if known else None,
            supplier=_id(row["supplier_id"], f"supplier of shipment line {leg}") if known else None,
            status=str(row["status"]).strip().lower() if known and row["status"] is not None else None,
            warehouse=str(row["warehouse_id"]).strip() if known and row["warehouse_id"] is not None else None,
            eta=_day(row["eta"], f"ETA of shipment line {leg}", required=False) if known else None,
            delivered_on=_day(row["delivered_on"], f"delivery of shipment line {leg}", required=False) if known else None,
        )
        if known and value["supplier"] != orders[po][0]:
            raise ValueError(f"Shipment line {leg} comes from another supplier than order {po}")
        if line is not None:
            if line not in lines or lines[line][0] != po:
                raise ValueError(f"Shipment line {leg} points to a line outside order {po}")
            if lines[line][2] != value["sku"]:
                raise ValueError(f"Shipment line {leg} ships another product than its order line")
        if value["status"] == "delivered" and not value["delivered_on"]:
            raise ValueError(f"Delivered shipment line {leg} has no delivery date")
        _keep(legs, leg, value, "shipment line")

    by_line, linked_orders, orphan = defaultdict(list), set(), defaultdict(set)
    for leg in legs.values():
        linked_orders.add(leg["po"])
        if leg["line"] is not None:
            by_line[leg["line"]].append(leg)
        else:
            orphan[leg["po"]].add(leg["sku"])  # linked to the order but not to a line: unknown attribution

    def received(leg):
        return (leg["status"] == "delivered" and leg["warehouse"] == warehouse
                and leg["delivered_on"] is not None and leg["delivered_on"] <= cutoff)

    missing_by_order = defaultdict(list)
    for line_id, (po, number, line_sku, quantity) in lines.items():
        got = sum(leg["quantity"] for leg in by_line[line_id] if received(leg))
        missing = quantity - got
        if missing > 0:
            missing_by_order[po].append((number, line_id, line_sku, missing))

    unlinked, trace = [], []
    for po in sorted(missing_by_order, key=lambda key: (orders[key][1], key)):
        supplier, due = orders[po]
        head = {"po": po, "supplier": supplier, "name": names.get(supplier, supplier), "due": due}
        rows = sorted(missing_by_order[po])
        if po not in linked_orders:
            unlinked.append({**head, "lines": [
                {"sku": line_sku, "missing": missing, "shipment": None, "eta": None} for _, _, line_sku, missing in rows]})
            continue
        traced = []
        for _, line_id, line_sku, missing in rows:
            if line_sku != sku or line_sku in orphan[po]:
                continue
            open_legs = [leg for leg in by_line[line_id] if not received(leg)]
            if len(open_legs) != 1:
                continue  # none, or split across legs: do not attribute
            leg = open_legs[0]
            if (leg["status"] == "shipped" and leg["warehouse"] == warehouse and leg["eta"] is not None
                    and leg["eta"] < cutoff and leg["quantity"] >= missing):
                traced.append({"sku": line_sku, "missing": missing, "shipment": leg["shipment"], "eta": leg["eta"]})
        if traced:
            trace.append({**head, "lines": traced})
    return {"as_of": cutoff, "mode": "simulation", "scope": warehouse, "sku": sku, "unlinked": unlinked, "trace": trace}
