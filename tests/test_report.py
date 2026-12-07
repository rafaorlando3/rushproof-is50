import json
from pathlib import Path
import unittest

from rushproof.report import plan_summary, validate_snapshot


def line(order, lot, quantity):
    return {"order_id": order, "lot_id": lot, "quantity": quantity}


class ReportTests(unittest.TestCase):
    def setUp(self):
        fixture = Path(__file__).parent / "fixtures" / "recovery.json"
        self.snapshot = json.loads(fixture.read_text())

    def test_reconciles_complete_orders_and_risk_units(self):
        plan = [
            line(order, lot, quantity)
            for order in ("small-a", "small-b")
            for lot, quantity in (("cookie-usable", 2), ("bark-usable", 1))
        ]
        report = plan_summary(self.snapshot, plan)
        self.assertEqual(report["complete_orders"], 2)
        self.assertEqual(report["remaining_at_risk"], 10)
        self.assertEqual(report["rejected_order_ids"], ["bulk"])

    def test_rejects_ineligible_and_partial_allocations(self):
        for order, lot, quantity, message in (
            ("small-a", "cookie-too-soon", 2, "ineligible"),
            ("small-a", "bark-late", 1, "ineligible"),
            ("small-a", "cookie-usable", 2, "full order"),
        ):
            with self.subTest(lot=lot), self.assertRaisesRegex(ValueError, message):
                plan_summary(self.snapshot, [line(order, lot, quantity)])

    def test_rejects_overallocated_lot(self):
        plan = [line("bulk", "cookie-usable", 4), line("small-a", "cookie-usable", 2)]
        with self.assertRaisesRegex(ValueError, "oversubscribed"):
            plan_summary(self.snapshot, plan)

    def test_rejects_duplicate_order_lot_pair(self):
        plan = [line("small-a", "cookie-usable", 1)] * 2
        with self.assertRaisesRegex(ValueError, "duplicate allocation pair"):
            plan_summary(self.snapshot, plan)

    def test_rejects_duplicate_lots(self):
        self.snapshot["lots"].append(self.snapshot["lots"][0])
        with self.assertRaisesRegex(ValueError, "duplicate lot"):
            validate_snapshot(self.snapshot)


if __name__ == "__main__":
    unittest.main()
