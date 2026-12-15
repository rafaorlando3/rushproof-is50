"""Local HTTP loopback contract tests for native supplier punctuality history verification.

IS50-PONTUALIDADE-2121:
- Self-contained Python unittest suite over real loopback HTTP (127.0.0.1:0); no qa/, git, or network.
- Uses small synthetic counts (never hardcodes 994/1667) and deterministic suggestion mode (no AI calls).
- Positive controls: valid native history across all 3 endpoints, legacy history without
  native_verification, non-mutation of workqueue, and preservation of 400/404 and unrelated routes.
- Negative controls (expected RED on unpatched base): same-aggregate supplier swap and other native
  inconsistencies must return HTTP 409 {"status": "supplier_history_unverified"} on
  GET /api/supplier-coverage?order_id=..., GET /api/supplier-delivery-evidence?order_id=...&supplier_id=...,
  and POST /api/step-suggestion (step="receiving").
"""

import copy
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from rushproof.monday_oracle import recompute
from rushproof.reviewer_build import snapshot_identity
from scripts.serve_triage import handler_for

ASSETS = Path(__file__).resolve().parents[1] / "operator"

SNAPSHOT = {
    "as_of": "2026-12-11",
    "min_shelf_life_days": 21,
    "lots": [],
    "orders": [{"id": "ord-1", "ship_by": "2026-12-18", "demand": {"PART011": 5}}],
}
SNAPSHOT_SHA = snapshot_identity(SNAPSHOT)
FORECAST = {
    "as_of": SNAPSHOT["as_of"],
    "snapshot_sha256": SNAPSHOT_SHA,
    "waterfall": {**recompute(SNAPSHOT)["waterfall"], "recoverable_inbound": 1, "net_on_time": 1},
    "expiry_cliff": [],
    "actions": [{"kind": "confirm_lot", "target": "Receipt", "case": "/?case=ord-1"}],
}

SUPPLIER_CASE = {
    "as_of": "2026-12-11",
    "case": {
        "order_id": "ord-1",
        "ship_by": "2026-12-18",
        "required_units": 5,
        "release_allowed": False,
    },
    "shipments": [
        {
            "shipment_id": "ship-a",
            "supplier_id": "SUP-A",
            "eta": "2026-12-15",
            "quantity": 10,
            "shelf_life_verified": False,
        },
        {
            "shipment_id": "ship-b",
            "supplier_id": "SUP-B",
            "eta": "2026-12-15",
            "quantity": 10,
            "shelf_life_verified": False,
        },
    ],
}

VALID_PERFORMANCE = {
    "as_of": "2026-12-11",
    "overall": {"on_time": 12, "eligible": 20, "late": 8},
    "suppliers": [
        {"supplier_id": "SUP-A", "eligible": 10, "on_time": 8, "late": 2, "on_time_rate": 0.8},
        {"supplier_id": "SUP-B", "eligible": 10, "on_time": 4, "late": 6, "on_time_rate": 0.4},
    ],
    "native_verification": {
        "cube": "IS50SupplierDelivery",
        "warehouse_id": "LOC-WARE-001",
        "as_of": "2026-12-11",
        "supplier_count": 2,
    },
}

VALID_EVIDENCE = {
    "SUP-A": {
        "status": "ready",
        "supplier_id": "SUP-A",
        "as_of": "2026-12-11",
        "warehouse_id": "LOC-WARE-001",
        "counts": {"eligible": 10, "on_time": 8, "late": 2},
        "shipments": [],
    },
    "SUP-B": {
        "status": "ready",
        "supplier_id": "SUP-B",
        "as_of": "2026-12-11",
        "warehouse_id": "LOC-WARE-001",
        "counts": {"eligible": 10, "on_time": 4, "late": 6},
        "shipments": [],
    },
}

UNVERIFIED_409 = {"status": "supplier_history_unverified"}


class SupplierHistoryHTTPTests(unittest.TestCase):
    def serve(self, *, performance=None, evidence=None):
        workqueue = {
            "queue": {},
            "cases": {"ord-1": {"id": "ord-1", "lot_query": {}}},
            "suppliers": {"ord-1": copy.deepcopy(SUPPLIER_CASE)},
            "monday_forecast": copy.deepcopy(FORECAST),
        }
        if performance is not None:
            workqueue["supplier_performance"] = performance
        if evidence is not None:
            workqueue["supplier_delivery_evidence"] = evidence
        before = copy.deepcopy(workqueue)
        handler = handler_for(
            {"scenarios": []},
            ASSETS,
            supplier_coverage={"source": "standalone_catalog", "shipments": []},
            workqueue=workqueue,
            stock_snapshot=SNAPSHOT,
        )
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.shutdown)
        self.assertEqual(workqueue, before, "handler_for must never mutate workqueue")
        return f"http://127.0.0.1:{server.server_port}"

    def request_json(self, url, expected_status=200, payload=None):
        data = None
        headers = {}
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        try:
            resp = urlopen(Request(url, data=data, headers=headers), timeout=5)
        except HTTPError as err:
            resp = err
        with resp:
            self.assertEqual(resp.status, expected_status, f"{url}: expected HTTP {expected_status}, got {resp.status}")
            self.assertEqual(resp.headers["Cache-Control"], "no-store")
            return json.load(resp)

    def _assert_all_three_routes_409(self, base, label):
        cov = self.request_json(base + "/api/supplier-coverage?order_id=ord-1", 409)
        self.assertEqual(cov, UNVERIFIED_409, f"{label}: /api/supplier-coverage?order_id")

        ev = self.request_json(base + "/api/supplier-delivery-evidence?order_id=ord-1&supplier_id=SUP-A", 409)
        self.assertEqual(ev, UNVERIFIED_409, f"{label}: /api/supplier-delivery-evidence")

        sug = self.request_json(
            base + "/api/step-suggestion",
            409,
            payload={"order_id": "ord-1", "step": "receiving", "mode": "deterministic"},
        )
        self.assertEqual(sug, UNVERIFIED_409, f"{label}: POST /api/step-suggestion receiving")

    # --- Positive controls ---

    def test_valid_native_history_serves_consistent_coverage_evidence_and_deterministic_suggestion(self):
        base = self.serve(
            performance=copy.deepcopy(VALID_PERFORMANCE),
            evidence=copy.deepcopy(VALID_EVIDENCE),
        )
        cov = self.request_json(base + "/api/supplier-coverage?order_id=ord-1", 200)
        self.assertEqual(cov["performance"]["overall"], {"on_time": 12, "eligible": 20, "late": 8})

        ev = self.request_json(base + "/api/supplier-delivery-evidence?order_id=ord-1&supplier_id=SUP-A", 200)
        self.assertEqual(ev["counts"], {"eligible": 10, "on_time": 8, "late": 2})

        sug = self.request_json(
            base + "/api/step-suggestion",
            200,
            payload={"order_id": "ord-1", "step": "receiving", "mode": "deterministic"},
        )
        self.assertEqual(sug["step"], "receiving")
        self.assertEqual(sug["order_id"], "ord-1")

    def test_legacy_performance_without_native_verification_remains_served(self):
        legacy_perf = copy.deepcopy(VALID_PERFORMANCE)
        del legacy_perf["native_verification"]
        base = self.serve(performance=legacy_perf, evidence=None)

        cov = self.request_json(base + "/api/supplier-coverage?order_id=ord-1", 200)
        self.assertEqual(cov["performance"]["overall"]["on_time"], 12)
        self.request_json(base + "/api/supplier-delivery-evidence?order_id=ord-1&supplier_id=SUP-A", 404)
        self.request_json(
            base + "/api/step-suggestion",
            200,
            payload={"order_id": "ord-1", "step": "receiving", "mode": "deterministic"},
        )

    def test_invalid_queries_unknown_orders_and_unrelated_routes_stay_unaffected(self):
        # Even with an inconsistent native history, 400 / 404 / standalone GET /api/supplier-coverage / /api/monday hold
        bad_perf = copy.deepcopy(VALID_PERFORMANCE)
        bad_perf["native_verification"]["cube"] = "WrongCube"
        base = self.serve(performance=bad_perf, evidence=copy.deepcopy(VALID_EVIDENCE))

        self.assertEqual(self.request_json(base + "/api/supplier-coverage?bad=1", 400)["status"], "invalid_order_query")
        self.assertEqual(self.request_json(base + "/api/supplier-coverage?order_id=unknown", 404)["status"], "order_view_not_found")
        self.assertEqual(
            self.request_json(base + "/api/supplier-delivery-evidence?order_id=unknown&supplier_id=SUP-A", 404)["status"],
            "supplier_delivery_evidence_not_found",
        )
        standalone = self.request_json(base + "/api/supplier-coverage", 200)
        self.assertEqual(standalone["source"], "standalone_catalog")
        self.assertEqual(self.request_json(base + "/api/monday", 200)["mode"], "simulation")

    def test_supplier_without_history_is_listed_but_not_counted_by_native_kpi(self):
        perf, evidence = copy.deepcopy(VALID_PERFORMANCE), copy.deepcopy(VALID_EVIDENCE)
        perf["suppliers"][0].update(eligible=0, on_time=0, late=0, on_time_rate=None)
        evidence["SUP-A"]["counts"].update(eligible=0, on_time=0, late=0)
        perf["overall"].update(eligible=10, on_time=4, late=6)
        perf["native_verification"]["supplier_count"] = 1
        base = self.serve(performance=perf, evidence=evidence)
        self.request_json(base + "/api/supplier-coverage?order_id=ord-1")
        self.request_json(base + "/api/supplier-delivery-evidence?order_id=ord-1&supplier_id=SUP-A")
        result = self.request_json(base + "/api/step-suggestion", payload={
            "order_id": "ord-1", "step": "receiving", "mode": "deterministic",
        })
        self.assertEqual(result["candidate_ids"][0], "ship-b")

    # --- Negative controls (fail closed with 409 supplier_history_unverified) ---

    def test_same_aggregate_supplier_swap_returns_409_across_all_three_routes(self):
        swapped = copy.deepcopy(VALID_PERFORMANCE)
        # Keep aggregate 12/20 (late 8) identical, but swap SUP-A and SUP-B rates against untouched evidence
        swapped["suppliers"][0].update({"on_time": 3, "late": 7, "on_time_rate": 0.3})
        swapped["suppliers"][1].update({"on_time": 9, "late": 1, "on_time_rate": 0.9})
        base = self.serve(performance=swapped, evidence=copy.deepcopy(VALID_EVIDENCE))
        self._assert_all_three_routes_409(base, "same_aggregate_swap")

    def test_native_verification_inconsistencies_return_409(self):
        cases = [
            ("wrong_cube", lambda p, e: p["native_verification"].__setitem__("cube", "OtherCube")),
            ("date_mismatch", lambda p, e: p["native_verification"].__setitem__("as_of", "2026-12-10")),
            ("warehouse_mismatch", lambda p, e: p["native_verification"].__setitem__("warehouse_id", "LOC-WARE-999")),
            ("supplier_count_mismatch", lambda p, e: p["native_verification"].__setitem__("supplier_count", 3)),
            ("supplier_count_bool", lambda p, e: p["native_verification"].__setitem__("supplier_count", True)),
            ("zero_denominator", lambda p, e: (
                p["suppliers"][0].update({"eligible": 0, "on_time": 0, "late": 0}),
                e["SUP-A"]["counts"].update({"eligible": 0, "on_time": 0, "late": 0}),
                p["overall"].update({"eligible": 10, "on_time": 4, "late": 6}),
            )),
            ("bool_on_time_count", lambda p, e: p["suppliers"][0].__setitem__("on_time", True)),
            ("duplicate_supplier_id", lambda p, e: p["suppliers"].append(copy.deepcopy(p["suppliers"][0]))),
            ("overall_total_mismatch", lambda p, e: p["overall"].__setitem__("on_time", 11)),
            ("missing_evidence_for_supplier", lambda p, e: e.pop("SUP-B")),
        ]
        for label, mutate in cases:
            with self.subTest(case=label):
                perf = copy.deepcopy(VALID_PERFORMANCE)
                ev = copy.deepcopy(VALID_EVIDENCE)
                mutate(perf, ev)
                base = self.serve(performance=perf, evidence=ev)
                self._assert_all_three_routes_409(base, label)

    def test_missing_evidence_map_with_native_verification_returns_409(self):
        base = self.serve(performance=copy.deepcopy(VALID_PERFORMANCE), evidence=None)
        self._assert_all_three_routes_409(base, "missing_evidence_map")


if __name__ == "__main__":
    unittest.main()
