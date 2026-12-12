"""A verified export must reproduce the selected plan, including old exports."""
from copy import deepcopy
import unittest
from unittest.mock import patch

from rushproof.baseline import allocate
from rushproof.inbound_recovery import build_for_order
from rushproof.operator_receipt import OperatorReceiptRehearsal
from rushproof.rescue_certificate import certify_report
from rushproof.triage import classify_open_orders, json_sha256
from scripts.verify_recovery_receipt import verify_receipt
from tests.test_editable_receipt import NATIVE_SNAPSHOT
from tests.test_inbound_recovery import supplier


def _case():
    snapshot = {
        **NATIVE_SNAPSHOT,
        "orders": [
            {"id": "A", "ship_by": "2026-12-12", "demand": {"P": 2}},
            {"id": "B", "ship_by": "2026-12-12", "demand": {"P": 2}},
            {"id": "C", "ship_by": "2026-12-13", "demand": {"P": 1, "Q": 2}},
            {"id": "D", "ship_by": "2026-12-14", "demand": {"P": 1}},
        ],
        "lots": [
            {"id": "Q1", "sku": "Q", "quantity": 2, "available_on": "2026-12-11", "expires_on": "2027-01-10"},
        ],
    }
    orders = classify_open_orders(snapshot, allocate(snapshot, priority_sku="PART001"))
    certificate = next(c for c in certify_report(orders)["certificates"] if c["order_id"] == "B")
    lead = supplier(required_units=2)
    deck = build_for_order(snapshot, certificate, lead, protected_order_ids=[])
    return snapshot, OperatorReceiptRehearsal(snapshot, {"B": deck}, {"B": lead})


def _scarcity(prepared, order_id, proposal, ship_by):
    return prepared.simulate(order_id=order_id, proposal=proposal, alternate_coverage=True)


class ReceiptReplayTests(unittest.TestCase):
    def test_same_count_different_promises(self):
        snapshot, service = _case()
        inputs = {"quantity": 3, "arrival": "2026-12-11", "expiry": "2027-01-10"}
        with patch("rushproof.operator_receipt.simulate_operator_receipt", _scarcity):
            old = service.rehearse("B", inputs)
        current = service.rehearse("B", inputs)
        a, b = (r["scenario"]["simulation"] for r in (old, current))
        self.assertEqual(a["recovered_order_ids"], ["B", "D"])
        self.assertEqual(b["recovered_order_ids"], ["B", "C"])
        self.assertEqual(b["covered_by_same_input_fefo_only"], ["A"])
        self.assertTrue(verify_receipt(old, snapshot)["legacy_operator_plan"])
        self.assertNotIn("legacy_operator_plan", verify_receipt(current, snapshot))
        self.assertNotIn("legacy_operator_plan", verify_receipt(old))
        with self.assertRaisesRegex(ValueError, "reference simulation changed"):
            service.rehearse_joint("B", {
                "reference_inputs": inputs, "reference_simulation_sha256": a["simulation_sha256"],
            })

        # A new fingerprint does not turn a mixture into a valid historical plan.
        mixed = deepcopy(current)
        simulation = mixed["scenario"]["simulation"]
        simulation["result_plan_sha256"] = a["result_plan_sha256"]
        del simulation["simulation_sha256"]
        simulation["simulation_sha256"] = json_sha256(simulation)
        for key in list(mixed["scenario"]):
            if key.startswith(("dispatch_", "ingredient_")):
                del mixed["scenario"][key]
        with self.assertRaisesRegex(ValueError, "different result"):
            verify_receipt(mixed, snapshot)
