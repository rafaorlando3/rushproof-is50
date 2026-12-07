"""Full-list decision report (Claude, IS50 Monday panel item 8)."""

import json
import tempfile
import unittest
from pathlib import Path

from scripts.monday_decisions import main, run

SNAPSHOT = {
    "as_of": "2026-12-11", "risk_through": "2027-01-31", "min_shelf_life_days": 21,
    "lots": [{"id": "a-fresh", "sku": "A", "quantity": 2, "available_on": "2026-12-11", "expires_on": "2027-03-01"}],
    "orders": [
        {"id": "today", "ship_by": "2026-12-12", "demand": {"A": 2}},
        {"id": "needs-b", "ship_by": "2026-12-20", "demand": {"B": 1}},
        {"id": "needs-c-early", "ship_by": "2026-12-12", "demand": {"C": 1}},
    ],
}


def dataset(folder):
    (folder / "supplyShipments.csv").write_text(
        "ID,SupplierId,Status,CarrierID,OriginId,DestinationId,ShipDate,ETA,DeliveryDate,RequestedDeliveryDate,"
        "CommittedDeliveryDate,TransportMode,LatestCoordinate\n"
        "s-b,SUP-1,Shipped,C,SUP-1,LOC-WARE-001,2026-12-10 09:00:00,2026-12-14 09:00:00,,,,,\n"
        "s-c,SUP-1,Shipped,C,SUP-1,LOC-WARE-001,2026-12-10 09:00:00,2026-12-15 09:00:00,,,,,\n"
        "s-old,SUP-1,Delivered,C,SUP-1,LOC-WARE-001,2026-11-01 09:00:00,2026-11-02 09:00:00,2026-11-02 09:00:00,,,,\n")
    (folder / "supplyShipmentLines.csv").write_text(
        "ID,ShipmentId,lineNumber,OrderLineId,OrderId,OrderLineNumber,ProductId,Quantity,UoM\n"
        "s-b-10,s-b,10,x,x,10,B,5,Each\n"
        "s-c-10,s-c,10,y,y,10,C,5,Each\n"
        "s-old-10,s-old,10,z,z,10,B,99,Each\n")


class MondayDecisionTests(unittest.TestCase):
    def test_each_basket_gets_one_decision_and_both_plans_are_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            dataset(folder)
            result = run(SNAPSHOT, folder, 40)
        decisions = {d["order_id"]: d["decision"] for d in result["decisions"]}
        # C arrives on 15/12, after the 12/12 ship date: still held even with good shelf life.
        self.assertEqual(decisions, {"today": "complete_today", "needs-b": "conditional", "needs-c-early": "held"})
        self.assertEqual(result["counts"], {"complete_today": 1, "conditional": 1, "held": 1})
        self.assertEqual(result["violations"], {"today": [], "hypothesis": []})

    def test_short_shelf_life_keeps_the_basket_held_and_the_minimum_is_found_day_by_day(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            dataset(folder)
            short = run(SNAPSHOT, folder, 22)
            # Lot from B arrives 14/12 and must expire after 20/12 + 21 = 10/01: 27 days is the first that works.
            self.assertEqual({d["order_id"]: d["decision"] for d in short["decisions"]}["needs-b"], "held")
            self.assertIsNone(short["min_life_all_baskets"], "one basket can never be served in time")
            self.assertEqual([p["baskets"] for p in short["shelf_life_curve"] if p["days"] in (27, 28)], [1, 2])

    def test_the_report_is_repeatable_and_marked_as_a_simulation(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            dataset(folder)
            snap = folder / "snapshot.json"
            snap.write_text(json.dumps(SNAPSHOT))
            first, second = folder / "a.json", folder / "b.json"
            self.assertEqual(main([str(snap), str(folder), str(first), "--life", "40"]), 0)
            self.assertEqual(main([str(snap), str(folder), str(second), "--life", "40"]), 0)
            a, b = json.loads(first.read_text()), json.loads(second.read_text())
            self.assertEqual(a["report_sha256"], b["report_sha256"])
            self.assertEqual(a["mode"], "simulation")
            self.assertIn("stay on hold", a["statement"])
            self.assertNotIn("released", a["statement"].replace("are released", ""))


if __name__ == "__main__":
    unittest.main()
