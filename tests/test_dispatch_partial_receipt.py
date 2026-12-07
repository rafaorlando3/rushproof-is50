"""Grok's partial-receipt controls using the verified allocation fixture."""

import copy
import unittest

from rushproof import baseline
from rushproof.dispatch_expiry_boundary import replay_partial_receipt
from rushproof.dispatch_replenishment import find_dispatch_replenishment
from rushproof.recovery import residual_snapshot
from rushproof.triage import json_sha256
from tests.test_dispatch_replenishment import PROT, SKU, TARGET, _primary, _ship, _snapshot


class TestReplayPartialReceipt(unittest.TestCase):
    def setUp(self):
        self.snapshot = _snapshot()
        self.reference = [{"order_id": PROT, "lot_id": "LOT-LOCKED", "quantity": 2}]
        self.protected = [PROT]
        self.cohort = [TARGET, "ORD-FEFO-A", "ORD-FEFO-B"]

    def witness(self, capacity):
        return find_dispatch_replenishment(
            self.snapshot, self.reference, self.protected, self.cohort,
            {"sku": SKU, "demand_units": 28, "capacity_upper_bound": capacity}, [_ship()],
            primary_proposal=_primary(), priority_sku="PART001",
        )

    def replay(self, witness):
        return replay_partial_receipt(
            self.snapshot, self.reference, self.protected, self.cohort, witness,
            order_id=TARGET, priority_sku="PART001",
        )

    def test_exact_coverage_and_missing_target_with_one_of_two_units(self):
        witness = self.witness(26)
        before = copy.deepcopy((self.snapshot, self.reference, self.protected, self.cohort, witness))
        result = self.replay(witness)
        self.assertEqual(result["scenario_id"], "coverage_repair")
        self.assertEqual(result["mode"], "simulation")
        self.assertEqual(result["expiry"], witness["hypothetical_minimum_expiry"])
        self.assertEqual((result["received_units"], result["required_units"]), (1, 2))
        self.assertEqual((result["covered_order_count"], result["cohort_order_count"]), (2, 3))
        self.assertEqual(result["protected_count"], 1)
        self.assertEqual(result["uncovered_order_ids"], [TARGET])
        self.assertFalse(result["target_complete"])
        self.assertRegex(result["plan_sha256"], r"^[a-f0-9]{64}$")
        self.assertEqual((self.snapshot, self.reference, self.protected, self.cohort, witness), before)

    def test_zero_eligible_units_has_a_verified_result(self):
        self.snapshot["lots"][0]["quantity"] = 27
        witness = self.witness(27)
        before = copy.deepcopy((self.snapshot, self.reference, witness))
        result = self.replay(witness)
        self.assertEqual((result["received_units"], result["required_units"]), (0, 1))
        self.assertEqual(result["uncovered_order_ids"], [TARGET])
        self.assertEqual(result["protected_count"], 1)
        self.assertFalse(result["target_complete"])
        self.assertEqual((self.snapshot, self.reference, witness), before)

    def test_incoherent_witness_returns_none(self):
        witness = self.witness(26)
        for changes in ({"sku": "OTHER"}, {"plan_sha256": "0" * 64}, {"hypothetical_receipt_units": True}):
            with self.subTest(changes=changes):
                self.assertIsNone(self.replay(witness | changes))

    def test_all_covered_without_extra_units_has_no_failure_to_report(self):
        witness = self.witness(26)
        # Rebuild a valid witness for a deliberately oversupplied control.
        witness["hypothetical_receipt_units"] = 3
        lot = {"id": "hypothetical:second:" + witness["shipment_id"], "sku": SKU, "quantity": 3,
               "available_on": witness["eta"], "expires_on": witness["hypothetical_minimum_expiry"]}
        full = self.snapshot | {"lots": [*self.snapshot["lots"], lot]}
        witness["plan_sha256"] = json_sha256(self.reference + baseline.allocate(
            residual_snapshot(full, self.reference, set(self.cohort)), priority_sku="PART001",
        ))
        self.assertIsNone(self.replay(witness))
