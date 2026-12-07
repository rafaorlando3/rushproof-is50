"""Black-box scenario checks contributed by Grok and reconciled with the snapshot schema."""
from copy import deepcopy
from datetime import date, timedelta
import unittest

from rushproof.recovery import simulate


def _base_snapshot():
    return {
        "as_of": "2026-12-11", "risk_through": "2027-01-31", "min_shelf_life_days": 21,
        "orders": [
            {"id": "ORD-PROTECTED", "ship_by": "2026-12-20", "demand": {"COOKIE": 10, "CANDY": 5}},
            {"id": "ORD-RECOVER", "ship_by": "2026-12-22", "demand": {"COOKIE": 8, "CANDY": 4}},
        ],
        "lots": [
            {"id": "LOT-COOKIE-A", "sku": "COOKIE", "quantity": 10,
             "available_on": "2026-12-01", "expires_on": "2027-01-15"},
            {"id": "LOT-CANDY-A", "sku": "CANDY", "quantity": 9,
             "available_on": "2026-12-01", "expires_on": "2027-01-20"},
        ],
    }


def _receipt():
    return {
        "kind": "confirmed_receipt", "evidence_ref": "PO-HYP-001",
        "lot": {"id": "LOT-COOKIE-NEW", "sku": "COOKIE", "quantity": 8,
                "available_on": "2026-12-12", "expires_on": "2027-02-01"},
    }


class TestRecoveryScenarios(unittest.TestCase):
    def test_hypothetical_receipt_recovers_basket_keeps_protected(self):
        snapshot = _base_snapshot()
        original = deepcopy(snapshot)
        result = simulate(snapshot, order_id="ORD-RECOVER", proposal=_receipt(),
                          protected_order_ids=("ORD-PROTECTED",))
        self.assertEqual(result["schema_version"], 1)
        self.assertEqual(result["mode"], "simulation")
        self.assertEqual(result["status"], "recoverable")
        self.assertEqual(result["before"]["complete_orders"], 1)
        self.assertEqual(result["after"]["complete_orders"], 2)
        self.assertEqual(result["same_input_fefo"]["complete_orders"], 2)
        self.assertEqual(result["coverage_change_vs_same_input_fefo"], 0)
        self.assertEqual(result["recovered_order_ids"], ["ORD-RECOVER"])
        self.assertEqual(result["protected_order_ids"], ["ORD-PROTECTED"])
        self.assertEqual(result["violations"], [])
        self.assertEqual(snapshot, original, "snapshot must not be mutated")

    def test_validity_boundary_exactly_at_target_cutoff(self):
        snapshot = _base_snapshot()
        cutoff = date.fromisoformat(snapshot["orders"][1]["ship_by"]) + timedelta(
            days=snapshot["min_shelf_life_days"],
        )
        proposal = _receipt()
        proposal["lot"]["expires_on"] = cutoff.isoformat()
        result = simulate(snapshot, order_id="ORD-RECOVER", proposal=proposal,
                          protected_order_ids=("ORD-PROTECTED",))
        self.assertEqual(result["status"], "blocked")
        self.assertFalse(result["after"]["target_complete"])
        self.assertEqual(result["after"], result["before"])

    def test_shorter_life_only_recovers_target_through_an_unlocked_swap(self):
        snapshot = _base_snapshot()
        proposal = _receipt()
        proposal["lot"]["expires_on"] = "2027-01-12"
        result = simulate(snapshot, order_id="ORD-RECOVER", proposal=proposal)
        self.assertEqual(result["status"], "recoverable")
        self.assertTrue(result["after"]["target_complete"])
        self.assertEqual(result["violations"], [])

    def test_receipt_on_dispatch_date_is_eligible(self):
        snapshot = _base_snapshot()
        proposal = _receipt()
        proposal["lot"]["available_on"] = "2026-12-22"
        result = simulate(snapshot, order_id="ORD-RECOVER", proposal=proposal,
                          protected_order_ids=("ORD-PROTECTED",))
        self.assertEqual(result["status"], "recoverable")

    def test_receipt_after_dispatch_keeps_unmodified_plan(self):
        snapshot = _base_snapshot()
        proposal = _receipt()
        proposal["lot"]["available_on"] = "2026-12-23"
        result = simulate(snapshot, order_id="ORD-RECOVER", proposal=proposal,
                          protected_order_ids=("ORD-PROTECTED",))
        self.assertEqual(result["status"], "blocked")
        self.assertIn("after dispatch", result["reason"])
        self.assertEqual(result["displaced_order_ids"], [])
        self.assertEqual(result["before"], result["after"])

    def test_protection_prevents_swap(self):
        snapshot = _base_snapshot()
        result = simulate(snapshot, order_id="ORD-RECOVER", proposal={"kind": "reallocate"},
                          protected_order_ids=("ORD-PROTECTED",))
        self.assertEqual(result["status"], "blocked")
        self.assertIn("ORD-PROTECTED", result["protected_order_ids"])
        self.assertNotIn("ORD-PROTECTED", result["displaced_order_ids"])
        self.assertEqual(result["result_plan_sha256"], result["reference_plan_sha256"])

    def test_no_mutation_and_stable_hash(self):
        snapshot = _base_snapshot()
        original = deepcopy(snapshot)
        proposal = _receipt()
        first = simulate(snapshot, order_id="ORD-RECOVER", proposal=proposal)
        second = simulate(snapshot, order_id="ORD-RECOVER", proposal=proposal)
        self.assertEqual(snapshot, original)
        self.assertEqual(first, second)
        proposal["evidence_ref"] = "PO-HYP-002"
        new_evidence = simulate(snapshot, order_id="ORD-RECOVER", proposal=proposal)
        self.assertEqual(first["snapshot_sha256"], new_evidence["snapshot_sha256"])
        self.assertNotEqual(first["simulation_sha256"], new_evidence["simulation_sha256"])
        self.assertEqual(first["proposal"]["evidence_ref"], "PO-HYP-001")

    def test_receipt_is_hypothetical_not_observed(self):
        snapshot = _base_snapshot()
        result = simulate(snapshot, order_id="ORD-RECOVER", proposal=_receipt())
        self.assertEqual(result["proposal_kind"], "confirmed_receipt")
        self.assertEqual(result["mode"], "simulation")
        self.assertEqual(result["proposal"]["evidence_ref"], "PO-HYP-001")
        self.assertEqual(len(snapshot["lots"]), 2)
