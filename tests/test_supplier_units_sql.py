"""Exercise all three supplier reads on an in-memory SC_Data join."""

import unittest

from scripts.build_supplier_coverage import pending_by_sku, read_monday_inputs
from tests.test_dispatch_source import SKU, WH, Sql, synthetic


def load(purchase="Each", shipment="Each"):
    client = Sql(synthetic())
    db = client.db
    for table, uid, unit in (("PurchaseOrderLine", "A-10", purchase),
                             ("SupplyShipmentLine", "SH-10", shipment)):
        change = db.execute(f"UPDATE SC_Data.{table} SET unitOfMeasure=? WHERE uid=?", (unit, uid))
        if change.rowcount != 1:
            raise AssertionError("Expected one fixture row")
    return client


def readings(client):
    return (
        pending_by_sku(client, WH, {}, sku=SKU)[SKU],
        pending_by_sku(client, WH, {})[SKU],
        read_monday_inputs(client, WH, "2026-12-01")["inbound"],
    )


class SupplierUnitsSqlTest(unittest.TestCase):
    def test_normalized_each_matches_the_unit_control(self):
        good = readings(load())
        for rows in good:
            self.assertEqual([(row["shipment_line_id"], row["quantity"]) for row in rows], [("SH-10", 440)])
            self.assertFalse({"shipment_uom", "purchase_uom", "unitOfMeasure"} & rows[0].keys())
        for purchase, shipment in (("each ", "each "), ("EACH", " Each"), ("Each", "each ")):
            with self.subTest(purchase=purchase, shipment=shipment):
                self.assertEqual(readings(load(purchase, shipment)), good)

    def test_case_null_or_blank_raises_without_echo_or_drop(self):
        calls = (
            ("sku", lambda c: pending_by_sku(c, WH, {}, sku=SKU)),
            ("all", lambda c: pending_by_sku(c, WH, {})),
            ("monday", lambda c: read_monday_inputs(c, WH, "2026-12-01")),
        )
        for value in ("Case", None, ""):
            for purchase, shipment in ((value, "Each"), ("Each", value), (value, value)):
                for name, call in calls:
                    with self.subTest(name=name, purchase=purchase, shipment=shipment):
                        client = load(purchase, shipment)
                        with self.assertRaisesRegex(ValueError, "unit") as caught:
                            call(client)
                        self.assertNotIn("case", str(caught.exception).lower())
                        self.assertNotIn("none", str(caught.exception).lower())
                        self.assertEqual(client.calls, 1)
