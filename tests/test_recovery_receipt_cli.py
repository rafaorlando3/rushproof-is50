"""Check replay and integrity for the operator's recovery download."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from rushproof.inbound_recovery import CONTEXT_FIELDS, scenario_proposal
from rushproof.recovery import simulate
from rushproof.triage import json_sha256
from scripts.verify_recovery_receipt import verify_receipt
from tests.test_inbound_recovery import SNAPSHOT, build


class RecoveryReceiptTests(unittest.TestCase):
    def receipt(self, index=0):
        deck = build()
        scenario = deck.pop("scenarios")[index]
        return {**deck, "scenario": scenario}

    def test_replays_contextual_and_legacy_downloads(self):
        for index in (0, 1, 2, 3, 4):
            receipt = self.receipt(index)
            self.assertTrue(verify_receipt(receipt, SNAPSHOT)["context_checked_against_snapshot"])
            self.assertTrue(verify_receipt(receipt, SNAPSHOT)["snapshot_replayed"])
            self.assertFalse(verify_receipt(receipt)["context_checked_against_snapshot"])
            self.assertIsNone(verify_receipt(receipt["scenario"])["evidence_sha256"])

    def test_only_replayed_receipts_report_the_plan_comparison(self):
        for index, status in ((0, "recoverable"), (1, "blocked")):
            with self.subTest(status=status):
                receipt = self.receipt(index)
                sim = receipt["scenario"]["simulation"]
                result = verify_receipt(receipt, SNAPSHOT)
                self.assertEqual(result["status"], status)
                self.assertEqual(result["comparison"], {
                    "mode": "simulation",
                    "resulting_plan": sim["after"],
                    "same_input_fefo": sim["same_input_fefo"],
                    "protected_count": len(sim["protected_order_ids"]),
                })
                self.assertNotIn("comparison", verify_receipt(receipt))

    def test_refuses_changed_evidence_and_changed_simulation(self):
        receipt = self.receipt()
        receipt["native_lead"]["quantity"] += 1
        with self.assertRaisesRegex(ValueError, "evidence fingerprint"):
            verify_receipt(receipt)
        receipt = self.receipt()
        receipt["scenario"]["simulation"]["after"]["complete_orders"] += 1
        with self.assertRaisesRegex(ValueError, "simulation fingerprint"):
            verify_receipt(receipt)

    def test_replay_rejects_an_altered_result_even_with_a_new_fingerprint(self):
        receipt = self.receipt()
        simulation = receipt["scenario"]["simulation"]
        self.assertTrue(verify_receipt(receipt, SNAPSHOT)["snapshot_replayed"])
        simulation["after"]["complete_orders"] += 1
        simulation["simulation_sha256"] = json_sha256({
            key: value for key, value in simulation.items() if key != "simulation_sha256"
        })
        self.assertFalse(verify_receipt(receipt)["snapshot_replayed"])
        with self.assertRaisesRegex(ValueError, "Replaying the simulation produced a different result"):
            verify_receipt(receipt, SNAPSHOT)

    def test_refuses_changed_snapshot_and_mixed_order(self):
        receipt = self.receipt()
        moved = deepcopy(SNAPSHOT)
        moved["lots"][0]["quantity"] += 1
        with self.assertRaisesRegex(ValueError, "snapshot differs"):
            verify_receipt(receipt, moved)
        receipt["order_id"] = "another"
        context = {field: receipt[field] for field in CONTEXT_FIELDS}
        receipt["evidence_sha256"] = json_sha256(context)
        with self.assertRaisesRegex(ValueError, "do not describe the same"):
            verify_receipt(receipt)


    def test_rejects_rehashed_expiry_control_with_eligible_or_oversized_lot(self):
        receipt = self.receipt(1)
        original = receipt["scenario"]["simulation"]
        changed = deepcopy(original["proposal"])
        changed["lot"].update(expires_on="2027-01-03", quantity=999)
        receipt["scenario"]["simulation"] = simulate(
            SNAPSHOT, order_id="B", proposal=changed,
            protected_order_ids=original["protected_order_ids"], priority_sku="PART001",
        )
        self.assertEqual(receipt["scenario"]["simulation"]["status"], "recoverable")
        with self.assertRaisesRegex(ValueError, "named scenario"):
            verify_receipt(receipt, SNAPSHOT)

    def test_rejects_evidence_from_another_snapshot_even_without_replay(self):
        receipt = self.receipt()
        original = receipt["scenario"]["simulation"]
        moved = deepcopy(SNAPSHOT)
        moved["lots"][0]["expires_on"] = "2028-01-15"
        receipt["scenario"]["simulation"] = simulate(
            moved, order_id="B", proposal=original["proposal"],
            protected_order_ids=original["protected_order_ids"], priority_sku="PART001",
        )
        with self.assertRaisesRegex(ValueError, "different snapshots"):
            verify_receipt(receipt)


    def test_rejects_rehashed_cutoff_or_deficit_inconsistent_with_snapshot(self):
        for index, field, changed in ((1, "expiry_cutoff_exclusive", "2027-01-03"), (0, "deficit_units", 5)):
            with self.subTest(field=field):
                receipt = self.receipt(index)
                receipt[field] = changed
                context = {name: receipt[name] for name in CONTEXT_FIELDS}
                receipt["evidence_sha256"] = json_sha256(context)
                scenario = receipt["scenario"]
                scenario["simulation"] = simulate(
                    SNAPSHOT, order_id="B", proposal=scenario_proposal(context, scenario["id"]),
                    protected_order_ids=scenario["simulation"]["protected_order_ids"], priority_sku="PART001",
                )
                self.assertFalse(verify_receipt(receipt)["context_checked_against_snapshot"])
                with self.assertRaisesRegex(ValueError, field):
                    verify_receipt(receipt, SNAPSHOT)

    def test_changed_dispatch_date_cannot_carry_forward_the_existing_comparison(self):
        receipt = self.receipt()
        verified = verify_receipt(receipt, SNAPSHOT)
        self.assertTrue(verified["snapshot_replayed"])
        self.assertIn("comparison", verified)

        shifted = deepcopy(receipt)
        shifted["ship_by"] = "2026-12-17"
        shifted["evidence_sha256"] = json_sha256({name: shifted[name] for name in CONTEXT_FIELDS})
        self.assertNotIn("comparison", verify_receipt(shifted))
        with self.assertRaisesRegex(ValueError, "ship_by"):
            verify_receipt(shifted, SNAPSHOT)

        self.assertEqual(verify_receipt(receipt, SNAPSHOT)["comparison"], verified["comparison"])

    def test_changed_planning_horizon_requires_a_new_snapshot_comparison(self):
        receipt = self.receipt()
        self.assertTrue(verify_receipt(receipt, SNAPSHOT)["snapshot_replayed"])

        shorter = {**SNAPSHOT, "risk_through": "2026-12-31"}
        with self.assertRaisesRegex(ValueError, "supplied snapshot differs"):
            verify_receipt(receipt, shorter)
        self.assertNotIn("comparison", verify_receipt(receipt))

    def run_cli(self, body, snapshot=None):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "operator proof.json"
            path.write_text(body, encoding="utf-8")
            command = [sys.executable, "-B", "-m", "scripts.verify_recovery_receipt", str(path)]
            if snapshot is not None:
                stock = path.with_name("stock.json")
                stock.write_text(snapshot, encoding="utf-8")
                command.extend(["--snapshot", str(stock)])
            return subprocess.run(command, cwd=Path(__file__).resolve().parents[1],
                                  capture_output=True, text=True, timeout=30)

    def assert_rejected(self, body, message, snapshot=None):
        result = self.run_cli(body, snapshot)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertEqual(result.stdout, "")
        self.assertNotIn("Traceback", result.stderr)
        self.assertIn(message, result.stderr)

    def test_duplicate_fields_cannot_hide_behind_a_valid_fingerprint(self):
        body = json.dumps(self.receipt())
        nested = body.replace('"simulation": {', '"simulation": {"mode": "live", ', 1)
        self.assertNotEqual(nested, body)
        for text in ('{"order_id":"other",' + body[1:], nested):
            with self.subTest(field="mode" if text == nested else "order_id"):
                self.assertEqual(json.loads(text), json.loads(body))
                self.assert_rejected(text, "duplicate fields")
        stock = '{"orders":[],' + json.dumps(SNAPSHOT)[1:]
        self.assert_rejected(body, "duplicate fields", stock)

    def test_snapshot_cannot_silently_disable_replay(self):
        body = json.dumps(self.receipt())
        for stock in ("null", "[]"):
            with self.subTest(snapshot=stock):
                self.assert_rejected(body, "--snapshot", stock)
        for stock in (None, json.dumps(SNAPSHOT)):
            result = self.run_cli(body, stock)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIs(json.loads(result.stdout)["snapshot_replayed"], stock is not None)

    def test_nonfinite_json_never_counts_as_a_valid_download(self):
        body = json.dumps(self.receipt())
        for number in ("NaN", "Infinity", "-Infinity", "1e999"):
            with self.subTest(number=number):
                self.assert_rejected('{"extra":' + number + ',' + body[1:], "non-finite")

    def test_wrong_or_ambiguous_receipt_gives_actionable_error(self):
        self.assert_rejected('{"kind":"rushproof_paired_promise_receipt_v1"}', "scripts.verify_paired_units")
        self.assert_rejected('{"scenario":null}', "recovery download")
        self.assert_rejected(json.dumps({**self.receipt(), "simulation": {}}), "Ambiguous")
