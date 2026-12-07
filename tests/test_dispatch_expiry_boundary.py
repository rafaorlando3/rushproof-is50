"""Prove the shorter shelf-life result against a genuine secondary receipt."""

import copy
import unittest
from unittest.mock import patch

from rushproof import baseline

from rushproof.dispatch_expiry_boundary import replay_dispatch_boundary
from rushproof.dispatch_replenishment import find_dispatch_replenishment
from tests.test_dispatch_replenishment import PROT, TARGET, SKU, _primary, _ship, _snapshot


class TestReplayDispatchBoundary(unittest.TestCase):
    def setUp(self):
        self.snapshot = _snapshot()
        self.reference = [{"order_id": PROT, "lot_id": "LOT-LOCKED", "quantity": 2}]
        self.cohort = [TARGET, "ORD-FEFO-A", "ORD-FEFO-B"]
        self.secondary = self.find_receipt(_ship())

    def find_receipt(self, shipment):
        return find_dispatch_replenishment(
            self.snapshot, self.reference, [PROT], self.cohort,
            {"sku": SKU, "demand_units": 28, "capacity_upper_bound": 26}, [shipment],
            primary_proposal=_primary(), priority_sku="PART001",
        )

    def replay(self, order_id=TARGET):
        return replay_dispatch_boundary(
            self.snapshot, self.reference, [PROT], self.cohort, self.secondary,
            order_id=order_id, priority_sku="PART001",
        )

    def test_exclusive_cutoff_leaves_exact_target_uncovered_without_mutation(self):
        before = copy.deepcopy((self.snapshot, self.reference, self.cohort, self.secondary))
        self.assertEqual(self.secondary["hypothetical_minimum_expiry"], "2027-01-09")
        boundary = self.replay()
        self.assertEqual(boundary, {
            "scenario_id": "coverage_repair",
            "mode": "simulation",
            "expiry": "2027-01-08",
            "cohort_order_count": 3,
            "covered_order_count": 2,
            "protected_count": 1,
            "uncovered_order_ids": [TARGET],
            "target_complete": False,
            "plan_sha256": "c1889bdd07eecc58d553c9b6e4b6fb852c8a62e5e3f05d7930d2c34e47fb8a09",
        })
        self.assertEqual((self.snapshot, self.reference, self.cohort, self.secondary), before)

    def test_the_target_can_remain_covered_when_another_order_drops(self):
        boundary = self.replay(order_id="ORD-FEFO-A")
        self.assertTrue(boundary["target_complete"])
        self.assertEqual(boundary["uncovered_order_ids"], [TARGET])

    def test_invalid_projection_cannot_support_a_boundary(self):
        authentic = self.secondary
        for overrides in (
            {"hypothetical_receipt_units": -1},
            {"hypothetical_minimum_expiry": "2020-01-01"},
            {"cohort_order_count": 4},
            {"protected_count": True},
            {"plan_sha256": "0" * 64},
        ):
            with self.subTest(overrides=overrides):
                self.secondary = authentic | overrides
                self.assertIsNone(self.replay())

    def test_an_invalid_reservation_cannot_support_a_boundary(self):
        self.reference[0]["lot_id"] = "LOT-MISSING"
        self.assertIsNone(self.replay())

    def test_no_boundary_when_shorter_expiry_still_covers_every_order(self):
        self.secondary["hypothetical_minimum_expiry"] = "2027-01-10"
        self.assertIsNone(self.replay())

    def test_counterfactual_expiry_must_be_after_arrival(self):
        self.secondary["eta"] = "2027-01-08"
        self.assertIsNone(self.replay())

    def test_verifier_rejects_partial_allocation_in_shorter_plan(self):
        def corrupt_only_shorter(snapshot, **kwargs):
            plan = baseline.allocate(snapshot, **kwargs)
            second = next(lot for lot in snapshot["lots"] if lot["id"] == "hypothetical:second:SHIP-B")
            if second["expires_on"] == "2027-01-08":
                plan[0]["quantity"] -= 1
            return plan

        with patch("rushproof.dispatch_expiry_boundary.baseline", wraps=baseline) as local_baseline:
            local_baseline.allocate.side_effect = corrupt_only_shorter
            self.assertIsNone(self.replay())
            self.assertEqual(local_baseline.allocate.call_count, 2)

    def test_multiple_uncovered_orders_are_sorted_and_do_not_include_reservations(self):
        self.cohort = [TARGET, "ORD-ANOTHER"]
        self.snapshot["orders"] = [
            self.snapshot["orders"][0],
            *({"id": order_id, "ship_by": "2026-12-22", "demand": {SKU: 1}} for order_id in self.cohort),
        ]
        self.snapshot["lots"] = [lot for lot in self.snapshot["lots"] if lot["id"] != "LOT-RESIDUAL"]
        self.secondary = find_dispatch_replenishment(
            self.snapshot, self.reference, [PROT], self.cohort,
            {"sku": SKU, "demand_units": 2, "capacity_upper_bound": 0}, [_ship()],
            primary_proposal=_primary(), priority_sku="PART001",
        )
        boundary = self.replay()
        self.assertEqual(boundary["uncovered_order_ids"], ["ORD-ANOTHER", TARGET])
        self.assertEqual(boundary["covered_order_count"], 0)
        self.assertEqual(boundary["protected_count"], 1)

    def test_an_unknown_target_cannot_support_a_boundary(self):
        self.assertIsNone(self.replay(order_id="ORD-UNKNOWN"))
