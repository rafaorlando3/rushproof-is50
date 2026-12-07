"""HTTP controls against the real read-only supplier delivery handler."""

from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from rushproof.supplier_delivery_evidence import build_evidence
from scripts.serve_triage import handler_for


ROUTE = "/api/supplier-delivery-evidence"
REQUEST = "?order_id=order-a&supplier_id=SUP-0001"
ASSETS = Path(__file__).resolve().parents[1] / "operator"


class SupplierDeliveryHTTPTests(unittest.TestCase):
    @classmethod
    def start_server(cls, workqueue):
        handler = handler_for({"scenarios": []}, ASSETS, workqueue=workqueue)
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": .02}, daemon=True)
        thread.start()
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(thread.join, 2)
        cls.addClassCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    @classmethod
    def setUpClass(cls):
        rows = [
            {"shipment_id": shipment, "supplier_id": "SUP-0001", "purchase_order_id": f"PO-{shipment}",
             "committed_on": "2026-12-05", "delivered_on": delivered}
            for shipment, delivered in (("S3", "2026-12-10"), ("S1", "2026-12-10"),
                                         ("S2", "2026-12-09"), ("S4", "2026-12-05"))
        ]
        performance = {"as_of": "2026-12-11",
                       "suppliers": [{"supplier_id": "SUP-0001", "eligible": 4, "on_time": 1, "late": 3}]}
        cls.case = {"case": {"order_id": "order-a", "release_allowed": False}}
        queue = {"queue": {}, "cases": {}, "suppliers": {"order-a": cls.case},
                 "supplier_delivery_evidence": build_evidence(rows, performance, "LOC-WARE-001")}
        cls.base = cls.start_server(queue)
        cls.legacy = cls.start_server({key: value for key, value in queue.items() if key != "supplier_delivery_evidence"})

    def fetch(self, path, status=200, *, base=None, data=None):
        try:
            response = urlopen(Request((base or self.base) + path, data=data), timeout=5)
        except HTTPError as error:
            response = error
        with response:
            self.assertEqual(response.status, status, path)
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            return json.load(response)

    def test_returns_expected_identity_counts_and_stable_sample_order(self):
        data = self.fetch(ROUTE + REQUEST)
        self.assertEqual(data["status"], "ready")
        self.assertEqual(data["supplier_id"], "SUP-0001")
        self.assertEqual(data["warehouse_id"], "LOC-WARE-001")
        self.assertEqual(data["as_of"], "2026-12-11")
        self.assertEqual(data["counts"], {"eligible": 4, "on_time": 1, "late": 3})
        self.assertEqual([row["shipment_id"] for row in data["shipments"]], ["S1", "S3", "S2"])
        self.assertEqual(data["shipments"][0]["purchase_order_ids"], ["PO-S1"])

    def test_rejects_missing_empty_duplicate_and_unrequested_parameters(self):
        for suffix in ("", "?order_id=order-a", "?order_id=order-a&supplier_id=",
                       REQUEST + "&supplier_id=SUP-0002", REQUEST + "&other=1",
                       "?order_id=%20order-a&supplier_id=SUP-0001"):
            with self.subTest(suffix=suffix):
                self.fetch(ROUTE + suffix, 400)

    def test_missing_context_and_missing_catalog_are_distinct(self):
        self.assertEqual(self.fetch(ROUTE + REQUEST, 404, base=self.legacy)["status"],
                         "supplier_delivery_evidence_not_configured")
        for suffix in (REQUEST.replace("order-a", "order-missing"), REQUEST.replace("SUP-0001", "SUP-9999")):
            with self.subTest(suffix=suffix):
                self.assertEqual(self.fetch(ROUTE + suffix, 404)["status"],
                                 "supplier_delivery_evidence_not_found")

    def test_history_and_rejected_post_preserve_the_hold(self):
        coverage_path = "/api/supplier-coverage?order_id=order-a"
        before = self.fetch(coverage_path)
        data = self.fetch(ROUTE + REQUEST)
        self.assertNotIn("release_allowed", data)
        self.assertNotIn("quantity", data["shipments"][0])
        self.fetch(ROUTE + REQUEST, 404, data=b"{}")
        self.assertEqual(self.fetch(coverage_path), before)
        self.assertIs(before["case"]["release_allowed"], False)
