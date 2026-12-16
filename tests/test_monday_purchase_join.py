"""Synthetic purchase joins against the production SQL in SQLite."""

import tempfile
import unittest
from pathlib import Path
from scripts.supplier_inputs import _load_inbound_via_sqlite
if __package__:
    from .test_monday_decisions import dataset
else:
    from test_monday_decisions import dataset


def purchases(folder, suppliers, skus, orders):
    po = "ID,SupplierId,Status,PlacedDate,ShipTo,OrderValue,ValueCurrency,RequestShipDate,RequestedDeliveryDate\n"
    pl = "ID,OrderId,lineNumber,ProductId,Quantity,UoM,Status,Value,Currency\n"
    for i in "xy":
        po += f"{i},{suppliers[i]},Open,2026-12-01,LOC,5,USD,2026-12-10,2026-12-18\n"
        pl += f"{i},{orders[i]},10,{skus[i]},5,Each,Open,5,USD\n"
    (folder / "purchaseOrders.csv").write_text(po, encoding="utf-8")
    (folder / "purchaseOrderLines.csv").write_text(pl, encoding="utf-8")


def seen(folder):
    rows = _load_inbound_via_sqlite(folder, "2026-12-11", {})
    return sorted(row["shipment_line_id"] for row in rows)


class MondayPurchaseJoinTest(unittest.TestCase):
    def test_inverted_divergence_keeps_count_and_swaps_identity(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw)
            dataset(folder)
            lines = (folder / "supplyShipmentLines.csv").read_text(encoding="utf-8")
            ships = (folder / "supplyShipments.csv").read_text(encoding="utf-8")
            self.assertIn("s-b-10,s-b,10,x,x,10,B,5,Each", lines)
            self.assertIn("s-c-10,s-c,10,y,y,10,C,5,Each", lines)
            blob = ships + "\n" + lines
            self.assertTrue("s-old" in blob and "Delivered" in blob and ships.count("SUP-1") >= 2)
            base_sup, base_sku, base_ord = {"x": "SUP-1", "y": "SUP-1"}, {"x": "B", "y": "C"}, {"x": "x", "y": "y"}

            def check(suppliers, skus, orders, wanted):
                purchases(folder, suppliers, skus, orders)
                self.assertEqual(seen(folder), sorted(wanted))

            check(base_sup, base_sku, base_ord, ["s-b-10", "s-c-10"])
            cases = (
                ({"x": "SUP-9", "y": "SUP-1"}, base_sku, base_ord, ["s-c-10"]),
                ({"x": "SUP-1", "y": "SUP-9"}, base_sku, base_ord, ["s-b-10"]),
                (base_sup, {"x": "Z", "y": "C"}, base_ord, ["s-c-10"]),
                (base_sup, {"x": "B", "y": "Z"}, base_ord, ["s-b-10"]),
                (base_sup, base_sku, {"x": "missing", "y": "y"}, ["s-c-10"]),
                (base_sup, base_sku, {"x": "x", "y": "missing"}, ["s-b-10"]),
            )
            for suppliers, skus, orders, wanted in cases:
                with self.subTest(wanted=tuple(wanted), supplier=suppliers["x"], sku=skus["x"], order=orders["x"]):
                    check(suppliers, skus, orders, wanted)

    def test_quantity_is_shipped_units_even_when_order_is_larger(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw)
            dataset(folder)
            for key in ("x", "y"):
                with self.subTest(purchase=key):
                    purchases(folder, {"x": "SUP-1", "y": "SUP-1"}, {"x": "B", "y": "C"}, {"x": "x", "y": "y"})
                    path = folder / "purchaseOrderLines.csv"
                    lines = path.read_text(encoding="utf-8").splitlines()
                    index = 1 if key == "x" else 2
                    self.assertTrue(lines[index].startswith(key + ","))
                    self.assertIn(",5,Each,", lines[index])
                    lines[index] = lines[index].replace(",5,Each,", ",251,Each,")
                    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
                    rows = _load_inbound_via_sqlite(folder, "2026-12-11", {})
                    self.assertEqual(sorted((r["shipment_line_id"], r["quantity"]) for r in rows),
                                     [("s-b-10", 5), ("s-c-10", 5)])


if __name__ == "__main__":
    unittest.main()
