"""Read supplier coverage directly from SC_Data inside the isolated SCO instance."""
import argparse
import csv
from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal
import json
from pathlib import Path

from rushproof.supplier_gate import rank_shipments
from rushproof.supplier_performance import performance
from sco.terminal import TerminalConfig, TerminalSQLClient


SHIPMENTS = """
SELECT s.uid AS id, s.supplierId AS supplier_id,
       s.status AS status, s.committedTimeOfArrival AS committed_on,
       s.deliveredDateTime AS delivered_on, s.estimatedTimeOfArrival AS eta
FROM SC_Data.SupplyShipment s
WHERE s.destinationLocationId = ?
""".strip()

PENDING = """
SELECT l.uid AS shipment_line_id, pol.uid AS purchase_order_line_id,
       s.uid AS shipment_id, po.uid AS purchase_order_id, po.supplierId AS supplier_id,
       s.status AS status, l.productId AS sku,
       s.destinationLocationId AS warehouse_id, s.estimatedTimeOfArrival AS eta,
       l.quantityShipped AS quantity,
       l.unitOfMeasure AS shipment_uom, pol.unitOfMeasure AS purchase_uom
FROM SC_Data.SupplyShipmentLine l
JOIN SC_Data.SupplyShipment s ON s.uid = l.supplyShipmentId
JOIN SC_Data.PurchaseOrder po ON po.uid = l.purchaseOrderId AND po.supplierId = s.supplierId
JOIN SC_Data.PurchaseOrderLine pol ON pol.uid = l.purchaseOrderLineId
    AND pol.purchaseOrderId = po.uid AND pol.productId = l.productId
WHERE l.productId = ? AND s.destinationLocationId = ? AND s.status = 'Shipped'
""".strip()


def _normalized(row):
    return {key.lower(): value for key, value in row.items()}


def _date(value):
    return datetime.fromisoformat(str(value)).date().isoformat() if value else None


def _units(value):
    units = Decimal(str(value))
    if units != int(units):
        raise ValueError("The supplier evidence expects whole units")
    return int(units)


def _require_each(row):
    shipment_uom = row.pop("shipment_uom", None)
    purchase_uom = row.pop("purchase_uom", None)
    for uom in (shipment_uom, purchase_uom):
        if not isinstance(uom, str) or uom.strip().upper() != "EACH":
            raise ValueError("Inbound shipment and purchase order lines require Each unit of measure")


def receipt_performance(client, warehouse, as_of, supplier_names):
    receipts = [_normalized(row) for row in client.query(" ".join(SHIPMENTS.split()), [warehouse])]
    if not receipts:
        raise ValueError("No native SCO purchase shipments were loaded")
    for row in receipts:
        row["supplier_name"] = supplier_names.get(row["supplier_id"], row["supplier_id"])
        row["committed_on"] = _date(row["committed_on"])
        row["delivered_on"] = _date(row["delivered_on"])
    return performance(receipts, as_of=as_of)


def pending_by_sku(client, warehouse, supplier_names, sku=None):
    sql = PENDING if sku is not None else PENDING.replace("l.productId = ? AND ", "", 1)
    params = [sku, warehouse] if sku is not None else [warehouse]
    grouped = defaultdict(list)
    for raw in client.query(" ".join(sql.split()), params):
        row = _normalized(raw)
        _require_each(row)
        row["supplier_name"] = supplier_names.get(row["supplier_id"], row["supplier_id"])
        row["eta"] = _date(row["eta"])
        row["quantity"] = _units(row["quantity"])
        grouped[row["sku"]].append(row)
    return grouped


def read_monday_inputs(client, warehouse, as_of, supplier_names=None):
    """Read forecast inputs from the same SCO warehouse as the stock snapshot."""
    cutoff = date.fromisoformat(as_of).isoformat()
    pending = pending_by_sku(client, warehouse, supplier_names or {})
    inbound = {}
    for rows in pending.values():
        for row in rows:
            if not row["eta"] or row["eta"] < cutoff or row["quantity"] <= 0:
                continue
            line_id = row["shipment_line_id"]
            if not line_id or not str(line_id).strip():
                raise ValueError("A native SCO inbound shipment line has no identity")
            existing = inbound.setdefault(line_id, row)
            if existing != row:
                raise ValueError(f"A native SCO inbound shipment line has conflicting values: {line_id}")

    history = []
    for raw in client.query(" ".join(SHIPMENTS.split()), [warehouse]):
        row = _normalized(raw)
        if str(row["status"]).strip().upper() != "DELIVERED":
            continue
        eta = _date(row["eta"])
        delivered_on = _date(row["delivered_on"])
        if not eta or not delivered_on or delivered_on > cutoff:
            continue
        history.append({
            "shipment_id": row["id"],
            "supplier_id": row["supplier_id"],
            "eta": eta,
            "delivered_on": delivered_on,
            "committed_on": _date(row["committed_on"]),
        })
    return {
        "inbound": [inbound[line_id] for line_id in sorted(inbound)],
        "history": sorted(history, key=lambda row: row["shipment_id"]),
    }


def coverage_case(certificate, warehouse, as_of, pending, supplier_names):
    shortfalls = certificate["minimum_shortfall_by_sku"]
    if len(shortfalls) != 1:
        raise ValueError("Supplier coverage requires a single blocked ingredient")
    sku, units = next(iter(shortfalls.items()))
    ship_by = certificate["ship_by"]
    overdue = [row for row in pending if row["eta"] and row["eta"] < as_of]
    return {
        "source": "InterSystems SCO CE · SC_Data purchase orders and supply shipments",
        "label_source": "Pinned official suppliers.csv" if supplier_names else "Native supplier ID",
        "as_of": as_of,
        "case": {
            "order_id": certificate["order_id"], "sku": sku, "ship_by": ship_by,
            "expiry_cutoff_exclusive": certificate["expiry_cutoff_exclusive"],
            "required_units": units, "release_allowed": False,
            "action": "Keep the basket on hold. Ask the supplier to confirm the arriving lot and its expiry.",
        },
        "shipments": rank_shipments(pending, sku=sku, ship_by=ship_by, as_of=as_of, warehouse_id=warehouse),
        "overdue_eta_count": len({row["shipment_id"] for row in overdue}),
    }


def build(client, triage, as_of, supplier_names=None):
    supplier_names = supplier_names or {}
    scenario = next(entry for entry in triage["scenarios"] if entry["id"] == "allocated")
    warehouse = scenario["lot_query"]["warehouse"]
    certificate = scenario["certificate"]
    shortfalls = certificate["minimum_shortfall_by_sku"]
    if len(shortfalls) != 1:
        raise ValueError("Supplier coverage requires a single blocked ingredient")
    sku = next(iter(shortfalls))
    scoreboard = receipt_performance(client, warehouse, as_of, supplier_names)
    grouped = pending_by_sku(client, warehouse, supplier_names, sku=sku)
    case = coverage_case(certificate, warehouse, as_of, grouped[sku], supplier_names)
    return {**case, "performance": scoreboard}


def read_supplier_names(path):
    if path is None:
        return {}
    with path.open(encoding="utf-8-sig", newline="") as file:
        return {row["ID"]: row["Name"] for row in csv.DictReader(file)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("triage_catalog", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--docker-context", default="default")
    parser.add_argument("--container", default="is50-sco-proof")
    parser.add_argument("--as-of", type=date.fromisoformat, default=date(2026, 12, 11))
    parser.add_argument("--supplier-names", type=Path)
    args = parser.parse_args()
    client = TerminalSQLClient(TerminalConfig.for_target(args.docker_context, args.container))
    payload = build(client, json.loads(args.triage_catalog.read_text()), args.as_of.isoformat(),
                    supplier_names=read_supplier_names(args.supplier_names))
    args.output.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
