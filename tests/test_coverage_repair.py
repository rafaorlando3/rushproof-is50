"""The same receipt can support a stronger, replayable allocation."""

import unittest
from unittest.mock import patch

from rushproof import baseline
from rushproof.inbound_recovery import build_for_order
from rushproof.recovery import PreparedRecovery
from rushproof.rescue_certificate import certify
from rushproof.triage import classify_open_orders
from scripts.verify_recovery_receipt import verify_receipt


def case(quantity=9, pending=None):
    snapshot = {
        "as_of": "2026-12-11", "risk_through": "2027-01-31", "min_shelf_life_days": 21,
        "orders": [
            {"id": "P", "ship_by": "2026-12-17", "demand": {"B": 1}},
            {"id": "E", "ship_by": "2026-12-20", "demand": {"A": 6}},
            *({"id": f"S{i}", "ship_by": f"2026-12-{20 + i}", "demand": {"A": 1}} for i in range(1, 5)),
            {"id": "T", "ship_by": "2026-12-27", "demand": {"A": 2}},
        ],
        "lots": [{"id": "P-stock", "sku": "B", "quantity": 1,
                  "available_on": "2026-12-11", "expires_on": "2027-02-07"}],
    }
    reference = baseline.allocate(snapshot, priority_sku="PART001")
    prepared = PreparedRecovery(snapshot, priority_sku="PART001", protected_order_ids=None)
    target = next(row for row in classify_open_orders(snapshot, reference)["unfilled"] if row["order_id"] == "T")
    certificate = certify(target)
    supplier = {
        "case": {"order_id": "T", "sku": "A", "ship_by": "2026-12-27",
                 "expiry_cutoff_exclusive": "2027-01-17", "required_units": 2},
        "shipments": [{"status": "Shipped", "shipment_id": "SHIP-1", "purchase_order_id": "PO-1",
                       "supplier_id": "SCO-1", "shelf_life_verified": False,
                       "quantity": quantity, "eta": "2026-12-15"}],
    }
    return snapshot, build_for_order(snapshot, certificate, supplier,
                                     protected_order_ids=prepared.protected_order_ids, prepared=prepared,
                                     pending=pending, warehouse="WAREHOUSE")


class CoverageRepairTests(unittest.TestCase):
    def test_same_offer_recovers_target_and_beats_fefo_without_changing_original_receipt(self):
        snapshot, deck = case()
        by_id = {entry["id"]: entry for entry in deck["scenarios"]}
        original = by_id["full_quantity"]["simulation"]
        witness = by_id["coverage_repair"]["simulation"]
        self.assertEqual(original["status"], "blocked")
        self.assertEqual(witness["status"], "recoverable")
        self.assertEqual(witness["proposal"]["lot"], original["proposal"]["lot"])
        self.assertEqual(witness["same_input_fefo"], original["same_input_fefo"])
        self.assertEqual(witness["same_input_fefo"]["complete_orders"], 5)
        self.assertEqual(witness["after"]["complete_orders"], 6)
        self.assertTrue(witness["after"]["target_complete"])
        self.assertEqual(witness["protected_order_ids"], ["P"])
        self.assertEqual(witness["violations"], [])
        self.assertEqual(witness["displaced_order_ids"], [])
        context = {key: value for key, value in deck.items() if key != "scenarios"}
        for scenario in (by_id["full_quantity"], by_id["coverage_repair"]):
            self.assertTrue(verify_receipt(context | {"scenario": scenario}, snapshot)["snapshot_replayed"])

    def test_optional_constraint_failure_preserves_the_verified_deck(self):
        _, complete = case()
        self.assertIn("dispatch_constraint", complete)
        with patch.object(PreparedRecovery, "dispatch_details_for", side_effect=ValueError("projection failed")):
            _, preserved = case()
        self.assertEqual(preserved, {key: value for key, value in complete.items() if key != "dispatch_constraint"})

    def test_second_lead_preserves_primary_scenario_and_disappears_on_replay_failure(self):
        pending = {"A": [
            {"sku": "A", "warehouse_id": "WAREHOUSE", "status": "Shipped", "quantity": 9,
             "eta": "2026-12-15", "shipment_id": "SHIP-2", "purchase_order_id": "PO-2",
             "supplier_id": "SCO-2", "supplier_name": "SCO 2"},
        ]}
        _, before = case()
        _, with_receipt = case(pending=pending)
        self.assertEqual(with_receipt["dispatch_replenishment"]["shipment_id"], "SHIP-2")
        self.assertIn("dispatch_expiry_boundary", with_receipt)
        self.assertIn("dispatch_partial_receipt", with_receipt)
        overlays = {"dispatch_replenishment", "dispatch_expiry_boundary", "dispatch_partial_receipt"}
        self.assertEqual(before, {key: value for key, value in with_receipt.items() if key not in overlays})
        with patch.object(PreparedRecovery, "dispatch_boundary_for", side_effect=ValueError("boundary failed")):
            _, unchanged = case(pending=pending)
        self.assertEqual(unchanged, {
            key: value for key, value in with_receipt.items() if key != "dispatch_expiry_boundary"
        })
        with patch.object(PreparedRecovery, "dispatch_partial_receipt_for", side_effect=ValueError("partial failed")):
            _, unchanged = case(pending=pending)
        self.assertEqual(unchanged, {
            key: value for key, value in with_receipt.items() if key != "dispatch_partial_receipt"
        })
        with patch("rushproof.recovery.find_dispatch_replenishment", side_effect=ValueError("secondary proof failed")):
            _, fallback = case(pending=pending)
        self.assertEqual(fallback, before)

    def test_already_recoverable_full_offer_has_no_redundant_alternative(self):
        _, deck = case(12)
        by_id = {entry["id"]: entry["simulation"] for entry in deck["scenarios"]}
        self.assertEqual(by_id["full_quantity"]["status"], "recoverable")
        self.assertNotIn("coverage_repair", by_id)
