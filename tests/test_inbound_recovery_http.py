"""HTTP contract for the inbound recovery view (Grok, reconciled by Codex)."""

import json
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from scripts.serve_triage import handler_for


def order_payload(order_id):
    native_lead = {"shipment_id": "SH-1", "purchase_order_id": "PO-1", "supplier_id": "SUP-1",
                   "supplier_name": "Example", "eta": "2026-12-15", "quantity": 10,
                   "shelf_life_verified": False}
    scenarios = [
        {"id": name, "title": name, "origin": "snapshot_only" if lot is None else "hypothetical_receipt",
         "simulation": {"mode": "simulation", "order_id": order_id,
                        "status": "recoverable" if name == "minimum_receipt" else "blocked",
                        "proposal": {"lot": lot} if lot else {"kind": "reallocate"}}}
        for name, lot in (
            ("minimum_receipt", {"quantity": 4, "expires_on": "2027-01-11"}),
            ("expiry_boundary", {"quantity": 4, "expires_on": "2027-01-10"}),
            ("late_receipt", {"quantity": 4, "available_on": "2026-12-21"}),
            ("no_receipt", None),
        )
    ]
    return {"order_id": order_id, "sku": "PART001", "ship_by": "2026-12-20",
            "expiry_cutoff_exclusive": "2027-01-10", "native_lead": native_lead, "scenarios": scenarios,
            "as_of": "2026-12-11", "snapshot_sha256": "a" * 64, "deficit_units": 4,
            "evidence_sha256": "b" * 64}


class InboundRecoveryHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.recovery = {"scenarios": [{"id": "legacy-example"}]}
        cls.workqueue = {
            "queue": {"snapshot": {"as_of": "2026-12-11", "sha256": "a" * 64}, "orders": []},
            "cases": {},
            "suppliers": {
                order_id: {"case": {"order_id": order_id, "release_allowed": False}, "shipments": []}
                for order_id in ("order-a", "order-b", "order-no-lead")
            },
            "inbound_recovery": {order_id: order_payload(order_id) for order_id in ("order-a", "order-b")},
        }
        routes = handler_for({"scenarios": []}, Path(__file__).resolve().parents[1] / "operator",
                             recovery=cls.recovery, workqueue=cls.workqueue)
        server = ThreadingHTTPServer(("127.0.0.1", 0), routes)
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        worker.start()
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(worker.join, 2)
        cls.addClassCleanup(server.shutdown)
        cls.origin = f"http://127.0.0.1:{server.server_port}"

    def get(self, suffix, *, expected=200, data=None):
        request = Request(self.origin + suffix, data=data, headers={"Content-Type": "application/json"})
        try:
            response = urlopen(request, timeout=5)
        except HTTPError as exc:
            response = exc
        with response:
            self.assertEqual(response.status, expected, suffix)
            return json.load(response)

    def test_returns_exact_order_when_two_orders_share_a_shipment(self):
        for ident, envelope in self.workqueue["inbound_recovery"].items():
            self.assertEqual(self.get("/api/inbound-recovery?order_id=" + ident), envelope)
            self.assertRegex(envelope["evidence_sha256"], r"^[0-9a-f]{64}$")
            self.assertTrue(all(case["simulation"]["order_id"] == ident for case in envelope["scenarios"]))

    def test_malformed_and_missing_arguments_are_400(self):
        for query in ("", "?order_id=", "?order_id=order-a&order_id=order-b",
                      "?order_id=order-a&order_id=", "?order_id=order-a&extra="):
            with self.subTest(query=query):
                self.assertEqual(self.get("/api/inbound-recovery" + query, expected=400),
                                 {"status": "invalid_order_query"})

    def test_unknown_or_unavailable_order_has_no_legacy_fallback(self):
        for ident in ("missing", "order-no-lead"):
            self.assertEqual(self.get("/api/inbound-recovery?order_id=" + ident, expected=404),
                             {"status": "order_view_not_found"})
        self.assertEqual(self.get("/api/recovery"), self.recovery)

    def test_post_is_not_a_warehouse_write_route(self):
        self.get("/api/inbound-recovery?order_id=order-a", expected=404, data=b"{}")

    def test_supplier_flag_matches_catalog_and_preserves_hold(self):
        for ident in self.workqueue["suppliers"]:
            envelope = self.get("/api/supplier-coverage?order_id=" + ident)
            self.assertIs(envelope["case"]["release_allowed"], False)
            recovery = self.workqueue["inbound_recovery"].get(ident)
            self.assertIs(envelope.get("simulation_available", False), recovery is not None)
            self.assertEqual(envelope.get("simulation_lead"), recovery["native_lead"] if recovery else None)
        self.assertNotIn("simulation_available", self.workqueue["suppliers"]["order-a"])

    def test_native_evidence_and_minimum_hypothesis_remain_distinct(self):
        envelope = self.get("/api/inbound-recovery?order_id=order-a")
        lead = envelope["native_lead"]
        lot = envelope["scenarios"][0]["simulation"]["proposal"]["lot"]
        self.assertIs(lead["shelf_life_verified"], False)
        self.assertNotIn("expires_on", lead)
        self.assertEqual((lead["quantity"], lot["quantity"]), (10, 4))
