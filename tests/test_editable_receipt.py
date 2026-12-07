"""Exercise the operator input, protected plan and trusted purchase lead."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import unittest

from rushproof.inbound_recovery import CONTEXT_FIELDS
from rushproof.operator_receipt import OperatorReceiptRehearsal, operator_dispatch_constraint_sha256
from rushproof.receipt_input import operator_receipt_proposal
from rushproof.triage import json_sha256
from scripts.verify_recovery_receipt import verify_receipt
from tests.test_inbound_recovery import CUTOFF, SNAPSHOT, build, supplier


NATIVE_SNAPSHOT = {
    **SNAPSHOT,
    "source": {"mode": "sco_native", "sco_connected": True, "include_confirmed_future_lots": False},
}
INPUTS = {"quantity": 1, "arrival": "2026-12-11", "expiry": "2027-01-03"}


class EditableReceiptTests(unittest.TestCase):
    def test_bounds_and_dates_even_without_a_receipt(self):
        deck = build()
        for bad in (
            {"quantity": True}, {"quantity": 1.0}, {"quantity": -1}, {"quantity": 6},
            {"arrival": "20261211"}, {"arrival": "2026-12-10"}, {"expiry": "2026-12-11"},
            {"quantity": 0, "expiry": "2026-12-11"},
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                operator_receipt_proposal(deck, {**INPUTS, **bad})
        self.assertEqual(operator_receipt_proposal(deck, {**INPUTS, "quantity": 0}), {"kind": "reallocate"})

    def test_concurrent_hypotheses_keep_the_same_protected_plan(self):
        rehearsal = OperatorReceiptRehearsal(NATIVE_SNAPSHOT, {"B": build()}, {"B": supplier()})
        hypotheses = [
            INPUTS, {**INPUTS, "expiry": CUTOFF}, {**INPUTS, "quantity": 0},
            {"quantity": 5, "arrival": "9999-12-30", "expiry": "9999-12-31"},
        ]
        sequential = [rehearsal.rehearse("B", item) for item in hypotheses]
        with ThreadPoolExecutor(max_workers=2) as pool:
            simultaneous = list(pool.map(lambda item: rehearsal.rehearse("B", item), hypotheses))
        self.assertEqual(simultaneous, sequential)
        self.assertEqual([item["scenario"]["simulation"]["status"] for item in sequential],
                         ["recoverable", "blocked", "blocked", "blocked"])
        for receipt in sequential:
            self.assertEqual(receipt["scenario"]["simulation"]["protected_order_ids"], ["A"])
            self.assertTrue(verify_receipt(receipt, NATIVE_SNAPSHOT)["snapshot_replayed"])

    def test_rejects_rehashed_lead_from_another_shipment(self):
        deck = deepcopy(build())
        deck["native_lead"]["shipment_id"] = "OTHER"
        deck["native_lead"]["quantity"] *= 10
        deck["evidence_sha256"] = json_sha256({field: deck[field] for field in CONTEXT_FIELDS})
        with self.assertRaisesRegex(ValueError, "do not match"):
            OperatorReceiptRehearsal(NATIVE_SNAPSHOT, {"B": deck}, {"B": supplier()})

    def test_replay_requires_native_snapshot_for_operator_input(self):
        rehearsal = OperatorReceiptRehearsal(NATIVE_SNAPSHOT, {"B": build()}, {"B": supplier()})
        receipt = rehearsal.rehearse("B", INPUTS)
        with self.assertRaisesRegex(ValueError, "require the native SCO stock"):
            verify_receipt(receipt, SNAPSHOT)


    def test_no_impact_for_blocked_and_empty_groups_are_a_valid_result(self):
        rehearsal = OperatorReceiptRehearsal(NATIVE_SNAPSHOT, {"B": build()}, {"B": supplier()})
        complete = rehearsal.rehearse("B", INPUTS)
        self.assertEqual(complete["scenario"]["dispatch_impact"], {
            "scenario_id": "operator_receipt", "alternative_only": [],
            "fefo_only": [], "protected_count": 1,
        })
        self.assertTrue(verify_receipt(complete, NATIVE_SNAPSHOT)["dispatch_impact_replayed"])
        blocked = rehearsal.rehearse("B", {**INPUTS, "expiry": CUTOFF})
        self.assertNotIn("dispatch_impact", blocked["scenario"])
        self.assertFalse(verify_receipt(blocked, NATIVE_SNAPSHOT)["dispatch_impact_replayed"])
        corrupted = deepcopy(blocked)
        corrupted["scenario"]["dispatch_impact"] = complete["scenario"]["dispatch_impact"]
        with self.assertRaisesRegex(ValueError, "does not match"):
            verify_receipt(corrupted, NATIVE_SNAPSHOT)

    def test_legacy_editable_download_replays_promise_and_marks_impact_unchecked(self):
        rehearsal = OperatorReceiptRehearsal(NATIVE_SNAPSHOT, {"B": build()}, {"B": supplier()})
        receipt = rehearsal.rehearse("B", INPUTS)
        original = deepcopy(receipt)
        del receipt["scenario"]["dispatch_impact"]
        with self.assertRaisesRegex(ValueError, "does not match"):
            verify_receipt(receipt, NATIVE_SNAPSHOT)
        del receipt["scenario"]["dispatch_impact_sha256"]
        replay = verify_receipt(receipt, NATIVE_SNAPSHOT)
        self.assertTrue(replay["snapshot_replayed"])
        self.assertFalse(replay["dispatch_impact_replayed"])
        initial_coverage = build()["scenarios"][0]
        initial_coverage["dispatch_impact"] = original["scenario"]["dispatch_impact"]
        with self.assertRaisesRegex(ValueError, "requires an editable"):
            verify_receipt(initial_coverage, NATIVE_SNAPSHOT)


    def test_optional_capacity_proof_stays_absent_when_the_bound_proves_nothing(self):
        rehearsal = OperatorReceiptRehearsal(NATIVE_SNAPSHOT, {"B": build()}, {"B": supplier()})
        result = rehearsal.rehearse("B", INPUTS)
        self.assertEqual(result["scenario"]["simulation"]["status"], "recoverable")
        self.assertNotIn("dispatch_constraint", result["scenario"])
        self.assertFalse(verify_receipt(result, NATIVE_SNAPSHOT)["dispatch_constraint_replayed"])
        blocked = rehearsal.rehearse("B", {**INPUTS, "expiry": CUTOFF})
        proof = {"scenario_id": "operator_receipt", "sku": "P", "demand_units": 1,
                 "capacity_upper_bound": 0, "cohort_order_count": 1, "ship_by_through": blocked["ship_by"]}
        blocked["scenario"]["dispatch_constraint"] = proof
        blocked["scenario"]["dispatch_constraint_sha256"] = operator_dispatch_constraint_sha256(
            blocked["scenario"]["simulation"], proof,
        )
        with self.assertRaisesRegex(ValueError, "proof has invalid inputs"):
            verify_receipt(blocked)
