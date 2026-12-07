"""Rank evidence to verify without counting a future shipment as available stock."""
from collections import Counter
from datetime import date


def _day(value):
    parsed = date.fromisoformat(value)
    if parsed.isoformat() != value:
        raise ValueError("Supplier dates must be YYYY-MM-DD")
    return parsed


def rank_shipments(rows, *, sku, ship_by, as_of, warehouse_id):
    """Return dated in-transit quantities to verify for one ingredient."""
    start, deadline = _day(as_of), _day(ship_by)
    if deadline < start:
        raise ValueError("Dispatch date precedes the snapshot")
    counts = Counter()
    for row in rows:
        quantity = row["quantity"]
        if (row["sku"] != sku or row["warehouse_id"] != warehouse_id or row["status"] != "Shipped"
                or type(quantity) is not int or quantity <= 0 or not row["eta"]):
            continue
        arrives = _day(row["eta"])
        if start <= arrives <= deadline:
            key = (row["shipment_id"], row["purchase_order_id"], row["supplier_id"],
                   row["supplier_name"], row["eta"])
            counts[key] += quantity
    shipments = [
        {
            "shipment_id": shipment, "purchase_order_id": order, "supplier_id": supplier,
            "supplier_name": name, "eta": eta, "status": "Shipped", "quantity": count,
            "shelf_life_verified": False,
        }
        for (shipment, order, supplier, name, eta), count in counts.items()
    ]
    return sorted(shipments, key=lambda row: (row["eta"], row["shipment_id"], row["purchase_order_id"]))
