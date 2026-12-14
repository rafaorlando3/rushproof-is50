"""The optional Monday simulation must never delay boot or replace a missing snapshot."""
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Thread
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen

from scripts import serve_triage as serve


class ImpactHTTPTests(unittest.TestCase):
    def start(self, monday=None):
        with patch.object(serve, "monday_forecast_for", return_value=monday or (404, {})):
            handler = serve.handler_for({"scenarios": []}, Path(__file__).resolve().parents[1] / "operator",
                                        live_budget=0, voice_budget=0)
        server = serve.bind_loopback(0, handler, False)
        thread = Thread(target=server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}/api/monday/impact"

    def fetch(self, url, status=200):
        try:
            response = urlopen(url, timeout=4)
        except HTTPError as exc:
            response = exc
        with response:
            self.assertEqual(response.status, status)
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            return json.load(response)

    @patch("rushproof.customer_impact.impact")
    def test_unknown_or_unverified_snapshot_has_no_results(self, calculate):
        self.fetch(self.start(), 409)
        self.fetch(self.start((200, {"snapshot_sha256": "different"})), 409)
        calculate.assert_not_called()

    @patch("rushproof.customer_impact.impact")
    def test_lazy_retry_concurrent_reads_and_no_error_leak(self, calculate):
        url = self.start((200, {"snapshot_sha256": serve.ARRIVAL_SNAPSHOT}))
        self.fetch(url + "?policy=strict", 400)
        calculate.assert_not_called()
        example = dict(simulation=True, release_allowed=False, physical_expiry_confirmed=False,
                       snapshot_sha256=serve.ARRIVAL_SNAPSHOT)
        calculate.side_effect = [ValueError("private details"), dict(example, release_allowed=True),
                                 dict(example, physical_expiry_confirmed=True), example]
        for _ in range(3):
            self.assertEqual(self.fetch(url, 409), {"status": "customer_impact_unverified"})
        with ThreadPoolExecutor(4) as pool:
            self.assertEqual(list(pool.map(self.fetch, [url] * 6)), [example] * 6)
        self.assertEqual(calculate.call_count, 4)
