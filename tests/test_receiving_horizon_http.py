"""Receiving horizon HTTP contract drafted by Grok and integrated by Codex."""

from copy import deepcopy
import json
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from rushproof.triage import json_sha256
from scripts.serve_triage import ARRIVAL_SNAPSHOT, LOT_RULE_HORIZON, handler_for


SNAPSHOT_HASH = "a" * 64
MISSING = object()


def envelope(**overrides):
    body = {
        "schema_version": 1, "mode": "conditional_receiving_simulation", "dispatch_guarantee": False,
        "snapshot_sha256": SNAPSHOT_HASH, "total_orders": 2, "verified_stock_orders": 1,
        "optimistic_fefo_orders": 2, "protected_orders": 1,
        "shipments": [{"shipment_id": "SHIP-1", "without_orders": 1, "alternative_orders": 2,
                       "lines": [{"sku": "PART001", "eta": "2026-12-15", "required_quantity": 2,
                                  "minimum_expiry_inclusive": "2027-01-08"}]}],
        **overrides,
    }
    return {**body, "evidence_sha256": json_sha256(body)}


class ReceivingHorizonHTTPTests(unittest.TestCase):
    def setUp(self):
        self.configure(envelope())
        worker = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        worker.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(worker.join, 2)
        self.addCleanup(self.server.shutdown)

    def configure(self, body=MISSING, *, stock_snapshot=None, queue_hash=SNAPSHOT_HASH):
        workqueue = {"queue": {"snapshot": {"sha256": queue_hash}}, "cases": {}, "suppliers": {}}
        if body is not MISSING:
            workqueue["receiving_horizon"] = body
        assets = Path(__file__).resolve().parents[1] / "operator"
        handler = handler_for({"scenarios": []}, assets, workqueue=workqueue, stock_snapshot=stock_snapshot)
        if hasattr(self, "server"):
            self.server.RequestHandlerClass = handler
        else:
            self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)

    def request(self, suffix="", *, expected=200, data=None):
        req = Request(f"http://127.0.0.1:{self.server.server_port}/api/receiving-horizon" + suffix, data=data)
        try:
            result = urlopen(req, timeout=5)
        except HTTPError as error:
            result = error
        with result:
            self.assertEqual(result.status, expected)
            body = json.load(result)
            if expected != 200:
                self.assertEqual(set(body), {"status"})
            return body

    def test_returns_only_the_snapshot_bound_conditional_view(self):
        self.assertEqual(self.request(), envelope())

    def test_official_plan_and_shipment_are_bound_to_the_same_receipt(self):
        fixture = Path(__file__).resolve().parents[1] / "operator" / "receiving-horizon.json"
        plan = json.loads(fixture.read_bytes())
        self.assertEqual(plan["evidence_sha256"], LOT_RULE_HORIZON)
        self.configure(plan, queue_hash=ARRIVAL_SNAPSHOT)
        self.assertEqual(self.request(), plan)

        # Both checks matter. Keeping the old digest and recalculating a new one must fail.
        for field, value in (
            ("sku", "PART008"), ("supplier_id", "SUP-0005"), ("eta", "2026-12-17"),
            ("required_quantity", 97), ("minimum_expiry_inclusive", "2027-02-17"),
        ):
            with self.subTest(field=field):
                changed = deepcopy(plan)
                shipment = next(s for s in changed["shipments"] if s["shipment_id"] == "36e86923-ca13-47e2-ae82-f5d4acee8d44")
                target = shipment if field == "supplier_id" else shipment["lines"][0]
                self.assertNotEqual(target[field], value)
                target[field] = value
                self.configure(changed, queue_hash=ARRIVAL_SNAPSHOT)
                self.assertEqual(self.request(expected=409)["status"], "receiving_horizon_incompatible")

                del changed["evidence_sha256"]
                changed["evidence_sha256"] = json_sha256(changed)
                self.assertNotEqual(changed["evidence_sha256"], LOT_RULE_HORIZON)
                self.configure(changed, queue_hash=ARRIVAL_SNAPSHOT)
                self.assertEqual(self.request(expected=409)["status"], "receiving_horizon_incompatible")

    def test_missing_envelope_remains_unavailable(self):
        self.configure()
        self.request(expected=404)

    def test_stale_correctly_hashed_and_tampered_envelopes_fail(self):
        for data in (envelope(snapshot_sha256="b" * 64), {**envelope(), "total_orders": 3},
                     envelope(dispatch_guarantee=True), envelope(protected_orders=96), envelope(shipments=[])):
            with self.subTest(data=data):
                self.configure(data)
                self.request(expected=409)

    def test_mismatched_stock_rejects_even_with_matching_queue_hash(self):
        self.configure(envelope(), stock_snapshot={"orders": [], "lots": []})
        self.request(expected=409)

    def test_query_cannot_select_an_unverified_horizon(self):
        self.request("?shipment_id=SHIP-1", expected=400)

    def test_post_cannot_update_a_shipment(self):
        self.request(data=b"{}", expected=404)
