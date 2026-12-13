"""Ensure a 200 response cannot stand in for the candidate or its stock."""
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from threading import Thread
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qsl, urlsplit
from urllib.request import urlopen
import unittest

from rushproof.operator_joint_receipt import SCHEMA_VERSION
from rushproof.reviewer_build import BUILD_ROUTE, asset_identities, reviewer_manifest, snapshot_identity
from scripts.check_judge_demo import check_reviewer_build
from scripts.serve_triage import ASSETS, handler_for


ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = {"as_of": "2026-12-11", "orders": [{"id": "A"}], "lots": []}


class ReviewerIdentityHTTPTests(unittest.TestCase):
    def serve(self, handler):
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        worker = Thread(
            target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True,
        )
        worker.start()
        self.addCleanup(server.server_close)
        self.addCleanup(worker.join)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def check_build(self, *, old_asset=False, old_schema=False, wrong_stock=False, wrong_export=False, example=None, lot_rule=None):
        manifest = reviewer_manifest(ROOT, ASSETS)
        from scripts.serve_triage import ARRIVAL_SNAPSHOT
        digest = snapshot_identity(SNAPSHOT) if example is None else ARRIVAL_SNAPSHOT
        build = {
            "schema_version": manifest["schema_version"], "scope": "startup_source",
            "source_sha256": manifest["sha256"], "snapshot_sha256": digest,
            "receipt_schema_version": 1 if old_schema else SCHEMA_VERSION,
            "assets": asset_identities(manifest, ASSETS),
        }

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == BUILD_ROUTE:
                    content = json.dumps(build).encode()
                elif self.path == "/api/lot-rule-example":
                    if isinstance(lot_rule, int):
                        self.send_error(lot_rule)
                        return
                    content = lot_rule if lot_rule is not None else (ROOT / "operator" / "lot-rule.json").read_bytes()
                elif self.path == "/api/arrival-example":
                    if isinstance(example, int):
                        self.send_error(example)
                        return
                    content = example
                elif self.path == "/api/order-queue":
                    queue = {"snapshot": {"sha256": "1" * 64 if wrong_stock else digest}, "orders": []}
                    content = json.dumps(queue).encode()
                elif self.path == "/triage.js" and old_asset:
                    content = b"document.title = 'Previous release';"
                else:
                    content = (ROOT / "operator" / ASSETS[self.path][0]).read_bytes()
                self.send_response(200)
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)

            def log_message(self, *_):
                return

        origin = self.serve(Handler)
        checks = {}

        def fetch(path):
            with urlopen(f"{origin}/{path}", timeout=5) as response:
                self.assertEqual(response.status, 200)
                return response.read()

        def record(name, ok, **details):
            checks[name] = (ok, details)

        export = {**SNAPSHOT, "lots": [{"id": "second"}]} if wrong_export else SNAPSHOT
        self.assertEqual(check_reviewer_build(fetch, record, source_root=ROOT, expected_snapshot=export if example is None else None), digest)
        return checks

    def test_independent_source_and_export_match(self):
        self.assertTrue(all(ok for ok, _ in self.check_build().values()))

    def test_stale_successful_asset_is_detected_despite_identical_advertised_build(self):
        checks = self.check_build(old_asset=True)
        self.assertEqual({name for name, (ok, _) in checks.items() if not ok}, {"served asset bytes match local source"})
        self.assertEqual(checks["served asset bytes match local source"][1]["mismatches"], ["/triage.js"])

    def test_stale_protocol_is_detected_despite_identical_snapshot(self):
        checks = self.check_build(old_schema=True)
        self.assertEqual({name for name, (ok, _) in checks.items() if not ok}, {"advertised joint receipt protocol"})

    def test_wrong_queue_is_detected_despite_identical_assets(self):
        checks = self.check_build(wrong_stock=True)
        self.assertEqual({name for name, (ok, _) in checks.items() if not ok}, {"startup stock matches order queue"})

    def test_consistent_server_with_wrong_separate_export_is_detected(self):
        checks = self.check_build(wrong_export=True)
        self.assertEqual({name for name, (ok, _) in checks.items() if not ok}, {"startup stock matches supplied export"})

    def test_arrival_bytes_checked_after_startup_for_matching_snapshot_only(self):
        name = "served arrival example matches pinned source"
        raw = (ROOT / "operator" / "arrival-example.json").read_bytes()
        self.assertNotIn(name, self.check_build())
        self.assertTrue(self.check_build(example=raw)[name][0])
        for response in (raw + b" ", 404, 409):
            with self.subTest(response=str(response)[:12]):
                checks = self.check_build(example=response)
                self.assertEqual({k for k, (ok, _) in checks.items() if not ok}, {name})
        with self.assertRaises(HTTPError):
            self.check_build(example=500)

    def test_lot_rule_is_distinct_from_arrival_on_the_matching_snapshot(self):
        name = "served lot rule example matches pinned source"
        arrival = (ROOT / "operator" / "arrival-example.json").read_bytes()
        self.assertNotIn(name, self.check_build())
        self.assertTrue(self.check_build(example=arrival)[name][0])
        for response in (arrival, 404, 409):
            with self.subTest(response=str(response)[:12]):
                checks = self.check_build(example=arrival, lot_rule=response)
                self.assertEqual({k for k, (ok, _) in checks.items() if not ok}, {name})

    def test_legacy_entrypoint_does_not_advertise_native_identity(self):
        origin = self.serve(handler_for({"scenarios": []}, ROOT / "operator", source_root=ROOT))
        with urlopen(origin, timeout=5) as response:
            self.assertEqual(response.status, 200)
        with self.assertRaises(HTTPError) as error:
            urlopen(origin + BUILD_ROUTE, timeout=5)
        with error.exception as response:
            self.assertEqual(response.code, 404)
            self.assertEqual(json.load(response), {"status": "reviewer_build_unavailable"})

    def _declared_scenario_report(self, scenarios):
        html = (
            b"<!DOCTYPE html><html><head><title>decision evidence lot</title>"
            b"<link rel=\"stylesheet\" href=\"judge.css\"></head><body>"
            b"<h1>decision</h1><h2>evidence</h2><h2>lot</h2>"
            b"<script src=\"judge.js\"></script></body></html>"
        )
        actions = {
            "expiry": "escalate_fresh_supply",
            "allocated": "review_allocation",
        }

        class Response:
            def __init__(self, body):
                self.status = 200
                self.headers = self
                self._body = body

            def get_all(self, name, default=None):
                return [] if default is None else default

            def read(self, _limit=-1):
                return self._body

            def close(self):
                return None

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        class Opener:
            def open(self, request, timeout=18):
                parts = urlsplit(request.full_url)
                path = parts.path.lstrip("/")
                if path == "":
                    return Response(html)
                if path.endswith(".css") or path.endswith(".js"):
                    return Response(b"/* synthetic */")
                if path == "api/scenarios":
                    return Response(json.dumps({"scenarios": scenarios}).encode())
                if path == "api/triage/priority":
                    scenario_id = json.loads(request.data.decode())["id"]
                    body = {"mode": "deterministic", "action_id": actions[scenario_id]}
                    return Response(json.dumps(body).encode())
                if path == "api/lot":
                    query = dict(parse_qsl(parts.query))
                    effective = date.fromisoformat(query.get("ship_by", query["as_of"]))
                    lot = dict(query)
                    lot["cutoff_exclusive"] = (effective + timedelta(days=21)).isoformat()
                    if query.get("sku") == "SYN-ALC":
                        lot.update(status="eligible", lot_id="LOT-SYN", quantity=3, expires_on="2026-12-31")
                    else:
                        lot.update(status="no_eligible_lot", lot_id=None, quantity=None, expires_on=None)
                    return Response(json.dumps(lot).encode())
                raise AssertionError(path)

        with patch("scripts.check_judge_demo.build_opener", return_value=Opener()):
            from scripts.check_judge_demo import run
            return run("http://127.0.0.1/")

    def test_declared_scenario_partial_catalog_reports_missing_and_present_evidence(self):
        stocks = {
            "expiry": {"id": "expiry", "lot_query": {"sku": "SYN-EXP", "as_of": "2026-01-01"}},
            "allocated": {"id": "allocated", "lot_query": {"sku": "SYN-ALC", "as_of": "2026-01-30", "ship_by": "2026-02-01"}},
        }
        for missing in ("expiry", "allocated"):
            with self.subTest(missing=missing):
                present = "allocated" if missing == "expiry" else "expiry"
                report = self._declared_scenario_report([stocks[present]])
                names = {item["check"]: item for item in report["checks"]}
                self.assertTrue(names[f"{present} lot evidence"]["ok"])
                self.assertTrue(names[f"{present} safe action"]["ok"])
                self.assertEqual(names["both stock scenarios"]["missing"], [missing])
                self.assertFalse(names["both stock scenarios"]["ok"])
                self.assertFalse(report["ok"])
                self.assertNotIn("reviewer path", names)

    def test_declared_scenario_complete_catalog_out_of_order_with_extra(self):
        scenarios = [
            {"id": "allocated", "lot_query": {"sku": "SYN-ALC", "as_of": "2026-01-30", "ship_by": "2026-02-01"}},
            {"id": "extra-synthetic", "lot_query": {"sku": "SYN-EXTRA", "as_of": "2026-03-01"}},
            {"id": "expiry", "lot_query": {"sku": "SYN-EXP", "as_of": "2026-01-01"}},
        ]
        report = self._declared_scenario_report(scenarios)
        names = {item["check"]: item for item in report["checks"]}
        self.assertTrue(report["ok"])
        self.assertTrue(names["both stock scenarios"]["ok"])
        self.assertNotIn("missing", names["both stock scenarios"])
        self.assertNotIn("reviewer path", names)
        self.assertTrue(names["expiry lot evidence"]["ok"])
        self.assertTrue(names["allocated lot evidence"]["ok"])

    def _additional_catalog(self, decks):
        from scripts.check_judge_demo import check_additional_coverage

        lead = {
            "shipment_id": "S", "purchase_order_id": "P", "supplier_id": "U",
            "supplier_name": "N", "eta": "2026-12-12", "quantity": 117, "shelf_life_verified": False,
        }
        plan = {"sku": "PART001"}
        blocked = {
            "status": "blocked", "before": plan, "after": dict(plan),
            "result_plan_sha256": "plan", "reference_plan_sha256": "plan",
        }
        orders = [{"order_id": order_id} for order_id in decks]
        bodies = {"api/order-queue": {"snapshot": {"sha256": "snap"}, "orders": orders}}
        for order_id, scenario_ids in decks.items():
            scenarios = []
            for name in scenario_ids:
                if name == "coverage_repair":
                    complete, savings = (141, 58) if order_id.startswith("75fdec50") else (139, 23)
                    simulation = {
                        "status": "recoverable", "allocation_strategy": "guarded_eligible_capacity",
                        "before": {"target_complete": False},
                        "after": {"target_complete": True, "complete_orders": complete, "remaining_at_risk": 10},
                        "same_input_fefo": {
                            "complete_orders": 132, "target_complete": False, "remaining_at_risk": 10 + savings,
                        },
                        "protected_order_ids": [f"p{i}" for i in range(96)],
                        "displaced_order_ids": [], "violations": [],
                    }
                else:
                    simulation = blocked
                scenarios.append({"id": name, "simulation": simulation})
            deck = {
                "order_id": order_id, "sku": "PART001", "ship_by": "2026-12-20",
                "expiry_cutoff_exclusive": "2027-01-01", "as_of": "2026-12-11",
                "snapshot_sha256": "snap", "deficit_units": 3, "native_lead": lead,
                "evidence_sha256": "ev", "scenarios": scenarios,
            }
            supplier = {"case": {"order_id": order_id, "release_allowed": False}, "shipments": [{**lead, "status": "Shipped"}]}
            bodies[f"api/inbound-recovery?order_id={order_id}"] = deck
            bodies[f"api/supplier-coverage?order_id={order_id}"] = supplier
        checks = {}

        def fetch(path, _payload=None):
            return json.dumps(bodies[path]).encode()

        def record(name, ok, **details):
            checks[name] = (ok, details)

        with patch("scripts.verify_recovery_receipt.verify_receipt", return_value={"snapshot_replayed": True}):
            check_additional_coverage(fetch, record)
        return checks

    def test_additional_catalog_missing_alternative_keeps_controls_and_other_case(self):
        controls = ("full_quantity", "expiry_boundary", "late_receipt")
        first, second = "75fdec50-case", "87dc1ecf-case"
        checks = self._additional_catalog({first: controls, second: ("coverage_repair", *controls)})
        failed, details = checks["75fdec50 additional coverage catalog"]
        self.assertFalse(failed)
        self.assertEqual(details["missing"], ["coverage_repair"])
        self.assertNotIn("75fdec50 guarded alternative covers the basket above the same-input FEFO total", checks)
        self.assertNotIn("75fdec50 additional coverage receipt", checks)
        for name in controls:
            self.assertTrue(checks[f"75fdec50 {name} keeps its prior plan"][0])
        self.assertTrue(checks["87dc1ecf additional coverage catalog"][0])
        self.assertTrue(checks["87dc1ecf guarded alternative covers the basket above the same-input FEFO total"][0])
        self.assertTrue(checks["87dc1ecf additional coverage receipt"][0])
        for name in controls:
            self.assertTrue(checks[f"87dc1ecf {name} keeps its prior plan"][0])

    def test_additional_catalog_missing_control_keeps_alternative_and_receipt(self):
        first, second = "75fdec50-case", "87dc1ecf-case"
        present = ("full_quantity", "expiry_boundary")
        checks = self._additional_catalog({
            first: ("coverage_repair", *present),
            second: ("coverage_repair", "full_quantity", "expiry_boundary", "late_receipt"),
        })
        failed, details = checks["75fdec50 additional coverage catalog"]
        self.assertFalse(failed)
        self.assertEqual(details["missing"], ["late_receipt"])
        self.assertTrue(checks["75fdec50 guarded alternative covers the basket above the same-input FEFO total"][0])
        self.assertTrue(checks["75fdec50 additional coverage receipt"][0])
        for name in present:
            self.assertTrue(checks[f"75fdec50 {name} keeps its prior plan"][0])
        self.assertNotIn("75fdec50 late_receipt keeps its prior plan", checks)
        self.assertTrue(checks["87dc1ecf additional coverage catalog"][0])
        self.assertTrue(checks["87dc1ecf additional coverage receipt"][0])
