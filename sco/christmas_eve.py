"""Synthetic Christmas Eve projection in the SCO shape.

Sales orders, inventory, BOM and two inbound shipments are declared here.
This is not a native IRIS load and not the official contest CSV.
Strict shelf life is more than 21 days at ship_by. Equality fails.
"""

import json
import sys
from datetime import date

AS_OF = "2026-12-22"
RISK_THROUGH = "2027-01-16"
MIN_SHELF_LIFE_DAYS = 21

SALES_ORDERS = (
    {"OrderId": "hamper-23", "ShipBy": "2026-12-23", "Lines": (("star", 4), ("ribbon", 2))},
    {"OrderId": "crate-above", "ShipBy": "2026-12-23", "Lines": (("star", 2), ("ribbon", 1))},
    {"OrderId": "crate-limit", "ShipBy": "2026-12-24", "Lines": (("star", 2), ("ribbon", 1))},
    {"OrderId": "pouch-24", "ShipBy": "2026-12-24", "Lines": (("star", 2), ("ribbon", 1))},
)

PRODUCT_INVENTORY = (
    {"LotId": "star-long", "Sku": "star", "QtyOnHand": 4, "AvailableOn": "2026-12-20", "ExpiresOn": "2027-01-20"},
    {"LotId": "star-plus-22", "Sku": "star", "QtyOnHand": 6, "AvailableOn": "2026-12-20", "ExpiresOn": "2027-01-14"},
    {"LotId": "star-plus-21", "Sku": "star", "QtyOnHand": 6, "AvailableOn": "2026-12-20", "ExpiresOn": "2027-01-13"},
    {"LotId": "star-late", "Sku": "star", "QtyOnHand": 12, "AvailableOn": "2026-12-25", "ExpiresOn": "2027-02-02"},
    {"LotId": "ribbon-ready", "Sku": "ribbon", "QtyOnHand": 2, "AvailableOn": "2026-12-20", "ExpiresOn": "2027-02-01"},
    {"LotId": "ribbon-late", "Sku": "ribbon", "QtyOnHand": 8, "AvailableOn": "2026-12-25", "ExpiresOn": "2027-02-10"},
)

SHIPMENTS = (
    {"ShipmentId": "dock-usable", "ArrivesOn": "2026-12-20", "Lots": ("star-long", "star-plus-22", "star-plus-21", "ribbon-ready")},
    {"ShipmentId": "dock-late", "ArrivesOn": "2026-12-25", "Lots": ("star-late", "ribbon-late")},
)

RECOVER_TWO = (
    ("crate-limit", "star-long", 2),
    ("pouch-24", "star-long", 2),
    ("crate-limit", "ribbon-ready", 1),
    ("pouch-24", "ribbon-ready", 1),
)

COMPLETE_HAMPER = (
    ("hamper-23", "star-long", 4),
    ("hamper-23", "ribbon-ready", 2),
)


def _day(value):
    return date.fromisoformat(value)


def shelf_days(ship_by, expires_on):
    return (_day(expires_on) - _day(ship_by)).days


def lot_serves(lot, ship_by):
    if _day(lot["available_on"]) > _day(ship_by):
        return False
    return shelf_days(ship_by, lot["expires_on"]) > MIN_SHELF_LIFE_DAYS


def inventory_rows():
    """Six synthetic rows for SC_Data.ProductInventory in a disposable SCO."""
    return [
        dict(uid=lot["LotId"], productId=lot["Sku"], siteLocationId="WH-XMAS",
             quantity=lot["QtyOnHand"], storageDate=lot["AvailableOn"] + " 00:00:00",
             expirationDate=lot["ExpiresOn"] + " 00:00:00")
        for lot in PRODUCT_INVENTORY
    ]


def sco_records():
    bom = []
    for order in SALES_ORDERS:
        for sku, qty in order["Lines"]:
            bom.append({"OrderId": order["OrderId"], "ComponentSku": sku, "Qty": qty})
    return {
        "SalesOrder": SALES_ORDERS,
        "ProductInventory": inventory_rows(),
        "BOM": bom,
        "Shipment": SHIPMENTS,
    }


def scenario():
    orders = []
    for order in SALES_ORDERS:
        orders.append({
            "id": order["OrderId"],
            "ship_by": order["ShipBy"],
            "demand": {sku: qty for sku, qty in order["Lines"]},
        })
    lots = []
    for lot in PRODUCT_INVENTORY:
        lots.append({
            "id": lot["LotId"],
            "sku": lot["Sku"],
            "quantity": lot["QtyOnHand"],
            "available_on": lot["AvailableOn"],
            "expires_on": lot["ExpiresOn"],
        })
    return {
        "source": {"kind": "synthetic", "name": "christmas eve, same demand across the 21-day line"},
        "as_of": AS_OF,
        "risk_through": RISK_THROUGH,
        "min_shelf_life_days": MIN_SHELF_LIFE_DAYS,
        "orders": orders,
        "lots": lots,
    }


def completed(document, lines):
    orders = {order["id"]: order for order in document["orders"]}
    lots = {lot["id"]: lot for lot in document["lots"]}
    used = {}
    got = {order_id: {} for order_id in orders}
    for order_id, lot_id, qty in lines:
        if type(qty) is not int or qty <= 0:
            raise ValueError("qty")
        if order_id not in orders or lot_id not in lots:
            raise ValueError("unknown order or lot")
        order = orders[order_id]
        lot = lots[lot_id]
        if lot["sku"] not in order["demand"] or not lot_serves(lot, order["ship_by"]):
            raise ValueError("lot")
        used[lot_id] = used.get(lot_id, 0) + qty
        if used[lot_id] > lot["quantity"]:
            raise ValueError("stock")
        sku = lot["sku"]
        got[order_id][sku] = got[order_id].get(sku, 0) + qty
        if got[order_id][sku] > order["demand"][sku]:
            raise ValueError("bom")
    done = set()
    for order_id, order in orders.items():
        if all(got[order_id].get(sku, 0) == need for sku, need in order["demand"].items()):
            done.add(order_id)
    return done


def main(argv=None):
    del argv
    json.dump(scenario(), sys.stdout, indent=2, sort_keys=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
