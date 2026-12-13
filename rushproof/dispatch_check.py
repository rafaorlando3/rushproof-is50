"""Dispatch check before buying: purchase orders due at a warehouse that still miss units (simulation only).

`unlinked`: due purchase orders with units still missing and no shipment line linked to any of their lines.
            Check whether they were dispatched before buying again.
`trace`:    lines of one SKU whose whole remaining balance sits on exactly one Shipped leg to the same
            warehouse with an ETA before the cutoff day. Track that shipment.
This partial checklist does not guarantee availability or arrival.
Only Delivered legs with a delivery date up to the cutoff, at the same warehouse, reduce what is missing.
Incoherent or ambiguous rows raise ValueError; nothing is guessed. Two queries, read only.
Integrity: the first query also returns, computed by the database, how many lines each order has and how many
shipment lines point to each order and to each order line. The second query must deliver exactly those shipment
lines. A row lost in transport, a line missing from the first answer or a shipment line whose order id is broken
raises ValueError, preventing these omissions from becoming "no shipment" claims.
"""
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation

PURCHASE_LINES = """
SELECT po.uid AS po_id, po.supplierId AS supplier_id, po.shipToLocationId AS warehouse_id,
       po.requestedDeliveryDate AS due, pol.uid AS line_id, pol.purchaseOrderId AS line_po_id,
       pol.lineNumber AS line_number, pol.productId AS sku, pol.quantity AS quantity, pol.unitOfMeasure AS quantity_uom,
       totals.due_count AS due_count, pc.n AS order_line_count,
       COALESCE(oc.n, 0) AS legs_by_order, COALESCE(lc.n, 0) AS legs_by_line
FROM (SELECT COUNT(*) AS due_count FROM SC_Data.PurchaseOrder
      WHERE shipToLocationId = ? AND requestedDeliveryDate < ?) totals
LEFT JOIN SC_Data.PurchaseOrder po ON po.shipToLocationId = ? AND po.requestedDeliveryDate < ?
LEFT JOIN SC_Data.PurchaseOrderLine pol ON pol.purchaseOrderId = po.uid
LEFT JOIN (SELECT purchaseOrderId, COUNT(*) AS n FROM SC_Data.PurchaseOrderLine
           GROUP BY purchaseOrderId) pc ON pc.purchaseOrderId = po.uid
LEFT JOIN (SELECT purchaseOrderId, COUNT(*) AS n FROM SC_Data.SupplyShipmentLine
           GROUP BY purchaseOrderId) oc ON oc.purchaseOrderId = po.uid
LEFT JOIN (SELECT purchaseOrderLineId, COUNT(*) AS n FROM SC_Data.SupplyShipmentLine
           GROUP BY purchaseOrderLineId) lc ON lc.purchaseOrderLineId = pol.uid
"""

# A shipment line belongs to a due order through its order id OR through its order line id. Reading both
# keeps a broken purchaseOrderId visible instead of letting the JOIN drop it (which would fake "no shipment").
SHIPMENT_LINES = """
SELECT l.uid AS shipment_line_id, l.supplyShipmentId AS shipment_id, l.purchaseOrderId AS po_id,
       l.purchaseOrderLineId AS line_id, l.productId AS sku, l.quantityShipped AS quantity, l.unitOfMeasure AS quantity_uom,
       lpo.uid AS line_po_id,
       s.uid AS shipment_uid, s.supplierId AS supplier_id, s.status AS status,
       s.destinationLocationId AS warehouse_id, s.estimatedTimeOfArrival AS eta, s.deliveredDateTime AS delivered_on
FROM SC_Data.SupplyShipmentLine l
LEFT JOIN SC_Data.PurchaseOrder po ON po.uid = l.purchaseOrderId
LEFT JOIN SC_Data.PurchaseOrderLine pol ON pol.uid = l.purchaseOrderLineId
LEFT JOIN SC_Data.PurchaseOrder lpo ON lpo.uid = pol.purchaseOrderId
LEFT JOIN SC_Data.SupplyShipment s ON s.uid = l.supplyShipmentId
WHERE (po.shipToLocationId = ? AND po.requestedDeliveryDate < ?)
   OR (lpo.shipToLocationId = ? AND lpo.requestedDeliveryDate < ?)
   OR (po.uid IS NULL AND lpo.uid IS NULL AND (s.destinationLocationId = ? OR s.uid IS NULL))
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
    if not units.is_finite() or units != units.to_integral_value() or units < 0:
        raise ValueError(f"{what} must be a whole, non-negative quantity: {value}")
    return int(units)


def _keep(store, key, value, what):
    if key in store and store[key] != value:
        raise ValueError(f"Ambiguous duplicate {what}: {key}")
    store[key] = value


def build_dispatch(client, warehouse, as_of, sku, names):
    sku = _id(sku, "sku")
    return render_dispatch(read_dispatch(client, warehouse, as_of), sku, names or {})


def read_dispatch(client, warehouse, as_of):
    """Runs the two queries once and computes everything that does not depend on the SKU.

    Returns an immutable, ephemeral snapshot (tuples only, nothing cached at module level). render_dispatch
    turns it into one receipt per SKU without reading again and without sharing mutable objects."""
    cutoff = date.fromisoformat(str(as_of)).isoformat()
    before = (date.fromisoformat(cutoff) + timedelta(days=1)).isoformat() + " 00:00:00"
    warehouse = _id(warehouse, "warehouse")

    # 1. Purchase order lines due by the cutoff at this warehouse.
    orders, lines, numbers = {}, {}, {}
    expect_lines, expect_by_order, expect_by_line = {}, {}, {}
    # The count survives even when a whole order vanishes in transit. The outer
    # join distinguishes a genuine empty scope (one zero row) from a lost reply.
    scope = [warehouse, before, warehouse, before]
    due_count = None
    for raw in client.query(_sql(PURCHASE_LINES), scope):
        row = _row(raw)
        count = _units(row.get("due_count"), "purchase order count")
        if due_count is not None and due_count != count:
            raise ValueError("Inconsistent purchase order count")
        due_count = count
        if not count and not row.get("po_id") and not row.get("line_id"):
            continue
        for column in ("order_line_count", "legs_by_order", "legs_by_line"):
            if column not in row or row[column] is None:
                raise ValueError(f"The purchase order answer has no {column}: the integrity check cannot run")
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
        _keep(expect_lines, po, _units(row["order_line_count"], f"line count of {po}"), "order line count")
        _keep(expect_by_order, po, _units(row["legs_by_order"], f"shipment count of {po}"), "order shipment count")
        _keep(expect_by_line, line, _units(row["legs_by_line"], f"shipment count of {line}"), "line shipment count")

    if len(orders) != due_count:
        raise ValueError("Incomplete purchase order scope")
    received_lines = defaultdict(int)
    for po, *_ in lines.values():
        received_lines[po] += 1
    for po, expected in expect_lines.items():
        if received_lines[po] != expected:
            raise ValueError(f"Order {po} has {expected} lines in the database but {received_lines[po]} were read")

    # 2. Every shipment line linked to those orders by order id or by order line id, any status and destination.
    legs = {}
    for raw in client.query(_sql(SHIPMENT_LINES), scope + [warehouse]):
        row = _row(raw)
        leg = _id(row["shipment_line_id"], "shipment line")
        raw_po = None if row.get("po_id") is None else str(row["po_id"]).strip() or None
        line = None if row.get("line_id") is None or str(row["line_id"]).strip() == "" else str(row["line_id"]).strip()
        via_line = None if row.get("line_po_id") is None else str(row["line_po_id"]).strip() or None
        if raw_po not in orders and via_line not in orders:
            raise ValueError(f"Shipment line {leg} has no verifiable order: broken link")
        if raw_po not in orders or (line is not None and via_line != raw_po):
            raise ValueError(f"Shipment line {leg} has an order id ({raw_po}) that does not match its order line "
                             f"({line} of {via_line}): broken link")
        po = raw_po
        shipment_id = _id(row["shipment_id"], f"shipment of line {leg}")
        known = row.get("shipment_uid") is not None and str(row["shipment_uid"]).strip() != ""
        if known and str(row["shipment_uid"]).strip() != shipment_id:
            raise ValueError(f"Shipment line {leg} returned header {row['shipment_uid']} instead of {shipment_id}")
        value = dict(
            po=po, line=line, sku=_id(row["sku"], f"sku of shipment line {leg}"),
            quantity=_units(row["quantity"], f"quantity of shipment line {leg}"),
            shipment=shipment_id if known else None,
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

    got_by_order, got_by_line = defaultdict(int), defaultdict(int)
    for value in legs.values():
        got_by_order[value["po"]] += 1
        if value["line"] is not None:
            got_by_line[value["line"]] += 1
    for po, expected in expect_by_order.items():
        if got_by_order[po] != expected:
            raise ValueError(f"Order {po} has {expected} shipment lines in the database but {got_by_order[po]} were read")
    for line_id, expected in expect_by_line.items():
        if got_by_line[line_id] != expected:
            raise ValueError(f"Order line {line_id} has {expected} shipment lines in the database but {got_by_line[line_id]} were read")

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

    entries = []
    for po in sorted(missing_by_order, key=lambda key: (orders[key][1], key)):
        supplier, due = orders[po]
        rows = sorted(missing_by_order[po])
        if po not in linked_orders:
            entries.append((po, supplier, due, True, tuple((line_sku, missing, None, None) for _, _, line_sku, missing in rows)))
            continue
        traceable = []
        for _, line_id, line_sku, missing in rows:
            if line_sku in orphan[po]:
                continue
            open_legs = [leg for leg in by_line[line_id] if not received(leg)]
            if len(open_legs) != 1:
                continue  # none, or split across legs: do not attribute
            leg = open_legs[0]
            if (leg["status"] == "shipped" and leg["warehouse"] == warehouse and leg["eta"] is not None
                    and leg["eta"] < cutoff and leg["quantity"] >= missing):
                traceable.append((line_sku, missing, leg["shipment"], leg["eta"]))
        entries.append((po, supplier, due, False, tuple(traceable)))
    return (cutoff, warehouse, tuple(entries))


def render_dispatch(snapshot, sku, names):
    """One receipt for one SKU from a read_dispatch snapshot. Every call builds new dicts and lists."""
    cutoff, warehouse, entries = snapshot
    unlinked, trace = [], []
    for po, supplier, due, is_unlinked, lines in entries:
        if is_unlinked:
            unlinked.append({"po": po, "supplier": supplier, "name": names.get(supplier, supplier), "due": due, "lines": [
                {"sku": line_sku, "missing": missing, "shipment": None, "eta": None} for line_sku, missing, _, _ in lines]})
            continue
        traced = [{"sku": line_sku, "missing": missing, "shipment": shipment, "eta": eta}
                  for line_sku, missing, shipment, eta in lines if line_sku == sku]
        if traced:
            trace.append({"po": po, "supplier": supplier, "name": names.get(supplier, supplier), "due": due, "lines": traced})
    return {"as_of": cutoff, "mode": "simulation", "scope": warehouse, "sku": sku, "unlinked": unlinked, "trace": trace}
