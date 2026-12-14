"""Monday only serves a checked forecast for the current stock snapshot."""

import copy
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from threading import Barrier, Event, Thread
from subprocess import CompletedProcess
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from rushproof.group_actions import build as build_groups
from rushproof.monday_oracle import recompute
from rushproof.reviewer_build import snapshot_identity
from scripts import serve_triage
from scripts.serve_triage import handler_for


SNAPSHOT = {
    "as_of": "2026-12-11", "min_shelf_life_days": 21, "lots": [],
    "orders": [{"id": "held-one", "ship_by": "2026-12-14", "demand": {"PART001": 1}}],
}
FORECAST = {
    "as_of": SNAPSHOT["as_of"], "snapshot_sha256": snapshot_identity(SNAPSHOT),
    "waterfall": {**recompute(SNAPSHOT)["waterfall"], "recoverable_inbound": 1, "net_on_time": 1},
    "expiry_cliff": [],
    "actions": [{"kind": "confirm_lot", "target": "Receipt", "case": "/?case=held-one"}],
}
ASSETS = Path(__file__).resolve().parents[1] / "operator"


class MondayHTTPTests(unittest.TestCase):
    def serve(self, forecast=None, *, available_case=True, group_input=None, model_command=None, live_budget=16,
              suppliers=None, native_dashboard=None):
        cases = {"held-one": {"id": "held-one", "lot_query": {}}} if available_case else {}
        workqueue = {"queue": {}, "cases": cases, "suppliers": suppliers or {}}
        if forecast is not None:
            workqueue["monday_forecast"] = forecast
        if group_input is not None:
            workqueue["monday_group_input"] = group_input
        if native_dashboard is not None:
            workqueue["native_warehouse_dashboard"] = native_dashboard
        handler = handler_for({"scenarios": []}, ASSETS, model_command=model_command, live_budget=live_budget,
                              workqueue=workqueue, stock_snapshot=SNAPSHOT)
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": .02}, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}/api/monday"

    def fetch(self, url, code=200, data=None, headers=None):
        try:
            response = urlopen(Request(url, data=data, headers=headers or {}), timeout=5)
        except HTTPError as error:
            response = error
        with response:
            self.assertEqual(response.status, code)
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            return json.load(response)

    def test_forecast_can_only_be_read_and_cannot_release(self):
        url = self.serve({**FORECAST, "release_allowed": True})
        expected = {**FORECAST, "mode": "simulation", "release_allowed": False}
        self.assertEqual(self.fetch(url), expected)
        self.assertEqual(self.fetch(url + "?arrival=now", 400)["status"], "invalid_monday_query")
        self.fetch(url, 404, data=b"{}")
        self.assertEqual(self.fetch(url), expected)

    def test_page_and_its_panel_assets_are_served_by_the_reviewer(self):
        base = self.serve().removesuffix("/api/monday")
        for asset in ("monday.html", "monday.js", "monday.css", "monday-charts.js", "monday-page.css"):
            with self.subTest(asset=asset), urlopen(f"{base}/{asset}", timeout=5) as response:
                self.assertEqual(response.status, 200)
                self.assertGreater(len(response.read()), 0)

    def test_dashboard_proof_requires_a_verified_receipt_for_the_monday_snapshot(self):
        path = "/api/warehouse-dashboard-proof"
        proof = {
            "verified": True,
            "snapshot_sha256": snapshot_identity(SNAPSHOT),
            "dashboard": "RushProof/Warehouse.dashboard",
        }
        base = self.serve(FORECAST, native_dashboard=proof).removesuffix("/api/monday")
        self.assertEqual(self.fetch(base + path), proof)
        self.assertEqual(self.fetch(base + path + "?snapshot=other", 400)["status"], "invalid_warehouse_dashboard_query")
        self.fetch(base + path, 404, data=b"{}")
        for invalid in (None, {**proof, "verified": 1}, {**proof, "snapshot_sha256": "0" * 64}):
            with self.subTest(proof=invalid):
                base = self.serve(FORECAST, native_dashboard=invalid).removesuffix("/api/monday")
                self.assertEqual(self.fetch(base + path, 404)["status"], "warehouse_dashboard_proof_unavailable")

    def test_absent_mismatched_or_incomplete_forecast_stays_unavailable(self):
        self.assertEqual(self.fetch(self.serve(), 404), {"status": "monday_not_configured"})
        without_expiry = {key: value for key, value in FORECAST.items() if key != "expiry_cliff"}
        for invalid in ({**FORECAST, "snapshot_sha256": "0" * 64}, without_expiry):
            with self.subTest(invalid=invalid):
                self.assertEqual(self.fetch(self.serve(invalid), 409), {"status": "monday_forecast_unverified"})
        self.assertEqual(self.fetch(self.serve(FORECAST, available_case=False), 409),
                         {"status": "monday_forecast_unverified"})


    def test_group_routes_simulate_the_current_snapshot(self):
        sha = FORECAST["snapshot_sha256"]
        base = self.serve(FORECAST, group_input={"snapshot_sha256": sha, "inbound": []}) + "/groups"
        groups = self.fetch(base)
        self.assertEqual(groups["snapshot_sha256"], sha)
        self.assertEqual(groups["held"], 1)
        args = {"snapshot_sha256": sha, "life_days": 60, "selected_order_ids": ["held-one"],
                "excluded_order_ids": []}
        headers = {"Content-Type": "application/json"}

        def preview(data, status=200, request_headers=None):
            return self.fetch(base + "/preview", status, json.dumps(data).encode(),
                              request_headers or headers)

        selected = preview(args)
        self.assertEqual((selected["checked"], selected["joint_on_time"]), (1, 0))
        self.assertEqual(selected["mode"], "simulation")
        self.assertIs(selected["release_allowed"], False)
        self.assertEqual(preview({**args, "excluded_order_ids": ["held-one"]})["checked"], 0)
        self.assertEqual(preview(args), selected)
        self.assertEqual(preview({**args, "snapshot_sha256": "0" * 64}, 409)["status"],
                         "monday_group_snapshot_changed")
        for changes in ({"life_days": True}, {"life_days": 67}, {"selected_order_ids": ["unknown"]},
                        {"selected_order_ids": [1]}, {"inbound": []}):
            with self.subTest(changes=changes):
                self.assertEqual(preview({**args, **changes}, 400)["status"],
                                 "invalid_monday_group_selection")
        preview(args, 403, {**headers, "Sec-Fetch-Site": "cross-site"})
        self.fetch(base + "?life=60", 400)
        self.assertEqual(self.fetch(base + "/summary", 503, b"{}", headers),
                         {"status": "monday_group_summary_unavailable"})
        self.assertEqual(self.fetch(base), groups)

    def test_group_input_is_optional_and_must_match_verified_forecast(self):
        self.fetch(self.serve(FORECAST) + "/groups", 404)
        mismatch = {"snapshot_sha256": "0" * 64, "inbound": []}
        self.fetch(self.serve(FORECAST, group_input=mismatch) + "/groups", 409)

    def test_concurrent_opposite_previews_of_one_snapshot_stay_separate(self):
        # Two operators or judges simulate the same photo at the same time with opposite choices: one keeps
        # held-one, the other excludes it. Both requests are held inside the simulation until both arrived (a
        # barrier, no sleep), so they really overlap. Each must get exactly its sequential answer, the inputs
        # must not change and nothing may be released. A broken barrier (one request never arrives, for example
        # because previews were serialized) ends as a failed request within its timeout, never as a hang.
        inbound = [{"shipment_line_id": "sl1", "shipment_id": "s1", "supplier_id": "vendor",
                    "sku": "PART001", "eta": "2026-12-12", "quantity": 1}]
        sha = FORECAST["snapshot_sha256"]
        snapshot_before, inbound_before = copy.deepcopy(SNAPSHOT), copy.deepcopy(inbound)
        base = self.serve(FORECAST, group_input={"snapshot_sha256": sha, "inbound": inbound}) + "/groups"
        keep = {"snapshot_sha256": sha, "life_days": 60, "selected_order_ids": ["held-one"], "excluded_order_ids": []}
        drop = {**keep, "excluded_order_ids": ["held-one"]}
        headers = {"Content-Type": "application/json"}

        def preview(body):
            return self.fetch(base + "/preview", 200, json.dumps(body).encode(), headers)

        real = serve_triage.preview_monday_groups
        expected = {name: {**real(copy.deepcopy(SNAPSHOT), copy.deepcopy(inbound), 60, body["selected_order_ids"],
                                  body["excluded_order_ids"]), "snapshot_sha256": sha}
                    for name, body in (("keep", keep), ("drop", drop))}
        self.assertEqual((expected["keep"]["checked"], expected["drop"]["checked"]), (1, 0))
        self.assertEqual(expected["drop"]["excluded_order_ids"], ["held-one"])
        self.assertNotEqual(expected["keep"], expected["drop"])
        groups_before = self.fetch(base)
        sequential = {"keep": preview(keep), "drop": preview(drop)}
        self.assertEqual(sequential, expected)

        gate = Barrier(2, timeout=5)
        entered, results, errors = [], {}, []

        def overlapping(snapshot, group_inbound, life, selected, excluded):
            entered.append(tuple(excluded))
            gate.wait()
            return real(snapshot, group_inbound, life, selected, excluded)

        def client(name, body):
            try:
                results[name] = preview(body)
            except BaseException as error:  # reported below, a thread cannot fail the test by itself
                errors.append((name, repr(error)))

        with patch("scripts.serve_triage.preview_monday_groups", side_effect=overlapping):
            threads = [Thread(target=client, args=item, daemon=True) for item in (("keep", keep), ("drop", drop))]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(10)
        self.assertFalse(any(thread.is_alive() for thread in threads), "a concurrent preview did not finish")
        self.assertEqual(errors, [])
        self.assertFalse(gate.broken, "the two previews did not overlap")
        self.assertEqual(sorted(entered), [(), ("held-one",)])
        self.assertEqual(results, expected)
        for result in results.values():
            self.assertEqual(result["mode"], "simulation")
            self.assertIs(result["release_allowed"], False)
        self.assertEqual(SNAPSHOT, snapshot_before)
        self.assertEqual(inbound, inbound_before)
        self.assertEqual(self.fetch(base), groups_before)
        self.assertEqual({"keep": preview(keep), "drop": preview(drop)}, expected)
        self.assertIs(self.fetch(base.removesuffix("/groups"))["release_allowed"], False)

    def group_summary_clients(self, *, budget, inbound=()):
        sha = FORECAST["snapshot_sha256"]
        coverage = {"as_of": SNAPSHOT["as_of"],
                    "case": {"order_id": "held-one", "ship_by": "2026-12-14", "required_units": 1,
                             "release_allowed": False},
                    "shipments": [{"shipment_id": "s1", "purchase_order_id": "po1", "supplier_id": "vendor",
                                   "supplier_name": "Vendor", "eta": "2026-12-12", "quantity": 1,
                                   "shelf_life_verified": False}]}
        url = self.serve(FORECAST, group_input={"snapshot_sha256": sha, "inbound": list(inbound)},
                         model_command=["fake-model"], live_budget=budget, suppliers={"held-one": coverage}) + "/groups"
        request = {"snapshot_sha256": sha, "life_days": 60, "selected_order_ids": ["held-one"],
                   "excluded_order_ids": [], "group_keys": [self.fetch(url)["groups"][0]["key"]]}

        def summary(code=200, **changes):
            return self.fetch(url + "/summary", code, json.dumps({**request, **changes}).encode(),
                              {"Content-Type": "application/json"})

        def step():
            request = {"step": "receiving", "order_id": "held-one", "mode": "live"}
            return self.fetch(url.removesuffix("/api/monday/groups") + "/api/step-suggestion",
                              data=json.dumps(request).encode(), headers={"Content-Type": "application/json"})

        return summary, step

    def test_summary_validates_selection_and_model_before_returning_verified_facts(self):
        inbound = [{"shipment_line_id": "sl1", "shipment_id": "s1", "supplier_id": "vendor",
                    "sku": "PART001", "eta": "2026-12-12", "quantity": 1}]
        summary, _ = self.group_summary_clients(budget=3, inbound=inbound)
        responses = [
            {"action_id": "group-0", "evidence_ids": ["preview", "group-0"]},
            {"action_id": "group-0", "evidence_ids": ["preview", "group-0"], "checked": 999},
            {"action_id": "not-a-candidate", "evidence_ids": ["preview"]},
        ]
        payloads = []

        def model(argv, *, input, **kwargs):
            self.assertEqual(argv, ["fake-model"])
            payloads.append(json.loads(input))
            return CompletedProcess(argv, 0, json.dumps(responses.pop(0)).encode())

        with patch("rushproof.triage_ai.subprocess.run", side_effect=model) as command:
            self.assertEqual(summary(409, snapshot_sha256="0" * 64)["status"], "monday_group_snapshot_changed")
            self.assertEqual(summary(400, selected_order_ids=[])["status"], "invalid_monday_group_selection")
            self.assertEqual(summary(400, group_keys=["unknown"])["status"], "invalid_monday_group_selection")
            self.assertEqual(summary(400, excluded_order_ids=["held-one"])["status"], "invalid_monday_group_selection")
            self.assertEqual(summary(), {"checked": 1, "joint_on_time": 1, "focus": "main_part", "sku": "PART001"})
            self.assertEqual(summary(503)["status"], "monday_group_summary_failed")
            self.assertEqual(summary(503)["status"], "monday_group_summary_failed")
            self.assertEqual(summary(429)["status"], "monday_group_summary_budget")
            self.assertEqual(command.call_count, 3)
        for payload in payloads:
            evidence = {item["id"]: json.loads(item["detail"]) for item in payload["evidence"]}
            self.assertEqual(evidence["preview"], {"checked": 1, "joint_on_time": 1})
            self.assertNotIn("held-one", json.dumps(payload))
            self.assertNotIn("on_time_order_ids", json.dumps(payload))

    def test_invalid_summary_facts_log_the_reason_without_calling_the_model(self):
        summary, _ = self.group_summary_clients(budget=1)
        reason = "result.joint_on_time differs from the on-time list"
        with (patch("scripts.serve_triage.group_actions.summary_facts", side_effect=ValueError(reason)),
              patch("rushproof.triage_ai.subprocess.run") as command,
              self.assertLogs("scripts.serve_triage", level="WARNING") as logs):
            self.assertEqual(summary(503), {"status": "monday_group_facts_invalid"})
            command.assert_not_called()
        self.assertEqual(logs.records[0].getMessage(), f"Monday group facts invalid: {reason}")

        answer = b'{"action_id":"timing","evidence_ids":["preview"]}'
        with patch("rushproof.triage_ai.subprocess.run", return_value=CompletedProcess([], 0, answer)):
            self.assertEqual(summary(), {"checked": 1, "joint_on_time": 0, "focus": "timing"})

    def test_summary_fails_closed_on_invalid_internal_group_or_model_result(self):
        groups = build_groups(SNAPSHOT, [])
        groups["groups"][0]["similar"] = None
        with patch("scripts.serve_triage.build_monday_groups", return_value=groups):
            malformed_groups, _ = self.group_summary_clients(budget=1)
        with patch("scripts.serve_triage.prioritize") as model:
            self.assertEqual(malformed_groups(400)["status"], "invalid_monday_group_selection")
            model.assert_not_called()

        summary, _ = self.group_summary_clients(budget=2)
        with patch("scripts.serve_triage.prioritize",
                   side_effect=[{"mode": "live", "action_id": "not-a-candidate"}, ValueError("unavailable")]):
            self.assertEqual(summary(503)["status"], "monday_group_summary_failed")
            self.assertEqual(summary(503)["status"], "monday_group_summary_failed")
            self.assertEqual(summary(429)["status"], "monday_group_summary_budget")

    def test_summary_only_runs_one_model_request_at_a_time(self):
        summary, step = self.group_summary_clients(budget=1)
        started, finish = Event(), Event()
        first = []

        def model(argv, **kwargs):
            started.set()
            if not finish.wait(3):
                raise RuntimeError("test did not release the model")
            return CompletedProcess(argv, 0, b'{"action_id":"timing","evidence_ids":["preview"]}')

        with patch("rushproof.triage_ai.subprocess.run", side_effect=model) as command:
            thread = Thread(target=lambda: first.append(summary()), daemon=True)
            thread.start()
            try:
                self.assertTrue(started.wait(2))
                self.assertEqual(summary(503)["status"], "monday_group_summary_busy")
                self.assertEqual(step()["mode"], "fallback")
            finally:
                finish.set()
                thread.join(5)
            self.assertEqual(first, [{"checked": 1, "joint_on_time": 0, "focus": "timing"}])
            self.assertEqual(step()["mode"], "fallback")
            self.assertEqual(command.call_count, 1)
