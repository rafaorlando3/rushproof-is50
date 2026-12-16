"""Protect the boundary between historical weather and native issue evidence."""
from contextlib import contextmanager
from hashlib import sha256
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts.native_humidity_advisory import (
    PREFIX,
    STATION,
    WAREHOUSE,
    reconcile_kpi,
    regional_issue,
    reviewer_card,
)


def _write_fixture(directory, feed, as_of_utc, *, declared_sha256=None):
    raw = json.dumps(feed).encode("utf-8")
    (directory / "kmdt-historical-local-replay.json").write_bytes(raw)
    origin = {
        "station_url": STATION,
        "reduced_sha256": sha256(raw).hexdigest() if declared_sha256 is None else declared_sha256,
        "adapter_as_of_utc": as_of_utc,
    }
    (directory / "provenance.json").write_text(json.dumps(origin), encoding="utf-8")


class NativeHumidityAdvisoryTests(unittest.TestCase):
    def test_verified_card_preserves_weather_identity_and_native_receipt(self):
        native = {
            "issue": {"uid": "IS50-HUMIDITY-synthetic"}, "issue_verified": True,
            "kpi": {"name": "RushProofOpenWeatherAdvisories", "cube": "IS50HumidityIssues",
                    "total": 1, "by_warehouse": {WAREHOUSE: 1}, "verified": True},
        }
        with patch("scripts.native_humidity_advisory.install_and_reconcile", return_value=native) as called:
            card = reviewer_card(["docker"], "reviewer", "isolated", Path("locations.csv"))
        weather = called.call_args.args[3]
        self.assertEqual(weather["source"], STATION)
        self.assertEqual(weather["observation_count"], 20)
        self.assertEqual(card["state"], "verified")
        self.assertEqual(card["receipt"], {"server_verified": True, "proof_id": "IS50-HUMIDITY-synthetic"})
        self.assertEqual(card["kpi"]["warehouse_open_advisories"], 1)
        self.assertEqual(card["weather_rule"], {
            "threshold_percent": 80.0,
            "minimum_duration_minutes": 60,
            "qualified_window_utc": weather["qualified_window_utc"],
        })
        self.assertEqual(card["stock_action"], "none")

    def test_invalid_weather_and_boolean_native_count_fail_closed(self):
        weather = {"advisory": True, "scope": "regional_outdoor", "operational_effect": "none",
                   "source": STATION, "location_uid": WAREHOUSE,
                   "as_of_utc": "2026-11-29T08:56:00+00:00",
                   "qualified_window_utc": ["2026-11-29T07:56:00+00:00", "2026-11-29T08:56:00+00:00"]}
        self.assertEqual(regional_issue(weather)["uid"], regional_issue(weather)["uid"])
        for invalid in ({"advisory": 1}, {"scope": "indoor"}, {"as_of_utc": "2026-11-29T08:55:00+00:00"}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                regional_issue({**weather, **invalid})
        with self.assertRaises(ValueError):
            reconcile_kpi("K", {"kpiName": "K", "values": [{"label": "kpi", "value": True}]},
                          {"kpiName": "K", "expandDimension": "warehouse",
                           "values": [{"label": WAREHOUSE, "value": 1}]}, {WAREHOUSE: 1})

    def test_reviewer_card_to_install_and_reconcile_positive_proof_and_idempotency(self):
        persisted_issues = {}
        sql_log = []
        post_log = []
        kpi_def = json.loads((Path(__file__).resolve().parents[1] / "sco" / "iris" / "humidity-kpi.json").read_text("utf-8"))
        kpi_name = kpi_def["name"]
        registered_kpi = {}

        class FakeSQLClient:
            def __init__(self, _cfg):
                pass

            def query(self, sql, params=None):
                sql_log.append(sql)
                if "FROM SC_Data.Location" in sql:
                    return [{"uid": WAREHOUSE}]
                if "FROM SC_Data.Issue WHERE uid = ?" in sql:
                    row = persisted_issues.get(params[0])
                    return [dict(row)] if row else []
                if "FROM SC_Data.Issue" in sql:
                    return [dict(row) for row in persisted_issues.values()]
                raise AssertionError(f"Unexpected SQL: {sql}")

        def fake_post(_docker, _container, _creds, path, data):
            post_log.append((path, data))
            if path == "/issues":
                persisted_issues[data["uid"]] = dict(data)
                return 201, dict(data)
            raise AssertionError(f"Unexpected POST path: {path}")

        def fake_request_kpi(_docker, _container, _creds, path, data=None, query=None):
            if path == "/definitions/" + kpi_name:
                return (200, registered_kpi[kpi_name]) if kpi_name in registered_kpi else (404, None)
            if path == "/definitions":
                registered_kpi[data["name"]] = dict(data)
                return 201, dict(data)
            if path == "/values/" + kpi_name:
                count = sum(1 for r in persisted_issues.values()
                            if r["uid"].startswith(PREFIX) and r["status"] == "open"
                            and r["impactedObjectType"] == "Location" and r["impactedObjectId"] == WAREHOUSE)
                if query == {"expandDimension": "warehouse"}:
                    return 200, {"kpiName": kpi_name, "expandDimension": "warehouse",
                                 "values": [{"label": WAREHOUSE, "value": count}]}
                return 200, {"kpiName": kpi_name, "values": [{"label": "kpi", "value": count}]}
            raise AssertionError(f"Unexpected KPI request: {path}")

        @contextmanager
        def fake_creds(_docker, _container):
            yield ("transient-user", "transient-secret")

        with tempfile.TemporaryDirectory() as tmp:
            loc_csv = Path(tmp) / "locations.csv"
            loc_csv.write_text("ID,Type\nLOC-WARE-001,Warehouse\n", encoding="utf-8")
            with (
                patch("scripts.native_humidity_advisory.require_isolation"),
                patch("scripts.native_humidity_advisory.TerminalSQLClient", FakeSQLClient),
                patch("scripts.native_humidity_advisory.temporary_issue_writer", fake_creds),
                patch("scripts.native_humidity_advisory.temporary_analytics_user", fake_creds),
                patch("scripts.native_humidity_advisory.post_data", side_effect=fake_post),
                patch("scripts.native_humidity_advisory.copy_source"),
                patch("scripts.native_humidity_advisory.iris_session"),
                patch("scripts.native_humidity_advisory.request_kpi", side_effect=fake_request_kpi),
            ):
                first = reviewer_card(None, "compose", "rushproof-is50", loc_csv)
                second = reviewer_card(None, "compose", "rushproof-is50", loc_csv)

        self.assertEqual(first["state"], "verified")
        self.assertEqual(first["receipt"]["server_verified"], True)
        self.assertTrue(first["receipt"]["proof_id"].startswith(PREFIX))
        self.assertEqual(first["kpi"]["server_verified"], True)
        self.assertEqual(first["kpi"]["name"], kpi_name)
        self.assertEqual(first["kpi"]["cube"], "IS50HumidityIssues")
        self.assertEqual(first["kpi"]["warehouse_open_advisories"], 1)
        self.assertEqual(first["kpi"]["total_open_advisories"], 1)
        self.assertEqual(first["stock_action"], "none")
        self.assertEqual(second, first)
        self.assertEqual(len(post_log), 1, "Idempotent replay must not re-POST /issues")
        for forbidden in ("Inventory", "SalesOrder", "SupplyShipment", "Product"):
            self.assertTrue(all(forbidden not in query for query in sql_log))

    def test_tampered_fixture_fails_closed_before_install_and_reconcile(self):
        with tempfile.TemporaryDirectory() as tmp:
            iris_dir = Path(tmp) / "iris"
            fixture_dir = iris_dir.parent / "weather"
            fixture_dir.mkdir()
            _write_fixture(fixture_dir, {"type": "FeatureCollection", "features": []},
                           "2026-11-29T08:56:00+00:00", declared_sha256="0" * 64)
            with (
                patch("scripts.native_humidity_advisory.IRIS", iris_dir),
                patch("scripts.native_humidity_advisory.install_and_reconcile") as install,
            ):
                with self.assertRaisesRegex(ValueError, "differs from its provenance"):
                    reviewer_card(None, "compose", "rushproof-is50", Path("locations.csv"))
            install.assert_not_called()

    def test_normal_and_insufficient_fixtures_never_write_to_sco(self):
        as_of = "2026-11-29T08:56:00+00:00"
        normal_feed = {
            "type": "FeatureCollection",
            "features": [{
                "properties": {
                    "timestamp": as_of,
                    "station": STATION,
                    "relativeHumidity": {"unitCode": "wmoUnit:percent", "value": 55.0, "qualityControl": "V"},
                }
            }],
        }
        stale_feed = {
            "type": "FeatureCollection",
            "features": [{
                "properties": {
                    "timestamp": "2026-11-29T07:00:00+00:00",
                    "station": STATION,
                    "relativeHumidity": {"unitCode": "wmoUnit:percent", "value": 92.0, "qualityControl": "V"},
                }
            }],
        }
        high = json.loads(json.dumps(normal_feed))
        high["features"][0]["properties"]["relativeHumidity"]["value"] = 80.0
        for label, feed, expected_state in (
            ("high_without_hour", high, "unavailable"),
            ("normal", normal_feed, "no_advisory"),
            ("insufficient_stale", stale_feed, "unavailable"),
        ):
            with self.subTest(case=label), tempfile.TemporaryDirectory() as tmp:
                iris_dir = Path(tmp) / "iris"
                fixture_dir = iris_dir.parent / "weather"
                fixture_dir.mkdir()
                _write_fixture(fixture_dir, feed, as_of)
                with (
                    patch("scripts.native_humidity_advisory.IRIS", iris_dir),
                    patch("scripts.native_humidity_advisory.install_and_reconcile") as install,
                ):
                    card = reviewer_card(None, "compose", "rushproof-is50", Path("locations.csv"))
                install.assert_not_called()
                self.assertEqual(card["state"], expected_state)
                self.assertNotIn("receipt", card)
                self.assertNotIn("kpi", card)
                self.assertNotIn("weather_rule", card)
