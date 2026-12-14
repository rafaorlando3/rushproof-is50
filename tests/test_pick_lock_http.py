"""GET /api/pick-lock: the pinned pick-lock proof, only on the official snapshot and receiving plan. Read only."""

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

from rushproof.triage import json_sha256
from scripts import serve_triage
from scripts.serve_triage import handler_for

OPERATOR = Path(__file__).resolve().parents[1] / "operator"
PROOF = OPERATOR / "pick-lock.json"
PROOF_BYTES_SHA256 = "4c08fad1518123ad489c393ceefc21c15c8e817a50a69bd5ba123815228c623b"
STOCK = {"as_of": "2026-12-11", "orders": [], "lots": []}
OTHER_STOCK = {"as_of": "2026-12-11", "orders": [], "lots": [{"id": "X"}]}


def official_identity(snapshot):
    # The real snapshot is not shipped with the tests: stand in for its identity, nothing else.
    return serve_triage.ARRIVAL_SNAPSHOT if snapshot is STOCK else "0" * 64


class PickLockHTTPTests(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(serve_triage, "snapshot_identity", side_effect=official_identity)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.horizon = json.loads((OPERATOR / "receiving-horizon.json").read_text(encoding="utf-8"))
        self.server = None

    def serve(self, *, assets=OPERATOR, stock=STOCK, horizon=None, queue_hash=None):
        workqueue = {"queue": {"snapshot": {"sha256": queue_hash or serve_triage.ARRIVAL_SNAPSHOT}},
                     "cases": {}, "suppliers": {}, "receiving_horizon": horizon or self.horizon}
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

    def call(self, path="/api/pick-lock", *, data=None):
        request = Request(f"http://127.0.0.1:{self.server.server_port}{path}", data=data)
        try:
            result = urlopen(request, timeout=5)
        except HTTPError as error:
            result = error
        with result:
            return result.status, result.read()

    def assets_with(self, payload):
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder)
        if payload is not None:
            (folder / "pick-lock.json").write_bytes(payload)
        return folder

    def test_serves_the_pinned_proof_bytes(self):
        self.serve()
        status, body = self.call()
        self.assertEqual(status, 200)
        self.assertEqual(body, PROOF.read_bytes())
        self.assertEqual(sha256(body).hexdigest(), PROOF_BYTES_SHA256)
        proof = json.loads(body)
        self.assertEqual(json_sha256(proof), serve_triage.PICK_LOCK_SHA256)
        self.assertIs(proof["simulation"], True)
        self.assertIs(proof["expiry_confirmed"], False)
        self.assertEqual(proof["results"]["strict"]["one_swap"]["complete"], 389)

    def test_changed_number_is_refused(self):
        proof = json.loads(PROOF.read_bytes())
        proof["results"]["strict"]["locked_at"] = 390
        self.serve(assets=self.assets_with(json.dumps(proof, indent=1, sort_keys=True).encode() + b"\n"))
        self.assertEqual(self.call(), (409, json.dumps({"status": "pick_lock_unverified"}).encode()))

    def test_changed_links_are_refused(self):
        for key, value in (("snapshot_sha256", "a" * 64), ("plan_sha256", "b" * 64), ("expiry_confirmed", True)):
            with self.subTest(key=key):
                proof = json.loads(PROOF.read_bytes())
                proof[key] = value
                self.serve(assets=self.assets_with(json.dumps(proof).encode()))
                self.assertEqual(self.call()[0], 409)

    def test_links_are_checked_even_if_the_digest_were_repinned(self):
        for key, value in (("snapshot_sha256", "a" * 64), ("plan_sha256", "b" * 64), ("simulation", False),
                           ("expiry_confirmed", True), ("results", {"strict": {}})):
            with self.subTest(key=key):
                proof = json.loads(PROOF.read_bytes())
                proof[key] = value
                with mock.patch.object(serve_triage, "PICK_LOCK_SHA256", json_sha256(proof)):
                    self.serve(assets=self.assets_with(json.dumps(proof).encode()))
                    self.assertEqual(self.call()[0], 409)

    def test_gate_needs_the_served_plan_status_and_pin(self):
        other_pin = {**self.horizon, "evidence_sha256": "c" * 64}
        for result in ((409, self.horizon), (200, other_pin)):
            with self.subTest(status=result[0]), \
                    mock.patch.object(serve_triage, "receiving_horizon_for", return_value=result):
                self.serve()
                self.assertEqual(self.call(), (409, json.dumps({"status": "pick_lock_incompatible"}).encode()))
        with mock.patch.object(serve_triage, "receiving_horizon_for", return_value=(200, self.horizon)):
            self.serve(stock=OTHER_STOCK)
            self.assertEqual(self.call()[0], 409)

    def test_reformatted_same_proof_is_accepted_and_served_as_is(self):
        # The canonical digest pins values, not whitespace. The bytes served are the file bytes.
        payload = json.dumps(json.loads(PROOF.read_bytes())).encode()
        self.serve(assets=self.assets_with(payload))
        self.assertEqual(self.call(), (200, payload))

    def test_missing_or_broken_file(self):
        self.serve(assets=self.assets_with(None))
        self.assertEqual(self.call()[0], 404)
        self.serve(assets=self.assets_with(PROOF.read_bytes()[:-20]))
        self.assertEqual(self.call()[0], 409)

    def test_wrong_snapshot_is_incompatible(self):
        self.serve(stock=OTHER_STOCK)
        self.assertEqual(self.call(), (409, json.dumps({"status": "pick_lock_incompatible"}).encode()))
        self.serve(stock=None)
        self.assertEqual(self.call()[0], 409)

    def test_divergent_receiving_plan_is_incompatible(self):
        body = {key: value for key, value in self.horizon.items() if key != "evidence_sha256"}
        body["shipments"][0]["lines"][0]["required_quantity"] += 1
        self.serve(horizon={**body, "evidence_sha256": json_sha256(body)})
        self.assertEqual(self.call()[0], 409)

    def test_query_and_write_are_refused(self):
        self.serve()
        self.assertEqual(self.call("/api/pick-lock?policy=strict")[0], 400)
        self.assertEqual(self.call(data=b"{}")[0], 404)

    def test_failure_hides_only_this_section(self):
        self.serve(assets=self.assets_with(None))
        self.assertEqual(self.call("/api/pick-lock")[0], 404)
        self.assertEqual(self.call("/api/receiving-horizon")[0], 200)


if __name__ == "__main__":
    unittest.main()
