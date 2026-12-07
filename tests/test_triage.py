import json
from pathlib import Path
from unittest import TestCase

from rushproof import baseline, oracle
from rushproof.triage import classify_open_orders


class TriageTests(TestCase):
    def setUp(self):
        self.snapshot = json.loads((Path(__file__).parent / "fixtures" / "triage.json").read_text())

    def test_mixes_structural_shortage_and_allocation_competition(self):
        report = classify_open_orders(self.snapshot, baseline.allocate(self.snapshot))
        self.assertEqual(report["unfilled_by_class"], {"structural_shortage": 2, "allocation_competition": 1})
        rows = {row["order_id"]: row for row in report["unfilled"]}
        self.assertEqual(rows["shelf-life-boundary"]["expiry_cutoff_exclusive"], "2027-02-24")
        self.assertEqual(rows["shelf-life-boundary"]["components"][0]["validity_excluded"], 1)
        self.assertEqual(rows["supplier-late"]["components"][0]["arrives_after_ship"], 2)
        competing = rows["competing-basket"]["components"][0]
        self.assertEqual((competing["original_eligible"], competing["remaining_eligible"]), (2, 0))
        for order in self.snapshot["orders"]:
            if order["id"] in rows:
                result = oracle.optimal_score({**self.snapshot, "orders": [order]})
                self.assertEqual(result[0] == 0, rows[order["id"]]["classification"] == "structural_shortage")

    def test_preserves_an_unassigned_order_with_eligible_stock(self):
        plan = [{"order_id": "committed", "lot_id": "cookies", "quantity": 2}]
        report = classify_open_orders(self.snapshot, plan)
        row = next(row for row in report["unfilled"] if row["order_id"] == "with-stock")
        self.assertEqual(row["classification"], "unallocated_with_eligible_stock")
        self.assertEqual(row["components"][0]["next_eligible_lot"]["id"], "mint-older")

    def test_rejects_a_partial_plan_instead_of_explaining_it_as_allocated(self):
        plan = [{"order_id": "committed", "lot_id": "cookies", "quantity": 1}]
        with self.assertRaisesRegex(ValueError, "full order"):
            classify_open_orders(self.snapshot, plan)
