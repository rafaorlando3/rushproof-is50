"""HTTP contract for the historical regional advisory and its optional SCO dashboard."""

import copy
from hashlib import sha256
import tempfile
from unittest.mock import patch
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
    "orders": [{"id": "held-one", "ship_by": "2026-12-14", "demand": {"PART001": 1}}],
}
SNAPSHOT_SHA = snapshot_identity(SNAPSHOT)
FORECAST = {
    "as_of": SNAPSHOT["as_of"],
    "snapshot_sha256": SNAPSHOT_SHA,
    "waterfall": {**recompute(SNAPSHOT)["waterfall"], "recoverable_inbound": 1, "net_on_time": 1},
    "expiry_cliff": [],
    "actions": [{"kind": "confirm_lot", "target": "Receipt", "case": "/?case=held-one"}],
}

VALID_ADVISORY = {
    "state": "verified",
    "scope": "regional_outdoor",
    "station_id": "KMDT",
    "warehouse_uid": "LOC-WARE-001",
    "observed_at_utc": "2026-11-29T08:56:00+00:00",
    "weather_source": "https://api.weather.gov/stations/KMDT",
    "weather_sha256": "618fea50e5f78b2d7bd3e85d2638ada0ac938a6b44f6ed0247c964c46121bbc4",
    "receipt": {
        "server_verified": True,
        "proof_id": "IS50-HUMIDITY-dff6bb24d097206e5697c7",
    },
    "kpi": {
        "server_verified": True,
        "name": "RushProofOpenWeatherAdvisories",
        "cube": "IS50HumidityIssues",
        "warehouse_open_advisories": 1,
        "total_open_advisories": 1,
    },
    "stock_action": "none",
    "weather_rule": {
        "threshold_percent": 80.0,
        "minimum_duration_minutes": 60,
        "qualified_window_utc": [
            "2026-11-29T07:56:00+00:00",
            "2026-11-29T08:56:00+00:00",
        ],
    },
}

VALID_DASHBOARD = {
    "source": "InterSystems SCO Community Edition · IRIS BI dashboard",
    "namespace": "SC",
    "dashboard": "RushProof/Warehouse.dashboard",
    "dashboard_id": "4",
    "dashboard_class": "%DeepSee.Dashboard.Definition",
    "widgets": [
        {"name": "SupplierTiming", "cube": "IS50SupplierDelivery"},
        {"name": "WeatherAdvisories", "cube": "IS50HumidityIssues"},
    ],
    "metrics": {
        "supplier_on_time": {"on_time": 994, "shipments": 1667, "suppliers": 6, "percent": 59.6},
        "open_weather_advisories": {"warehouse": "LOC-WARE-001", "count": 1},
    },
    "as_of": "2026-12-11",
    "verified": True,
    "snapshot_sha256": SNAPSHOT_SHA,
}

MINIMAL_UNAVAILABLE = {"state": "unavailable", "scope": "regional_outdoor"}


class WeatherEvidenceHTTPTests(unittest.TestCase):
    def serve(self, *, advisory=None, dashboard=None):
        workqueue = {
            "queue": {},
            "cases": {"held-one": {"id": "held-one", "lot_query": {}}},
            "suppliers": {},
            "monday_forecast": copy.deepcopy(FORECAST),
        }
        if advisory is not None:
            workqueue["humidity_advisory"] = advisory
        if dashboard is not None:
            workqueue["native_warehouse_dashboard"] = dashboard
        before = copy.deepcopy(workqueue)
        handler = handler_for(
            {"scenarios": []},
            ASSETS,
            workqueue=workqueue,
            stock_snapshot=SNAPSHOT,
        )
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.shutdown)
        self.assertEqual(workqueue, before, "handler_for must never mutate the input workqueue")
        return f"http://127.0.0.1:{server.server_port}"

    def fetch_json(self, url, expected_status=200):
        try:
            resp = urlopen(Request(url), timeout=5)
        except HTTPError as err:
            resp = err
        with resp:
            self.assertEqual(resp.status, expected_status, f"{url}: expected HTTP {expected_status}, got {resp.status}")
            self.assertEqual(resp.headers["Cache-Control"], "no-store")
            return json.load(resp)

    # --- Positive controls ---

    def test_valid_current_advisory_and_dashboard_are_served_intact(self):
        base = self.serve(advisory=copy.deepcopy(VALID_ADVISORY), dashboard=copy.deepcopy(VALID_DASHBOARD))
        adv = self.fetch_json(base + "/api/humidity-advisory", 200)
        dash = self.fetch_json(base + "/api/warehouse-dashboard-proof", 200)
        monday = self.fetch_json(base + "/api/monday", 200)

        self.assertEqual(adv["state"], "verified")
        self.assertEqual(adv["receipt"]["proof_id"], VALID_ADVISORY["receipt"]["proof_id"])
        self.assertEqual(adv["stock_action"], "none")
        self.assertEqual(dash["dashboard"], "RushProof/Warehouse.dashboard")
        self.assertEqual(monday["mode"], "simulation")

    def test_valid_archived_advisory_without_weather_rule_is_accepted(self):
        archived = copy.deepcopy(VALID_ADVISORY)
        del archived["weather_rule"]
        base = self.serve(advisory=archived, dashboard=copy.deepcopy(VALID_DASHBOARD))
        adv = self.fetch_json(base + "/api/humidity-advisory", 200)
        dash = self.fetch_json(base + "/api/warehouse-dashboard-proof", 200)
        self.assertEqual(adv["state"], "verified")
        self.assertEqual(dash["verified"], True)

    def test_valid_advisory_with_other_warehouse_occurrences_is_accepted(self):
        adv_in = copy.deepcopy(VALID_ADVISORY)
        adv_in["kpi"]["warehouse_open_advisories"] = 1
        adv_in["kpi"]["total_open_advisories"] = 2
        base = self.serve(advisory=adv_in, dashboard=copy.deepcopy(VALID_DASHBOARD))
        adv = self.fetch_json(base + "/api/humidity-advisory", 200)
        self.assertEqual(adv["state"], "verified")
        self.assertEqual(adv["kpi"]["total_open_advisories"], 2)
        self.fetch_json(base + "/api/warehouse-dashboard-proof", 200)

    def test_legacy_isolated_dashboard_without_advisory_remains_available(self):
        legacy_dash = {
            "verified": True,
            "snapshot_sha256": SNAPSHOT_SHA,
            "dashboard": "RushProof/Warehouse.dashboard",
        }
        base = self.serve(advisory=None, dashboard=legacy_dash)
        self.assertEqual(self.fetch_json(base + "/api/humidity-advisory", 200), MINIMAL_UNAVAILABLE)
        self.assertEqual(self.fetch_json(base + "/api/warehouse-dashboard-proof", 200), legacy_dash)

    def test_validated_evidence_is_detached_from_the_original_queue(self):
        card = copy.deepcopy(VALID_ADVISORY)
        dashboard = copy.deepcopy(VALID_DASHBOARD)
        base = self.serve(advisory=card, dashboard=dashboard)
        card["receipt"]["proof_id"] = "changed after validation"
        dashboard["metrics"]["open_weather_advisories"]["count"] = 0
        self.assertEqual(self.fetch_json(base + "/api/humidity-advisory"), VALID_ADVISORY)
        self.assertEqual(self.fetch_json(base + "/api/warehouse-dashboard-proof"), VALID_DASHBOARD)

    def test_no_advisory_does_not_carry_an_open_issue(self):
        bare = {k: VALID_ADVISORY[k] for k in ("scope", "station_id", "warehouse_uid", "observed_at_utc")}
        bare["state"] = "no_advisory"
        # This timestamp in the real KMDT replay has an active advisory.
        base = self.serve(advisory=bare, dashboard=VALID_DASHBOARD)
        self.assertEqual(self.fetch_json(base + "/api/humidity-advisory"), MINIMAL_UNAVAILABLE)
        self.fetch_json(base + "/api/warehouse-dashboard-proof", 404)
        for extra in ({"receipt": VALID_ADVISORY["receipt"]}, {"kpi": VALID_ADVISORY["kpi"]}):
            base = self.serve(advisory={**bare, **extra}, dashboard=VALID_DASHBOARD)
            self.assertEqual(self.fetch_json(base + "/api/humidity-advisory"), MINIMAL_UNAVAILABLE)
            self.fetch_json(base + "/api/warehouse-dashboard-proof", 404)

    def test_negative_requires_fresh_low_reading_and_matching_replay(self):
        card = {k: VALID_ADVISORY[k] for k in ("scope", "station_id", "warehouse_uid", "observed_at_utc")}
        card["state"] = "no_advisory"
        at = card["observed_at_utc"]
        station = VALID_ADVISORY["weather_source"]
        with tempfile.TemporaryDirectory() as tmp, patch("scripts.weather_evidence.IRIS", Path(tmp) / "iris"):
            folder = Path(tmp) / "weather"
            folder.mkdir()
            for case in ("low", "high", "wrong_station", "bad_digest", "stale_time", "extra", "missing_source", "space"):
                with self.subTest(case=case):
                    reading = {"station": station, "timestamp": at, "relativeHumidity": {
                        "value": 80 if case == "high" else 79.99, "unitCode": "wmoUnit:percent", "qualityControl": "V"}}
                    raw = json.dumps({"type": "FeatureCollection", "features": [{"properties": reading}]}).encode()
                    origin = {"station_url": station, "adapter_as_of_utc": at, "reduced_sha256": sha256(raw).hexdigest()}
                    candidate = card.copy()
                    if case == "wrong_station":
                        origin["station_url"] = "elsewhere"
                    if case == "bad_digest":
                        origin["reduced_sha256"] = "0" * 64
                    if case == "missing_source":
                        del origin["station_url"]
                    if case == "stale_time":
                        candidate["observed_at_utc"] = "2026-11-29T08:55:00+00:00"
                    if case == "space":
                        candidate["station_id"] = "KMDT "
                    if case == "extra":
                        candidate["stock_action"] = "unexpected"
                    (folder / "provenance.json").write_text(json.dumps(origin), encoding="utf-8")
                    (folder / "kmdt-historical-local-replay.json").write_bytes(raw)
                    base = self.serve(advisory=candidate)
                    self.assertEqual(self.fetch_json(base + "/api/humidity-advisory"),
                                     card if case == "low" else MINIMAL_UNAVAILABLE)
                    self.fetch_json(base + "/api/warehouse-dashboard-proof", 404)

    # --- Negative controls (fail closed on contradictions) ---

    def test_contradictory_advisory_falls_back_to_minimal_unavailable_and_hides_dashboard(self):
        mutations = [
            ("wrong_proof_id_same_format", lambda a: a["receipt"].__setitem__("proof_id", "IS50-HUMIDITY-0000000000000000000000")),
            ("wrong_weather_sha256", lambda a: a.__setitem__("weather_sha256", "0" * 64)),
            ("receipt_unverified", lambda a: a["receipt"].__setitem__("server_verified", False)),
            ("kpi_unverified", lambda a: a["kpi"].__setitem__("server_verified", False)),
            ("kpi_zero_warehouse", lambda a: a["kpi"].__setitem__("warehouse_open_advisories", 0)),
            ("kpi_bool_warehouse", lambda a: a["kpi"].__setitem__("warehouse_open_advisories", True)),
            ("kpi_warehouse_gt_total", lambda a: a["kpi"].update({"warehouse_open_advisories": 2, "total_open_advisories": 1})),
            ("stock_action_not_none", lambda a: a.__setitem__("stock_action", "release")),
            ("wrong_weather_rule_threshold", lambda a: a["weather_rule"].__setitem__("threshold_percent", 70.0)),
            ("wrong_station_id", lambda a: a.__setitem__("station_id", "KJFK")),
        ]
        for label, mutate in mutations:
            with self.subTest(case=label):
                bad_adv = copy.deepcopy(VALID_ADVISORY)
                mutate(bad_adv)
                base = self.serve(advisory=bad_adv, dashboard=copy.deepcopy(VALID_DASHBOARD))
                adv = self.fetch_json(base + "/api/humidity-advisory", 200)
                self.assertEqual(adv, MINIMAL_UNAVAILABLE, f"{label}: must degrade to minimal unavailable without spurious fields")
                dash_err = self.fetch_json(base + "/api/warehouse-dashboard-proof", 404)
                self.assertEqual(dash_err["status"], "warehouse_dashboard_proof_unavailable")
                # /api/monday remains unaffected
                self.assertEqual(self.fetch_json(base + "/api/monday", 200)["mode"], "simulation")

    def test_dashboard_only_weather_metric_mismatch_hides_dashboard_but_preserves_valid_advisory(self):
        dash_mutations = [
            ("other_warehouse_widget", lambda d: d["metrics"]["open_weather_advisories"].__setitem__("warehouse", "LOC-WARE-002")),
            ("mismatched_count", lambda d: d["metrics"]["open_weather_advisories"].__setitem__("count", 2)),
            ("bool_count", lambda d: d["metrics"]["open_weather_advisories"].__setitem__("count", True)),
        ]
        for label, mutate in dash_mutations:
            with self.subTest(case=label):
                bad_dash = copy.deepcopy(VALID_DASHBOARD)
                mutate(bad_dash)
                base = self.serve(advisory=copy.deepcopy(VALID_ADVISORY), dashboard=bad_dash)
                # Dashboard is hidden (404)
                dash_err = self.fetch_json(base + "/api/warehouse-dashboard-proof", 404)
                self.assertEqual(dash_err["status"], "warehouse_dashboard_proof_unavailable")
                # Valid independent advisory stays verified (200)
                adv = self.fetch_json(base + "/api/humidity-advisory", 200)
                self.assertEqual(adv["state"], "verified")
                self.assertEqual(adv["receipt"]["proof_id"], VALID_ADVISORY["receipt"]["proof_id"])


if __name__ == "__main__":
    unittest.main()
