"""Read-only HTTP contract for /api/lot and its native SCO transport."""

import base64
from contextlib import redirect_stderr, redirect_stdout
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

from scripts import private_lot
from scripts.serve_triage import handler_for


AUTHORIZED_QUERY = {
    "sku": "PART001",
    "warehouse": "WH1",
    "as_of": "2026-12-11",
}

SENTINEL_USER = "readonly-sentinel-user"
SENTINEL_PASSWORD = "readonly-sentinel-pass-98765"
SENTINEL_URL = "https://sco-private-sentinel.example.test/api/lot"
SENTINEL_BASIC = base64.b64encode(
    f"{SENTINEL_USER}:{SENTINEL_PASSWORD}".encode("utf-8")
).decode("ascii")
SENTINELS = (SENTINEL_USER, SENTINEL_PASSWORD, SENTINEL_URL, SENTINEL_BASIC)


def _write_transport_script(directory, log_path, *, fail=False):
    script = directory / ("fail_transport.py" if fail else "ok_transport.py")
    if fail:
        script.write_text(
            "import os, sys\n"
            "sys.stderr.write(\n"
            "    f'auth={os.environ.get(\"SCO_LOT_USER\")}:{os.environ.get(\"SCO_LOT_PASSWORD\")} '\n"
            "    f'url={os.environ.get(\"SCO_LOT_URL\")}\\n'\n"
            ")\n"
            "raise SystemExit(1)\n",
            encoding="utf-8",
        )
    else:
        script.write_text(
            "import json, pathlib, sys\n"
            f"log_path = pathlib.Path({str(log_path)!r})\n"
            "query = json.loads(sys.stdin.read())\n"
            "with log_path.open('a', encoding='utf-8') as handle:\n"
            "    handle.write(json.dumps(query, sort_keys=True) + '\\n')\n"
            "payload = {\n"
            "    'status': 'eligible',\n"
            "    'sku': query['sku'],\n"
            "    'warehouse': query['warehouse'],\n"
            "    'as_of': query['as_of'],\n"
            "    'lot_id': 'LOT-READONLY-01',\n"
            "    'quantity': 12,\n"
            "}\n"
            "sys.stdout.write(json.dumps(payload))\n",
            encoding="utf-8",
        )
    return [sys.executable, str(script)]


class LotServiceStartupTests(unittest.TestCase):
    def setUp(self):
        self.docker = ["docker", "--context", "test-sco"]
        self.container = "test-warehouse"
        self.commands = self.start_patch(patch.object(private_lot.subprocess, "run"))
        self.isolation = self.start_patch(patch.object(private_lot, "require_isolation"))
        self.sessions = self.start_patch(patch.object(private_lot, "iris_session"))
        self.console = StringIO()
        self.start_patch(redirect_stdout(self.console))
        self.start_patch(redirect_stderr(self.console))

    def start_patch(self, patcher):
        self.addCleanup(patcher.__exit__, None, None, None)
        return patcher.__enter__()

    def install(self):
        private_lot.install(self.docker, self.container, SENTINEL_PASSWORD)

    def test_slow_first_read_retries_once_without_repeating_installation(self):
        self.commands.side_effect = [
            subprocess.CompletedProcess([], 0),
            subprocess.TimeoutExpired(["docker"], 11),
            subprocess.CompletedProcess([], 0, stdout='{ "status": "missing" }\n200'),
        ]
        self.install()
        copy, first_read, second_read = self.commands.call_args_list
        self.assertEqual(copy.args[0][len(self.docker)], "cp")
        self.assertEqual(first_read, second_read)
        self.assertEqual(first_read.kwargs["timeout"], 11)
        self.assertIn("Retrying that read once", self.console.getvalue())
        self.assertIn("service ready", self.console.getvalue())
        self.assertNotIn(SENTINEL_PASSWORD, self.console.getvalue())
        self.isolation.assert_called_once_with(self.docker, self.container)
        self.assertEqual(self.sessions.call_count, 2)

    def test_two_timeouts_stop_before_readiness(self):
        self.commands.side_effect = [
            subprocess.CompletedProcess([], 0),
            subprocess.TimeoutExpired(["docker"], 11),
            subprocess.TimeoutExpired(["docker"], 11),
        ]
        with self.assertRaisesRegex(ValueError, "lot check timed out twice"):
            self.install()
        self.assertEqual(self.commands.call_count, 3)
        self.assertNotIn("service ready", self.console.getvalue())

    def test_authentication_failure_is_never_retried(self):
        self.commands.side_effect = [
            subprocess.CompletedProcess([], 0),
            subprocess.CompletedProcess([], 0, stdout="{}\n401"),
        ]
        with self.assertRaisesRegex(ValueError, "HTTP 401"):
            self.install()
        self.assertEqual(self.commands.call_count, 2)
        self.assertNotIn("Retrying", self.console.getvalue())


class LotReadonlyHTTPTests(unittest.TestCase):
    def _start_server(self, *, fail_transport=False):
        temp_ctx = TemporaryDirectory(prefix="is50-lot-readonly-")
        self.addCleanup(temp_ctx.cleanup)
        temp_dir = Path(temp_ctx.name)
        assets_dir = temp_dir / "operator"
        assets_dir.mkdir()
        log_path = temp_dir / "transport-calls.jsonl"
        lot_command = _write_transport_script(temp_dir, log_path, fail=fail_transport)
        catalog = {
            "scenarios": [
                {
                    "id": "readonly-sample",
                    "lot_query": dict(AUTHORIZED_QUERY),
                }
            ]
        }
        routes = handler_for(catalog, assets_dir, lot_command=lot_command)
        server = ThreadingHTTPServer(("127.0.0.1", 0), routes)
        worker = Thread(
            target=server.serve_forever,
            kwargs={"poll_interval": 0.05},
            daemon=True,
        )
        worker.start()
        self.addCleanup(server.server_close)
        self.addCleanup(worker.join, 2)
        self.addCleanup(server.shutdown)
        return server.server_port, log_path

    def _request(self, port, method, path, *, body=None):
        headers = {}
        payload = None
        if body is not None:
            payload = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
            headers["Content-Length"] = str(len(payload))
        conn = HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            conn.request(method, path, body=payload, headers=headers)
            response = conn.getresponse()
            raw_body = response.read().decode("utf-8", errors="replace")
            raw_headers = "\n".join(f"{k}: {v}" for k, v in response.getheaders())
            return response.status, raw_headers, raw_body
        finally:
            conn.close()

    def _assert_no_credentials_exposed(self, raw_headers, raw_body):
        combined = raw_headers + "\n" + raw_body
        for secret in SENTINELS:
            self.assertNotIn(secret, combined)

    def _read_transport_calls(self, log_path):
        if not log_path.exists():
            return []
        return [
            json.loads(line)
            for line in log_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]

    def test_write_methods_are_rejected_without_invoking_native_transport(self):
        env_patch = {
            "SCO_LOT_USER": SENTINEL_USER,
            "SCO_LOT_PASSWORD": SENTINEL_PASSWORD,
            "SCO_LOT_URL": SENTINEL_URL,
        }
        with patch.dict(os.environ, env_patch, clear=False):
            port, log_path = self._start_server()
            query_suffix = urlencode(AUTHORIZED_QUERY)
            mutation_body = {"sku": "PART001", "warehouse": "WH1", "quantity": 999}
            targets = [
                ("POST", "/api/lot", {404, 405, 501}),
                ("POST", f"/api/lot?{query_suffix}", {404, 405, 501}),
                ("PUT", "/api/lot", {404, 405, 501}),
                ("PUT", f"/api/lot?{query_suffix}", {404, 405, 501}),
                ("PATCH", "/api/lot", {404, 405, 501}),
                ("PATCH", f"/api/lot?{query_suffix}", {404, 405, 501}),
                ("DELETE", "/api/lot", {404, 405, 501}),
                ("DELETE", f"/api/lot?{query_suffix}", {404, 405, 501}),
            ]
            for method, path, allowed_statuses in targets:
                with self.subTest(method=method, path=path):
                    status, headers, body = self._request(
                        port, method, path, body=mutation_body
                    )
                    self.assertIn(status, allowed_statuses)
                    self._assert_no_credentials_exposed(headers, body)
            self.assertEqual(self._read_transport_calls(log_path), [])
            status, headers, body = self._request(port, "GET", f"/api/lot?{query_suffix}")
            self.assertEqual(status, 200)
            self._assert_no_credentials_exposed(headers, body)
            self.assertEqual(json.loads(body)["lot_id"], "LOT-READONLY-01")
            self.assertEqual(self._read_transport_calls(log_path), [AUTHORIZED_QUERY])

    def test_unauthorized_get_queries_do_not_invoke_native_transport(self):
        env_patch = {
            "SCO_LOT_USER": SENTINEL_USER,
            "SCO_LOT_PASSWORD": SENTINEL_PASSWORD,
            "SCO_LOT_URL": SENTINEL_URL,
        }
        with patch.dict(os.environ, env_patch, clear=False):
            port, log_path = self._start_server()
            bad_paths = [
                "/api/lot",
                "/api/lot?" + urlencode({**AUTHORIZED_QUERY, "sku": "UNKNOWN999"}),
                "/api/lot?" + urlencode({**AUTHORIZED_QUERY, "mutate": "1"}),
                f"/api/lot?{urlencode(AUTHORIZED_QUERY)}&sku=PART002",
            ]
            for path in bad_paths:
                with self.subTest(path=path):
                    status, headers, body = self._request(port, "GET", path)
                    self.assertEqual(status, 400)
                    self.assertEqual(json.loads(body), {"status": "unknown_lot_query"})
                    self._assert_no_credentials_exposed(headers, body)
            self.assertEqual(self._read_transport_calls(log_path), [])

    def test_failed_native_transport_returns_503_without_leaking_credentials(self):
        env_patch = {
            "SCO_LOT_USER": SENTINEL_USER,
            "SCO_LOT_PASSWORD": SENTINEL_PASSWORD,
            "SCO_LOT_URL": SENTINEL_URL,
        }
        with patch.dict(os.environ, env_patch, clear=False):
            port, _ = self._start_server(fail_transport=True)
            query_path = "/api/lot?" + urlencode(AUTHORIZED_QUERY)
            status, headers, body = self._request(port, "GET", query_path)
            self.assertEqual(status, 503)
            self.assertEqual(json.loads(body), {"status": "sco_unavailable"})
            self._assert_no_credentials_exposed(headers, body)


if __name__ == "__main__":
    unittest.main()
