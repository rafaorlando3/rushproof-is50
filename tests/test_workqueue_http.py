"""Loopback HTTP contract for the read-only order queue (Grok and Codex)."""

import json
from http.server import ThreadingHTTPServer
from pathlib import Path
import re
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from scripts.serve_triage import handler_for


class WorkqueueHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workqueue = {
            "queue": {
                "snapshot": {"as_of": "2026-12-11", "sha256": "a" * 64},
                "orders": [
                    {"order_id": "order-b", "ship_by": "2026-12-18",
                     "cause": "allocation_competition", "shortfall_sku_count": 2, "supplier_available": False},
                    {"order_id": "order-a", "ship_by": "2026-12-20",
                     "cause": "structural_shortage", "shortfall_sku_count": 1, "supplier_available": True},
                ],
            },
            "cases": {
                order_id: {"id": order_id, "title": order_id, "plain_reason": "Blocked",
                           "certificate": {"order_id": order_id}, "sha256": "b" * 64,
                           "lot_query": {"sku": sku, "warehouse": "W", "as_of": "2026-12-18"}}
                for order_id, sku in (("order-a", "PART001"), ("order-b", "PART002"))
            },
            "suppliers": {
                "order-a": {"case": {"order_id": "order-a", "release_allowed": False}, "shipments": []},
            },
            "supplier_performance": {"overall": {"eligible": 0, "on_time": 0, "late": 0}},
        }
        assets = Path(__file__).resolve().parents[1] / "operator"
        handler = handler_for({"scenarios": []}, assets, workqueue=cls.workqueue)
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        loop = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        loop.start()
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(loop.join, 2)
        cls.addClassCleanup(server.shutdown)
        cls.origin = f"http://127.0.0.1:{server.server_port}"

    def fetch(self, path, *, expected=200, body=None):
        request = Request(self.origin + path, data=body, headers={"Content-Type": "application/json"})
        try:
            reply = urlopen(request, timeout=5)
        except HTTPError as error:
            reply = error
        with reply:
            self.assertEqual(reply.status, expected, path)
            return reply.read()

    def test_order_queue_preserves_server_order(self):
        self.assertEqual(json.loads(self.fetch("/api/order-queue")), self.workqueue["queue"])
        self.assertEqual(json.loads(self.fetch("/api/scenarios")), {"scenarios": []})

    def test_no_reviewer_example_without_verified_comparison(self):
        reply = self.fetch("/api/reviewer-example", expected=404)
        self.assertEqual(json.loads(reply), {"status": "reviewer_example_not_available"})

    def test_order_case_preserves_selected_identity(self):
        case = json.loads(self.fetch("/api/order-case?order_id=order-b"))
        self.assertEqual(case, self.workqueue["cases"]["order-b"])
        self.fetch("/api/order-case?order_id=missing", expected=404)

    def test_order_case_rejects_missing_duplicate_and_extra_parameters(self):
        for suffix in ("", "?order_id=", "?order_id=order-a&order_id=order-b",
                       "?order_id=order-a&order_id=", "?order_id=order-a&other="):
            with self.subTest(suffix=suffix):
                self.fetch("/api/order-case" + suffix, expected=400)

    def test_supplier_view_only_for_one_shortfall(self):
        supplier = json.loads(self.fetch("/api/supplier-coverage?order_id=order-a"))
        self.assertEqual(supplier["case"], {"order_id": "order-a", "release_allowed": False})
        self.assertEqual(supplier["performance"], self.workqueue["supplier_performance"])
        self.fetch("/api/supplier-coverage?order_id=order-b", expected=404)

    def test_context_links_serve_pages_and_reject_write_attempts(self):
        self.assertIn(b"Blocked Basket Order Queue", self.fetch("/queue.html"))
        self.assertIn(b"Can this basket ship?", self.fetch("/?case=order-a"))
        markup = self.fetch("/suppliers.html?order_id=order-a")
        back_link, = re.findall(rb'<a\b[^>]*\sid="supplier-back-link"[^>]*>', markup)
        self.assertRegex(back_link, rb'\shidden(?:\s|=|>)')
        self.assertNotRegex(back_link, rb'\shref\s*=')
        self.assertIn(b'href="/queue.html"', markup)
        for path in ("/api/order-queue", "/api/order-case?order_id=order-a", "/api/supplier-coverage?order_id=order-a"):
            with self.subTest(path=path):
                self.fetch(path, expected=404, body=b"{}")
