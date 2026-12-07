"""Check CA trust, host identity, and redirects with ephemeral loopback TLS.

The TLS fixture uses OpenSSL to create a temporary certificate and key.
The stub serves only a root page, so a trusted connection still falls short of
a full reviewer pass.
"""
import http.server
import os
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from scripts import check_judge_demo


class _Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        with self.server.lock:
            self.server.requests.append((self.command, self.path))
        if self.path == "/" and self.server.redirect:
            self.send_response(308)
            self.send_header("Location", "/different-build")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if self.path == "/":
            body, status, kind = b"<html><h1>Decision</h1></html>", 200, "text/html"
        else:
            body, status, kind = b"{}", 404, "application/json"
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        for header in self.server.cache_control:
            self.send_header("Cache-Control", header)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class PrivateEdgeTLS(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix="is50-edge-"))
        cls.addClassCleanup(shutil.rmtree, cls.tmp, ignore_errors=True)
        cls.cert, cls.key = cls.tmp / "cert.pem", cls.tmp / "key.pem"
        cls.tls_skip = None
        openssl = shutil.which("openssl")
        if openssl is None:
            cls.tls_skip = "openssl not available"
            return
        config = cls.tmp / "openssl.cnf"
        config.write_text(
            "[req]\nprompt=no\ndistinguished_name=name\nx509_extensions=cert\n"
            "[name]\nCN=is50-test\n[cert]\nsubjectAltName=IP:127.0.0.1\n"
            "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,digitalSignature\n"
            "subjectKeyIdentifier=hash\n", encoding="utf-8",
        )
        proc = subprocess.run(
            [openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
             "-keyout", str(cls.key), "-out", str(cls.cert), "-config", str(config)],
            capture_output=True, text=True, timeout=60)
        if proc.returncode != 0:
            raise RuntimeError("openssl could not create the test certificate: " + proc.stderr.strip()[-300:])

    def start_server(self, *, redirect=False, cache_control=("no-store",)):
        if self.tls_skip:
            self.skipTest(self.tls_skip)
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        server.daemon_threads = True
        server.redirect = redirect
        server.cache_control = cache_control
        server.requests, server.lock = [], threading.Lock()
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(self.cert, self.key)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()

        def stop():
            server.shutdown()
            server.server_close()
            thread.join(5)

        self.addCleanup(stop)
        return server

    @staticmethod
    def failure(report):
        return next((c for c in report["checks"] if c["check"] == "reviewer path"), None)

    def test_valid_url_keeps_contract(self):
        accepted = ["https://example.com/", "https://127.0.0.1:8443/", "http://localhost:8080/",
                    "http://127.0.0.1/", "http://[::1]:9000/"]
        rejected = ["http://example.com/", "http://10.0.0.5/", "https://user:pw@example.com/",
                    "https://example.com/?token=x", "https://example.com/#frag", "ftp://localhost/",
                    "https:///path", "localhost:8080", "https://@example.com/",
                    "https://example.com:0/", "https://example.com:65536/", "https://[::1"]
        for url in accepted:
            self.assertTrue(check_judge_demo.valid_url(url), url)
        for url in rejected:
            self.assertFalse(check_judge_demo.valid_url(url), url)

    def test_ca_is_required_and_first_request_is_root(self):
        server = self.start_server()
        base = f"https://127.0.0.1:{server.server_address[1]}"

        # Explicit deviation: ca_file=None must use only the system trust
        # store, which does not contain this cert. Env overrides are cleared so
        # the host configuration cannot make the test pass.
        clean = {k: v for k, v in os.environ.items() if k not in {"SSL_CERT_FILE", "SSL_CERT_DIR"}}
        clean.update(no_proxy="127.0.0.1,localhost", NO_PROXY="127.0.0.1,localhost")
        with mock.patch.dict(os.environ, clean, clear=True):
            untrusted = check_judge_demo.run(base, ca_file=None)
            self.assertEqual(server.requests, [], "no HTTP request may reach the server without a trusted CA")
            trusted = check_judge_demo.run(base, ca_file=self.cert)
        self.assertFalse(untrusted["ok"])
        self.assertIn("certificate_verify_failed", self.failure(untrusted)["detail"].lower())
        self.assertEqual(untrusted["transport"], {"scheme": "https", "ca_source": "system"})
        self.assertGreaterEqual(len(server.requests), 1, "TLS with the supplied CA should connect")
        # Captured before any old endpoint: the first request is GET / and no
        # /api/ path appears ahead of it.
        self.assertEqual(server.requests[0], ("GET", "/"))
        root = next(c for c in trusted["checks"] if c["check"] == "")
        self.assertTrue(root["ok"])
        self.assertEqual(root["http_status"], 200)
        self.assertEqual(root["cache_control"], "no-store")
        self.assertEqual(trusted["transport"], {"scheme": "https", "ca_source": "file"})
        # The stub is not a demo, so the full report must not claim success.
        self.assertFalse(trusted["ok"])

    def test_redirect_is_not_a_successful_reviewer_endpoint(self):
        server = self.start_server(redirect=True)
        with mock.patch.dict(os.environ, {"no_proxy": "127.0.0.1", "NO_PROXY": "127.0.0.1"}):
            report = check_judge_demo.run(f"https://127.0.0.1:{server.server_port}", ca_file=self.cert)
        self.assertFalse(report["ok"])
        self.assertIn("308", self.failure(report)["detail"])
        self.assertEqual(server.requests, [("GET", "/")])

    def test_require_no_store_distinguishes_edge_policy_from_successful_http(self):
        cases = [
            ((), False, True), ((), True, False), (("public, max-age=60",), True, False),
            (("private, NO-STORE",), True, True), (("public", "no-store"), True, True),
        ]
        for headers, require_no_store, allowed in cases:
            with self.subTest(headers=headers, require_no_store=require_no_store):
                server = self.start_server(cache_control=headers)
                base = f"https://127.0.0.1:{server.server_port}"
                with mock.patch.dict(os.environ, {"no_proxy": "127.0.0.1", "NO_PROXY": "127.0.0.1"}):
                    observed = check_judge_demo.run(
                        base, ca_file=self.cert, require_no_store=require_no_store,
                    )
                root = next(row for row in observed["checks"] if row["check"] == "")
                self.assertEqual(root["http_status"], 200)
                self.assertEqual(root["cache_control"], ", ".join(headers) or None)
                self.assertEqual(root["ok"], allowed)
                if not allowed:
                    self.assertFalse(observed["ok"])

    def test_wrong_hostname_is_rejected_even_with_ca(self):
        server = self.start_server()
        try:
            addresses = {a[4][0] for a in socket.getaddrinfo("localhost", server.server_address[1], socket.AF_INET)}
        except socket.gaierror:
            addresses = set()
        if "127.0.0.1" not in addresses:
            self.skipTest("localhost does not resolve to 127.0.0.1 here")
        # Same origin and a trusted CA, but the cert SAN lists only IP 127.0.0.1.
        with mock.patch.dict(os.environ, {"no_proxy": "127.0.0.1,localhost", "NO_PROXY": "127.0.0.1,localhost"}):
            report = check_judge_demo.run(f"https://localhost:{server.server_address[1]}", ca_file=self.cert)
        self.assertFalse(report["ok"])
        failure = self.failure(report)
        self.assertIsNotNone(failure, "a hostname mismatch must be reported as a reviewer-path failure")
        self.assertIn("mismatch", failure["detail"].lower())
        self.assertEqual(server.requests, [], "no HTTP request may be sent after a failed hostname check")
        self.assertFalse(any(c["ok"] for c in report["checks"]), "must not report a fake HTTPS pass")


if __name__ == "__main__":
    unittest.main()
