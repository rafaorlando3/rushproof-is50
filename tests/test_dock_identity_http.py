"""Read-only /api/dock-identity: same gate as the dock and lot-rule examples, pinned bytes with the final LF,
negative controls over real HTTP. The route serves a fixed receipt, not a live simulation, and never a release."""
from hashlib import sha256
import json
from http.server import ThreadingHTTPServer
from pathlib import Path
import tempfile
from threading import Thread
import unittest
from unittest import mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from rushproof.reviewer_build import snapshot_identity
from rushproof.triage import json_sha256
from scripts import serve_triage
from scripts.serve_triage import (DOCK_EXAMPLE_SHA256, DOCK_IDENTITY_SHA256, HORIZON_GATED, PINNED_EXAMPLES,
                                  handler_for)

OPERATOR = Path(__file__).resolve().parents[1] / "operator"
PATH = "/api/dock-identity"
STOCK = {"as_of": "2026-12-11", "orders": [], "lots": [{"id": "L1", "sku": "PART004", "quantity": 1}]}
STOCK_HASH = snapshot_identity(STOCK)
CASES = {f"{n}|{t}|{d}|10|9" for n in ("advance", "wait") for t in (21, 20) for d in (19, 20)}


def envelope():
    body = {"schema_version": 1, "mode": "conditional_receiving_simulation", "dispatch_guarantee": False,
            "snapshot_sha256": STOCK_HASH, "total_orders": 2, "verified_stock_orders": 1,
            "optimistic_fefo_orders": 2, "protected_orders": 1,
            "shipments": [{"shipment_id": "SHIP-1", "without_orders": 1, "alternative_orders": 2,
                           "lines": [{"sku": "PART004", "eta": "2026-12-18", "required_quantity": 9,
                                      "minimum_expiry_inclusive": "2027-01-10"}]}]}
    return {**body, "evidence_sha256": json_sha256(body)}


class DockIdentityHTTPTests(unittest.TestCase):
    def setUp(self):
        self.horizon = envelope()
        for name, value in (("ARRIVAL_SNAPSHOT", STOCK_HASH), ("LOT_RULE_HORIZON", self.horizon["evidence_sha256"])):
            patcher = mock.patch.object(serve_triage, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.server = None
        self.configure()

    def configure(self, *, horizon=None, stock=STOCK, assets=OPERATOR, with_horizon=True):
        workqueue = {"queue": {"snapshot": {"sha256": STOCK_HASH}}, "cases": {}, "suppliers": {}}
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

    def call(self, path=PATH, *, data=None, method=None):
        req = Request(f"http://127.0.0.1:{self.server.server_port}{path}", data=data, method=method)
        try:
            result = urlopen(req, timeout=5)
        except HTTPError as error:
            result = error
        with result:
            return result.status, result.headers, result.read()

    def status(self, path=PATH, **kw):
        code, _, body = self.call(path, **kw)
        return code, json.loads(body)

    def test_serves_the_exact_pinned_bytes_with_lf(self):
        code, headers, body = self.call()
        raw = (OPERATOR / "dock-identity.json").read_bytes()
        self.assertEqual((code, body), (200, raw))
        self.assertTrue(body.endswith(b"}\n"))
        self.assertEqual(sha256(body).hexdigest(), DOCK_IDENTITY_SHA256)
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(headers["Cache-Control"], "no-store")
        doc = json.loads(body)
        self.assertEqual(doc["format"], "rushproof_dock_identity_v1")
        self.assertIs(doc["simulation_only"], True)
        self.assertIs(doc["release_allowed"], False)
        self.assertIs(doc["physical_confirmation"], False)
        self.assertEqual(set(doc["cases"]), CASES)
        # Canonical content equals the identity receipt pinned by the engine tests (fe4018fe...).
        self.assertEqual(json_sha256(doc), "fe4018fe33f474c1c50a04e702c9ea14a85b8e15af77e66709a19f2e7819a9c4")

    def test_receipt_carries_the_contrast_without_mixing_promises_and_baskets(self):
        c = json.loads((OPERATOR / "dock-identity.json").read_bytes())["cases"]
        row = lambda k: (c[k]["orders"], c[k]["reference_131"], c[k]["fefo_126"], c[k]["baskets"])
        self.assertEqual(row("advance|21|19|10|9"), (137, 131, 125, 274))
        self.assertEqual(row("wait|21|19|10|9"), (137, 131, 124, 274))
        self.assertEqual(row("advance|21|20|10|9"), (131, 129, 123, 262))
        self.assertEqual(row("wait|21|20|10|9"), (131, 131, 123, 261))
        self.assertEqual(row("advance|20|20|10|9"), (134, 131, 124, 268))
        self.assertEqual(row("wait|20|20|10|9"), (136, 131, 124, 273))
        self.assertEqual([i[:8] for i in c["advance|21|20|10|9"]["previous_131_missing"]], ["50e1fd5c", "846732b0"])
        self.assertEqual(c["wait|21|20|10|9"]["previous_131_missing"], [])

    def test_pin_and_registration_extend_only_the_maps(self):
        self.assertEqual(PINNED_EXAMPLES[PATH], ("dock-identity", "dock_identity", DOCK_IDENTITY_SHA256))
        self.assertEqual(PINNED_EXAMPLES["/api/dock-example"], ("dock-example", "dock_example", DOCK_EXAMPLE_SHA256))
        self.assertEqual(HORIZON_GATED, frozenset({"lot-rule", "dock-example", "dock-identity"}))
        self.assertEqual(len(PINNED_EXAMPLES), 4)

    def test_query_methods_and_neighbours_are_refused(self):
        self.assertEqual(self.status(PATH + "?case=advance"), (400, {"status": "invalid_dock_identity_query"}))
        self.assertEqual(self.call(PATH + "?")[0], 200)
        self.assertEqual(self.call(data=b"{}")[0], 404)
        for path in (PATH + "/", "/api/dock-identities", "/api/dock-identity.json", "/dock-identity.json"):
            with self.subTest(path=path):
                self.assertEqual(self.call(path)[0], 404)

    def test_same_gate_as_dock_example(self):
        cases = {
            "no receiving plan": dict(with_horizon=False),
            "no stock snapshot": dict(stock=None),
            "other snapshot": dict(stock={**STOCK, "as_of": "2026-12-12"}),
            "other receiving plan": dict(horizon=envelope() | {"total_orders": 3}),
        }
        for name, kw in cases.items():
            with self.subTest(name=name):
                self.configure(**kw)
                self.assertEqual(self.status(), (409, {"status": "dock_identity_incompatible"}))
                self.assertEqual(self.status("/api/dock-example"), (409, {"status": "dock_example_incompatible"}))
        other = {k: v for k, v in envelope().items() if k != "evidence_sha256"}
        other["shipments"] = [dict(other["shipments"][0], shipment_id="SHIP-2")]
        other["evidence_sha256"] = json_sha256(other)
        self.configure(horizon=other)
        self.assertEqual(self.status(), (409, {"status": "dock_identity_incompatible"}))

    def test_missing_or_tampered_file(self):
        raw = (OPERATOR / "dock-identity.json").read_bytes()
        with tempfile.TemporaryDirectory() as tmp:
            assets = Path(tmp)
            self.configure(assets=assets)
            self.assertEqual(self.status(), (404, {"status": "dock_identity_unavailable"}))
            doc = json.loads(raw)
            swapped = json.loads(raw)
            swapped["cases"]["advance|21|20|10|9"]["previous_131_missing"] = []
            forged = [
                raw[:-1],                                                         # final LF removed
                raw + b"\n",
                raw.replace(b'"release_allowed":false', b'"release_allowed":true'),
                raw.replace(b'"physical_confirmation":false', b'"physical_confirmation":true'),
                json.dumps(doc, indent=1).encode() + b"\n",                       # same content, other bytes
                json.dumps(swapped, sort_keys=True, separators=(",", ":")).encode() + b"\n",
            ]
            for body in forged:
                with self.subTest(forged=body[:40]):
                    self.assertNotEqual(body, raw)
                    (assets / "dock-identity.json").write_bytes(body)
                    self.assertEqual(self.status(), (409, {"status": "dock_identity_unverified"}))
            (assets / "dock-identity.json").write_bytes(raw)
            self.assertEqual(self.call()[0:3:2], (200, raw))

    def test_existing_examples_unchanged(self):
        for path, pin in (("/api/dock-example", DOCK_EXAMPLE_SHA256), ("/api/lot-rule-example", serve_triage.LOT_RULE_SHA256),
                          ("/api/arrival-example", serve_triage.ARRIVAL_EXAMPLE_SHA256)):
            with self.subTest(path=path):
                code, _, body = self.call(path)
                self.assertEqual((code, sha256(body).hexdigest()), (200, pin))


if __name__ == "__main__":
    unittest.main()
