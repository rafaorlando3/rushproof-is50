import json
from pathlib import Path
from unittest import TestCase

from rushproof import baseline, decision, oracle
from rushproof.report import compare, plan_summary


class DecisionTests(TestCase):
    def setUp(self):
        fixture = Path(__file__).parent / "fixtures" / "recovery.json"
        self.snapshot = json.loads(fixture.read_text())

    def test_recovers_two_complete_orders_and_matches_oracle(self):
        report = compare(
            self.snapshot, baseline.allocate(self.snapshot), decision.allocate(self.snapshot),
            oracle.optimal_score(self.snapshot), self.snapshot["source"],
        )
        self.assertEqual(report["baseline"]["complete_orders"], 1)
        self.assertEqual(report["candidate"]["accepted_order_ids"], ["small-a", "small-b"])
        self.assertEqual(report["candidate"]["remaining_at_risk"], 10)
        self.assertTrue(report["oracle"]["candidate_matches"])

    def test_risk_breaks_tie_after_count(self):
        self.snapshot["orders"] = [
            {"id": "a", "ship_by": "2026-12-12", "demand": {"bark": 2}},
            {"id": "b", "ship_by": "2026-12-13", "demand": {"bark": 2, "cookie": 2}},
        ]
        score = plan_summary(self.snapshot, decision.allocate(self.snapshot))
        self.assertEqual(score["accepted_order_ids"], ["b"])
        self.assertEqual(score["remaining_at_risk"], 12)

    def test_zero_displacements_preserves_the_baseline_order(self):
        plan = decision.allocate(self.snapshot, max_displaced=0)
        score = plan_summary(self.snapshot, plan)
        self.assertEqual(score["accepted_order_ids"], ["bulk"])
        self.assertEqual(oracle.optimal_score(self.snapshot, reference_ids={"bulk"}, min_reference=1), (1, 10))
        allowed = plan_summary(self.snapshot, decision.allocate(self.snapshot, max_displaced=1))
        self.assertEqual(allowed["accepted_order_ids"], ["small-a", "small-b"])

    def test_fails_explicitly_outside_bounded_cohort(self):
        self.snapshot["orders"] = [
            {**self.snapshot["orders"][0], "id": str(index)}
            for index in range(decision.MAX_ORDERS + 1)
        ]
        with self.assertRaisesRegex(ValueError, "Select at most"):
            decision.allocate(self.snapshot)
