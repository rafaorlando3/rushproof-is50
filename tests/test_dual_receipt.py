"""Exercise the two-receipt download and the original recovery verifier."""
from copy import deepcopy
import json
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import urlopen

from rushproof.dual_receipt import build_dual_receipt
from rushproof.triage import json_sha256
from scripts.serve_triage import handler_for
from scripts.verify_dual_receipt import verify_dual_receipt
from scripts.verify_recovery_receipt import verify_receipt
from tests.test_coverage_repair import case


def fixture(quantity=9, eta="2026-12-15"):
    return case(pending={"A": [
        {"sku": "A", "warehouse_id": "WAREHOUSE", "status": "Shipped", "quantity": quantity,
         "eta": eta, "shipment_id": "SHIP-2", "purchase_order_id": "PO-2",
         "supplier_id": "SCO-2", "supplier_name": "SCO 2"},
    ]})


def rehash(record):
    record["receipt_sha256"] = json_sha256({key: value for key, value in record.items() if key != "receipt_sha256"})


class DualReceiptTests(unittest.TestCase):
    def setUp(self):
        self.snapshot, self.deck = fixture()
        self.record = build_dual_receipt(self.deck)

    def test_build_keeps_primary_receipt_and_does_not_export_inventory(self):
        self.assertEqual(self.record["schema_version"], 1)
        self.assertEqual(self.record["kind"], "dual_receipt_rehearsal")
        self.assertNotIn("snapshot", self.record)
        self.assertNotIn("lots", self.record)
        snapshot_before = deepcopy(self.deck)
        self.record["secondary"]["eta"] = "2026-12-16"
        self.assertEqual(self.deck, snapshot_before)
        self.assertTrue(verify_receipt(self.record["primary"], self.snapshot)["snapshot_replayed"])

    def test_both_hypotheses_replay_with_the_original_snapshot(self):
        result = verify_dual_receipt(self.record, self.snapshot)
        self.assertTrue(result["snapshot_replayed"])
        self.assertFalse(result["native_source_rechecked"])
        self.assertEqual(result["hypothetical_minimum_expiry"], self.record["secondary"]["hypothetical_minimum_expiry"])

    def test_optional_shorter_expiry_replays_and_checks_a_separate_capture(self):
        default = verify_dual_receipt(self.record, self.snapshot, native_order=self.deck)
        self.assertNotIn("shorter_expiry_rehearsal", default)
        without_capture = verify_dual_receipt(self.record, self.snapshot, rehearse_shorter_expiry=True)
        with_capture = verify_dual_receipt(
            self.record, self.snapshot, native_order=self.deck, rehearse_shorter_expiry=True,
        )
        boundary = with_capture["shorter_expiry_rehearsal"]
        self.assertEqual(boundary, without_capture["shorter_expiry_rehearsal"])
        self.assertFalse(without_capture["shorter_expiry_capture_matched"])
        self.assertTrue(with_capture["shorter_expiry_capture_matched"])
        self.assertEqual(boundary["expiry"], "2027-01-10")
        self.assertEqual(boundary["uncovered_order_ids"], ["T"])
        self.assertFalse(boundary["target_complete"])
        self.assertEqual(boundary["protected_count"], 1)
        self.assertEqual(build_dual_receipt(self.deck), self.record)

        altered = deepcopy(self.deck)
        altered["dispatch_expiry_boundary"]["uncovered_order_ids"] = ["S1"]
        with self.assertRaisesRegex(ValueError, "differs from the captured SCO order"):
            verify_dual_receipt(
                self.record, self.snapshot, native_order=altered, rehearse_shorter_expiry=True,
            )

    def test_partial_receipt_replay_uses_the_same_stock_and_rejects_an_altered_capture(self):
        checked = verify_dual_receipt(
            self.record, self.snapshot, native_order=self.deck,
            rehearse_shorter_expiry=True, rehearse_partial_receipt=True,
        )
        self.assertTrue(checked["partial_receipt_capture_matched"])
        self.assertTrue(checked["shorter_expiry_capture_matched"])
        self.assertEqual(checked["partial_receipt_rehearsal"], self.deck["dispatch_partial_receipt"])
        self.assertNotIn("dispatch_partial_receipt", self.record)
        changed = deepcopy(self.deck)
        changed["dispatch_partial_receipt"]["received_units"] += 1
        with self.assertRaisesRegex(ValueError, "partial receipt rehearsal differs"):
            verify_dual_receipt(self.record, self.snapshot, native_order=changed, rehearse_partial_receipt=True)

    def test_digest_detects_original_expiry_tampering(self):
        self.record["primary"]["scenario"]["simulation"]["proposal"]["lot"]["expires_on"] = "2027-12-31"
        with self.assertRaisesRegex(ValueError, "fingerprint"):
            verify_dual_receipt(self.record, self.snapshot)

    def test_rehashed_stock_proof_and_expiry_fail_during_replay(self):
        for section, field, value in (
            ("shortage", "capacity_upper_bound", 100),
            ("secondary", "hypothetical_minimum_expiry", "2027-02-27"),
            ("secondary", "cohort_order_count", 123),
        ):
            with self.subTest(field=field):
                edited = deepcopy(self.record)
                edited[section][field] = value
                rehash(edited)
                with self.assertRaisesRegex(ValueError, "produced a different result"):
                    verify_dual_receipt(edited, self.snapshot)

    def test_extra_scope_and_wrong_primary_scenario_fail_even_when_rehashed(self):
        extra = deepcopy(self.record)
        extra["extra_field"] = "not allowed"
        rehash(extra)
        with self.assertRaisesRegex(ValueError, "Unsupported"):
            verify_dual_receipt(extra, self.snapshot)

        self.record["primary"]["scenario"]["id"] = "no_receipt"
        rehash(self.record)
        with self.assertRaisesRegex(ValueError, "coverage repair"):
            verify_dual_receipt(self.record, self.snapshot)

    def test_snapshot_is_mandatory_and_must_match(self):
        with self.assertRaisesRegex(ValueError, "original SCO snapshot"):
            verify_dual_receipt(self.record, None)
        edited = deepcopy(self.snapshot)
        edited["lots"][0]["quantity"] += 1
        with self.assertRaisesRegex(ValueError, "supplied snapshot differs"):
            verify_dual_receipt(self.record, edited)

    def test_separate_native_capture_rejects_a_coherent_substitute_lead(self):
        for quantity, eta in ((10, "2026-12-15"), (9, "2026-12-16")):
            with self.subTest(quantity=quantity, eta=eta):
                _, substituted = fixture(quantity=quantity, eta=eta)
                changed = build_dual_receipt(substituted)
                permissive = verify_dual_receipt(changed, self.snapshot)
                self.assertTrue(permissive["snapshot_replayed"])
                self.assertFalse(permissive["native_catalog_matched"])
                with self.assertRaisesRegex(ValueError, "differs from the independently captured SCO order"):
                    verify_dual_receipt(changed, self.snapshot, native_order=self.deck)
        self.assertTrue(verify_dual_receipt(self.record, self.snapshot, native_order=self.deck)["native_catalog_matched"])

    def test_primary_shipment_cannot_appear_twice_even_when_rehashed(self):
        self.record["secondary"]["shipment_id"] = self.deck["native_lead"]["shipment_id"]
        rehash(self.record)
        with self.assertRaisesRegex(ValueError, "shipments must be distinct"):
            verify_dual_receipt(self.record, self.snapshot)

    def test_legacy_incomplete_or_duplicate_deck_has_no_download(self):
        legacy = {k: v for k, v in self.deck.items() if k != "dispatch_replenishment"}
        self.assertIsNone(build_dual_receipt(legacy))
        duplicate = deepcopy(self.deck)
        duplicate["scenarios"].append(duplicate["scenarios"][-1])
        self.assertIsNone(build_dual_receipt(duplicate))

    def test_download_attachment_and_query_contract(self):
        assets = Path(__file__).resolve().parents[1] / "operator"
        order = self.deck["order_id"]
        workqueue = {
            "queue": {"orders": []}, "cases": {}, "suppliers": {order: {}},
            "inbound_recovery": {order: self.deck},
        }
        handler = handler_for({"scenarios": []}, assets, workqueue=workqueue)
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            loop = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
            loop.start()
            base = f"http://127.0.0.1:{server.server_port}/api/dual-receipt"
            try:
                with urlopen(f"{base}?order_id={order}", timeout=5) as reply:
                    self.assertEqual(json.load(reply), self.record)
                    self.assertEqual(reply.headers["Cache-Control"], "no-store")
                    self.assertRegex(reply.headers["Content-Disposition"],
                                     r'^attachment; filename="holiday-rush-two-receipt-[0-9a-f]{12}\.json"$')
                case_url = f"http://127.0.0.1:{server.server_port}/api/inbound-recovery?order_id={order}"
                with urlopen(case_url, timeout=5) as reply:
                    self.assertIs(json.load(reply)["dual_receipt_available"], True)
                for query, expected in (("", 400), ("?order_id=", 400), ("?order_id=A&order_id=B", 400),
                                        ("?order_id=missing", 404)):
                    with self.subTest(query=query), self.assertRaises(HTTPError) as failed:
                        urlopen(base + query, timeout=5)
                    with failed.exception as reply:
                        self.assertEqual(reply.code, expected)
            finally:
                server.shutdown()
                loop.join(2)


if __name__ == "__main__":
    unittest.main()
