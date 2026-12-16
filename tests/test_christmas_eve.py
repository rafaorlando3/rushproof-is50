"""Synthetic Christmas Eve case: same demand, 22 days against 21."""

import json
import tempfile
import pathlib
import subprocess
import sys
import unittest

from sco.christmas_eve import (
    COMPLETE_HAMPER,
    RECOVER_TWO,
    SHIPMENTS,
    completed,
    lot_serves,
    scenario,
    shelf_days,
)


class ChristmasEveTests(unittest.TestCase):
    def test_boundary_and_late_shipment(self):
        document = scenario()
        self.assertEqual(document["source"]["kind"], "synthetic")
        lots = {lot["id"]: lot for lot in document["lots"]}
        self.assertEqual(shelf_days("2026-12-23", "2027-01-14"), 22)
        self.assertEqual(shelf_days("2026-12-24", "2027-01-14"), 21)
        self.assertEqual(shelf_days("2026-12-23", "2027-01-13"), 21)
        self.assertTrue(lot_serves(lots["star-plus-22"], "2026-12-23"))
        self.assertFalse(lot_serves(lots["star-plus-22"], "2026-12-24"))
        self.assertFalse(lot_serves(lots["star-plus-21"], "2026-12-23"))
        self.assertFalse(lot_serves(lots["star-late"], "2026-12-24"))
        self.assertEqual(SHIPMENTS[0]["ShipmentId"], "dock-usable")
        self.assertEqual(SHIPMENTS[1]["ShipmentId"], "dock-late")
        above = document["orders"][1]["demand"]
        limit = document["orders"][2]["demand"]
        self.assertEqual(above, limit)
        self.assertEqual(document["orders"][1]["ship_by"], "2026-12-23")
        self.assertEqual(document["orders"][2]["ship_by"], "2026-12-24")

    def test_two_day_orders_beat_the_hamper(self):
        document = scenario()
        self.assertEqual(completed(document, RECOVER_TWO), {"crate-limit", "pouch-24"})
        self.assertEqual(completed(document, COMPLETE_HAMPER), {"hamper-23"})
        with self.assertRaises(ValueError):
            completed(document, (("crate-limit", "star-plus-22", 2),))

    def test_module_emits_the_same_json(self):
        proc = subprocess.run(
            [sys.executable, "-m", "sco.christmas_eve"],
            check=True,
            capture_output=True,
            text=True,
        )
        self.assertEqual(json.loads(proc.stdout), scenario())


class InApp(unittest.TestCase):
    def test_native_fields_and_unknown_identity(self):
        from sco.christmas_eve import inventory_rows
        records = inventory_rows()
        self.assertEqual(6, len(records))
        self.assertEqual({r["siteLocationId"] for r in records}, {"WH-XMAS"})
        self.assertEqual({r["uid"] for r in records}, {r["id"] for r in scenario()["lots"]})
        for row in records:
            self.assertEqual(set(row), {"uid", "productId", "siteLocationId", "quantity", "storageDate", "expirationDate"})
        with self.assertRaisesRegex(ValueError, "unknown order or lot"):
            completed(scenario(), (("invalid", "star-long", 1),))

    def test_generated_dataset_in_planner(self):
        data=scenario()
        with tempfile.TemporaryDirectory() as d:
            target=pathlib.Path(d)/"eve.json"
            target.write_text(json.dumps(data))
            result=json.loads(subprocess.check_output([sys.executable,"-m","rushproof",str(target)]))
        self.assertEqual(result["source"]["kind"],"synthetic")
        self.assertTrue(result["oracle"]["candidate_matches"])
        self.assertEqual(result["oracle"]["complete_orders"],2)
        self.assertEqual(result["comparison"]["additional_complete_orders"],0)
        for mode in ["baseline","candidate"]:
            plan=result[mode]
            self.assertEqual(set(plan["accepted_order_ids"]),{"crate-limit","crate-above"})
            self.assertEqual({(a["order_id"],a["lot_id"]) for a in plan["allocations"] if a["lot_id"].startswith("star-")},{("crate-above","star-plus-22"),("crate-limit","star-long")})


if __name__ == "__main__":
    unittest.main()
