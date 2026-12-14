"""Read-only /api/dock-example: same gate as /api/lot-rule-example, pinned bytes, negative controls over real HTTP."""
from hashlib import sha256
import json
from http.server import ThreadingHTTPServer
from pathlib import Path
import shutil
import tempfile
from threading import Thread
import unittest
from unittest import mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from rushproof.reviewer_build import snapshot_identity
from rushproof.triage import json_sha256
from scripts import serve_triage
from scripts.serve_triage import DOCK_EXAMPLE_SHA256, PINNED_EXAMPLES, handler_for

OPERATOR = Path(__file__).resolve().parents[1] / "operator"
STOCK = {"as_of": "2026-12-11", "orders": [], "lots": [{"id": "L1", "sku": "PART004", "quantity": 1}]}
STOCK_HASH = snapshot_identity(STOCK)


def envelope(snapshot=STOCK_HASH):
    body = {"schema_version": 1, "mode": "conditional_receiving_simulation", "dispatch_guarantee": False,
            "snapshot_sha256": snapshot, "total_orders": 2, "verified_stock_orders": 1,
            "optimistic_fefo_orders": 2, "protected_orders": 1,
            "shipments": [{"shipment_id": "SHIP-1", "without_orders": 1, "alternative_orders": 2,
                           "lines": [{"sku": "PART004", "eta": "2026-12-18", "required_quantity": 9,
                                      "minimum_expiry_inclusive": "2027-01-10"}]}]}
    return {**body, "evidence_sha256": json_sha256(body)}


class DockExampleHTTPTests(unittest.TestCase):
    def setUp(self):
        self.horizon = envelope()
        # The real gate pins the registered snapshot and receiving plan. The test stands in matching values.
        for name, value in (("ARRIVAL_SNAPSHOT", STOCK_HASH), ("LOT_RULE_HORIZON", self.horizon["evidence_sha256"])):
            patcher = mock.patch.object(serve_triage, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.server = None
        self.configure()

    def configure(self, *, horizon=None, stock=STOCK, assets=OPERATOR, queue_hash=STOCK_HASH, with_horizon=True):
        workqueue = {"queue": {"snapshot": {"sha256": queue_hash}}, "cases": {}, "suppliers": {}}
        if with_horizon:
            workqueue["receiving_horizon"] = horizon or self.horizon
        handler = handler_for({"scenarios": []}, assets, workqueue=workqueue, stock_snapshot=stock)
        if self.server is None:
            self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
            worker = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
            worker.start()
            self.addCleanup(self.server.server_close)
            self.addCleanup(worker.join, 2)
            self.addCleanup(self.server.shutdown)
        else:
            self.server.RequestHandlerClass = handler

    def call(self, path="/api/dock-example", *, data=None, method=None):
        req = Request(f"http://127.0.0.1:{self.server.server_port}{path}", data=data, method=method)
        try:
            result = urlopen(req, timeout=5)
        except HTTPError as error:
            result = error
        with result:
            return result.status, result.headers, result.read()

    def status(self, path="/api/dock-example", **kw):
        code, _, body = self.call(path, **kw)
        return code, json.loads(body)

    def test_serves_the_exact_pinned_bytes(self):
        code, headers, body = self.call()
        self.assertEqual(code, 200)
        self.assertEqual(body, (OPERATOR / "dock-example.json").read_bytes())
        self.assertEqual(sha256(body).hexdigest(), DOCK_EXAMPLE_SHA256)
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(headers["Cache-Control"], "no-store")
        doc = json.loads(body)
        self.assertIs(doc["simulation_only"], True)
        self.assertIs(doc["release_allowed"], False)
        self.assertEqual([d["day"] for d in doc["days"]], ["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-22"])

    def test_pin_matches_the_shared_ficha(self):
        self.assertEqual(DOCK_EXAMPLE_SHA256, "1effac03ac6ecf742d72ee4e861414ab814640b28c9814087790845e8df222a9")
        self.assertEqual(sha256((OPERATOR / "dock-example.json").read_bytes()).hexdigest(), DOCK_EXAMPLE_SHA256)
        self.assertEqual(PINNED_EXAMPLES["/api/dock-example"], ("dock-example", "dock_example", DOCK_EXAMPLE_SHA256))

    def test_query_and_other_methods_are_refused(self):
        self.assertEqual(self.status("/api/dock-example?day=2026-12-18"), (400, {"status": "invalid_dock_example_query"}))
        self.assertEqual(self.status("/api/dock-example?"), (200, json.loads((OPERATOR / "dock-example.json").read_bytes())))
        self.assertEqual(self.call(data=b"{}")[0], 404)
        self.assertEqual(self.call("/api/dock-example/")[0], 404)
        self.assertEqual(self.call("/api/dock-examples")[0], 404)

    def test_same_gate_as_lot_rule(self):
        cases = {
            "no receiving plan": dict(with_horizon=False),
            "no stock snapshot": dict(stock=None),
            "other snapshot": dict(stock={**STOCK, "as_of": "2026-12-12"}),
            "other receiving plan": dict(horizon=envelope() | {"total_orders": 3}),
        }
        for name, kw in cases.items():
            with self.subTest(name=name):
                self.configure(**kw)
                self.assertEqual(self.status(), (409, {"status": "dock_example_incompatible"}))
                lot = self.status("/api/lot-rule-example")
                self.assertEqual(lot, (409, {"status": "lot_rule_example_incompatible"}))
        # A valid receiving plan that is not the one the lot rule refers to blocks both examples.
        other = {k: v for k, v in envelope().items() if k != "evidence_sha256"}
        other["shipments"] = [dict(other["shipments"][0], shipment_id="SHIP-2")]
        other["evidence_sha256"] = json_sha256(other)
        self.configure(horizon=other)
        self.assertEqual(self.status(), (409, {"status": "dock_example_incompatible"}))
        self.assertEqual(self.status("/api/lot-rule-example")[0], 409)
        self.assertEqual(self.status("/api/receiving-horizon")[0], 409)
        # This independent example relies on the snapshot and a valid source, not the chosen plan.
        code, _, body = self.call("/api/arrival-example")
        self.assertEqual((code, sha256(body).hexdigest()), (200, serve_triage.ARRIVAL_EXAMPLE_SHA256))
        self.configure(horizon={**other, "total_orders": 3})
        self.assertEqual(self.status("/api/arrival-example")[0], 409)

    def test_missing_or_tampered_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            assets = Path(tmp)
            self.configure(assets=assets)
            self.assertEqual(self.status(), (404, {"status": "dock_example_unavailable"}))
            raw = (OPERATOR / "dock-example.json").read_bytes()
            for forged in (raw.replace(b'"after":2', b'"after":1'), raw.replace(b'"release_allowed":false', b'"release_allowed":true'),
                           raw + b"\n", json.dumps(json.loads(raw), indent=1).encode()):
                with self.subTest(forged=forged[:30]):
                    self.assertNotEqual(forged, raw)
                    (assets / "dock-example.json").write_bytes(forged)
                    self.assertEqual(self.status(), (409, {"status": "dock_example_unverified"}))
            (assets / "dock-example.json").write_bytes(raw)
            code, _, body = self.call()
            self.assertEqual((code, body), (200, raw))

    def test_lot_rule_and_arrival_unchanged_by_the_new_route(self):
        code, _, body = self.call("/api/lot-rule-example")
        self.assertEqual((code, sha256(body).hexdigest()), (200, serve_triage.LOT_RULE_SHA256))
        code, _, body = self.call("/api/arrival-example")
        self.assertEqual((code, sha256(body).hexdigest()), (200, serve_triage.ARRIVAL_EXAMPLE_SHA256))


if __name__ == "__main__":
    unittest.main()
