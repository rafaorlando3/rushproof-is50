"""Gate the reviewer humidity proof on the card's id, source, and digest shape.

Synthetic bodies only. The expected receipt identity is not a CLI input, so a
well-formed proof id is necessary here and is not compared to a known issue.
"""
from datetime import date, timedelta
import inspect
import json
from unittest.mock import patch
from urllib.parse import parse_qsl, urlsplit
import unittest

from scripts.check_judge_demo import check_humidity_advisory, run


PROOF_ID = "IS50-HUMIDITY-" + ("cd" * 11)
DIGEST = "ab" * 32
LEAK = "LEAK-THIS-PAYLOAD-TOKEN"
ISSUE = "historical external weather has a native location issue"
KPI = "regional humidity Business KPI matches the verified warehouse issue"
INDEX = b'<a href="/humidity.html">Warehouse humidity</a>'
SLOT = b'<div id="humidity-advisory-slot"></div>'


def advisory(**overrides):
    body = {
        "state": "verified",
        "scope": "regional_outdoor",
        "station_id": "KMDT",
        "warehouse_uid": "LOC-WARE-001",
        "observed_at_utc": "2026-11-29T08:56:00+00:00",
        "weather_source": "https://api.weather.gov/stations/KMDT",
        "weather_sha256": DIGEST,
        "stock_action": "none",
        "receipt": {"server_verified": True, "proof_id": PROOF_ID},
        "kpi": {
            "server_verified": True,
            "name": "RushProofOpenWeatherAdvisories",
            "cube": "IS50HumidityIssues",
            "warehouse_open_advisories": 1,
            "total_open_advisories": 1,
        },
        "unprinted_payload": LEAK,
    }
    body.update(overrides)
    return body


class HumidityReviewerGateTests(unittest.TestCase):
    def _gate(self, body=None, *, raw=None, index=INDEX, slot=SLOT):
        seen = []

        def fetch(path, payload=None, expected_status=200):
            seen.append(path)
            if path == "":
                return index
            if path == "humidity.html":
                return slot
            if path in {"weather-advisory.js", "humidity.js"}:
                return b"/* synthetic */"
            if path == "api/humidity-advisory":
                return raw if raw is not None else json.dumps(body).encode()
            raise AssertionError(path)

        records = []

        def record(name, ok, **observed):
            self.assertEqual(observed, {})
            records.append({"check": name, "ok": ok})

        check_humidity_advisory(fetch, record)
        dumped = json.dumps(records)
        self.assertNotIn(LEAK, dumped)
        self.assertNotIn(DIGEST, dumped)
        return {item["check"]: item for item in records}, records, seen

    def test_synthetic_proof_shape_passes_without_expected_receipt_identity(self):
        checks, records, seen = self._gate(advisory())
        self.assertEqual([item["check"] for item in records], [
            "regional humidity tool is discoverable", ISSUE, KPI,
        ])
        self.assertTrue(all(item["ok"] for item in records))
        self.assertEqual(seen, [
            "humidity.html", "", "weather-advisory.js", "humidity.js", "api/humidity-advisory",
        ])
        self.assertNotIn(PROOF_ID, json.dumps(records))
        self.assertIn(ISSUE, checks)
        self.assertTrue(checks[ISSUE]["ok"])

    def test_proof_ids_the_card_refuses_fail_closed(self):
        refused = {
            "prefix only": "IS50-HUMIDITY-",
            "word suffix": "IS50-HUMIDITY-synthetic",
            "uppercase hex": "IS50-HUMIDITY-" + ("CD" * 11),
            "short hex": "IS50-HUMIDITY-" + ("cd" * 10) + "c",
            "long hex": PROOF_ID + "e",
            "non hex": "IS50-HUMIDITY-" + ("g" * 22),
            "trailing newline": PROOF_ID + "\n",
            "embedded space": "IS50-HUMIDITY-" + ("cd" * 5) + " " + ("cd" * 6),
        }
        for name, proof_id in refused.items():
            with self.subTest(name=name):
                body = advisory()
                body["receipt"] = {"server_verified": True, "proof_id": proof_id}
                checks, records, _seen = self._gate(body)
                self.assertFalse(checks[ISSUE]["ok"])
                self.assertFalse(checks[KPI]["ok"])
                self.assertNotIn("humidity receipt is an object", checks)
                self.assertNotIn(proof_id, json.dumps(records))
        for proof_id in (None, 22, ["IS50-HUMIDITY-" + ("ab" * 11)], {"uid": PROOF_ID}):
            with self.subTest(proof_id=type(proof_id).__name__):
                body = advisory()
                body["receipt"] = {"server_verified": True, "proof_id": proof_id}
                checks, records, _seen = self._gate(body)
                self.assertFalse(checks[ISSUE]["ok"])
                self.assertNotIn(LEAK, json.dumps(records))

    def test_origin_digest_stock_and_history_stay_bound(self):
        cases = {
            "released stock": {"stock_action": "release"},
            "missing stock action": {"stock_action": None},
            "analyzer origin label": {"weather_source": "external_nws_local_feed"},
            "missing source": {"weather_source": None},
            "uppercase digest": {"weather_sha256": "AB" * 32},
            "short digest": {"weather_sha256": "ab" * 31},
            "long digest": {"weather_sha256": DIGEST + "a"},
            "nonstring digest": {"weather_sha256": None},
            "other observation": {"observed_at_utc": "2026-11-29T08:55:00+00:00"},
            "other station": {"station_id": "KPHL"},
            "other warehouse": {"warehouse_uid": "LOC-WARE-002"},
            "indoor scope": {"scope": "indoor"},
            "unverified state": {"state": "no_advisory"},
            "string verified flag": {"receipt": {"server_verified": "true", "proof_id": PROOF_ID}},
            "unverified receipt": {"receipt": {"server_verified": False, "proof_id": PROOF_ID}},
        }
        for name, overrides in cases.items():
            with self.subTest(name=name):
                checks, _records, _seen = self._gate(advisory(**overrides))
                self.assertFalse(checks[ISSUE]["ok"])
                self.assertFalse(checks[KPI]["ok"])
                self.assertNotIn("humidity receipt is an object", checks)

    def test_invalid_response_receipt_and_kpi_fail_without_payload(self):
        json_bodies = (
            LEAK.encode(),
            b"",
            b"{",
            b"\xff\xfe",
        )
        for raw in json_bodies:
            with self.subTest(raw=raw[:12]):
                checks, records, _seen = self._gate(raw=raw)
                self.assertFalse(checks["humidity advisory response is JSON"]["ok"])
                self.assertFalse(checks[ISSUE]["ok"])
                self.assertFalse(checks[KPI]["ok"])
                self.assertNotIn(LEAK, json.dumps(records))

        for raw in (b"null", b"1", b"[]", json.dumps(LEAK).encode(), json.dumps([LEAK]).encode()):
            with self.subTest(raw=raw):
                checks, records, _seen = self._gate(raw=raw)
                self.assertFalse(checks["humidity advisory response is an object"]["ok"])
                self.assertFalse(checks[ISSUE]["ok"])
                self.assertFalse(checks[KPI]["ok"])
                self.assertNotIn("humidity advisory response is JSON", checks)
                self.assertNotIn(LEAK, json.dumps(records))

        for receipt in (None, [], LEAK, 1, True):
            with self.subTest(receipt=type(receipt).__name__):
                checks, records, _seen = self._gate(advisory(receipt=receipt))
                self.assertFalse(checks["humidity receipt is an object"]["ok"])
                self.assertFalse(checks[ISSUE]["ok"])
                self.assertFalse(checks[KPI]["ok"])
                self.assertNotIn(LEAK, json.dumps(records))

        for kpi in (None, [], LEAK, 1, True):
            with self.subTest(kpi=type(kpi).__name__):
                checks, records, _seen = self._gate(advisory(kpi=kpi))
                self.assertFalse(checks["humidity KPI is an object"]["ok"])
                self.assertFalse(checks[KPI]["ok"])
                self.assertTrue(checks[ISSUE]["ok"])
                self.assertNotIn("humidity receipt is an object", checks)
                self.assertNotIn(LEAK, json.dumps(records))

    def test_exact_warehouse_count_rejects_booleans_and_other_totals(self):
        rejected = (
            (True, True),
            (1.0, 1.0),
            ("1", "1"),
            (0, 0),
            (1, 0),
            (1, 2),
            (2, 2),
            (1, True),
            (-1, -1),
        )
        for warehouse_count, total_count in rejected:
            with self.subTest(warehouse=warehouse_count, total=total_count):
                body = advisory()
                body["kpi"] = {
                    "server_verified": True,
                    "name": "RushProofOpenWeatherAdvisories",
                    "cube": "IS50HumidityIssues",
                    "warehouse_open_advisories": warehouse_count,
                    "total_open_advisories": total_count,
                }
                checks, _records, _seen = self._gate(body)
                self.assertTrue(checks[ISSUE]["ok"])
                self.assertFalse(checks[KPI]["ok"])
                self.assertNotIn("humidity KPI is an object", checks)
        for overrides in (
            {"server_verified": False},
            {"server_verified": 1},
            {"name": "OtherKpi"},
            {"cube": "OtherCube"},
        ):
            with self.subTest(overrides=overrides):
                body = advisory()
                body["kpi"] = {**body["kpi"], **overrides}
                checks, _records, _seen = self._gate(body)
                self.assertFalse(checks[KPI]["ok"])
                self.assertTrue(checks[ISSUE]["ok"])

    def test_evidence_link_remains_required(self):
        missing_href, _records, _seen = self._gate(advisory(), index=b"<html><h1>decision</h1></html>")
        self.assertFalse(missing_href["regional humidity tool is discoverable"]["ok"])
        self.assertTrue(missing_href[ISSUE]["ok"])
        self.assertTrue(missing_href[KPI]["ok"])
        missing_slot, _records, seen = self._gate(advisory(), slot=b"<div id='other'></div>")
        self.assertFalse(missing_slot["regional humidity tool is discoverable"]["ok"])
        self.assertTrue(missing_slot[ISSUE]["ok"])
        self.assertEqual(seen, [
            "humidity.html", "", "weather-advisory.js", "humidity.js", "api/humidity-advisory",
        ])

    def _run_demo(self, *, humidity_advisory=False, body=None, raw=None):
        html = (
            b"<!DOCTYPE html><html><head><title>decision evidence lot</title>"
            b'<link rel="stylesheet" href="judge.css"></head><body>'
            b"<h1>decision</h1><h2>evidence</h2><h2>lot</h2>"
            b'<script src="judge.js"></script>'
        )
        if humidity_advisory:
            html += b'<a href="/humidity.html">Warehouse humidity</a>'
        html += b"</body></html>"
        actions = {"expiry": "escalate_fresh_supply", "allocated": "review_allocation"}
        scenarios = [
            {"id": "expiry", "lot_query": {"sku": "SYN-EXP", "as_of": "2026-01-01"}},
            {"id": "allocated", "lot_query": {"sku": "SYN-ALC", "as_of": "2026-01-30", "ship_by": "2026-02-01"}},
        ]
        requested = []

        class Response:
            def __init__(self, payload):
                self.status = 200
                self.headers = self
                self._body = payload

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
                requested.append(path)
                if path == "":
                    return Response(html)
                if path in {"judge.css", "judge.js", "weather-advisory.js", "humidity.js"}:
                    return Response(b"/* synthetic */")
                if path == "humidity.html":
                    return Response(SLOT)
                if path == "api/humidity-advisory":
                    return Response(raw if raw is not None else json.dumps(body).encode())
                if path == "api/scenarios":
                    return Response(json.dumps({"scenarios": scenarios}).encode())
                if path == "api/triage/priority":
                    scenario_id = json.loads(request.data.decode())["id"]
                    return Response(json.dumps({
                        "mode": "deterministic", "action_id": actions[scenario_id],
                    }).encode())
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
            report = run("http://127.0.0.1/", humidity_advisory=humidity_advisory)
        return report, requested

    def test_run_without_humidity_advisory_does_not_fetch_it(self):
        report, requested = self._run_demo()
        self.assertTrue(report["ok"])
        self.assertFalse(any("humidity" in path for path in requested))
        names = [item["check"] for item in report["checks"]]
        self.assertNotIn(ISSUE, names)
        self.assertNotIn(KPI, names)
        self.assertNotIn("reviewer path", names)

    def test_run_with_humidity_advisory_accepts_synthetic_and_hides_payload(self):
        report, requested = self._run_demo(humidity_advisory=True, body=advisory())
        checks = {item["check"]: item for item in report["checks"]}
        self.assertTrue(report["ok"], report)
        self.assertTrue(checks[ISSUE]["ok"])
        self.assertTrue(checks[KPI]["ok"])
        self.assertIn("api/humidity-advisory", requested)
        self.assertNotIn(LEAK, json.dumps(report))
        self.assertNotIn(PROOF_ID, json.dumps(report))
        self.assertNotIn(DIGEST, json.dumps(report))

        refused = advisory()
        refused["receipt"] = {"server_verified": True, "proof_id": "IS50-HUMIDITY-synthetic"}
        failed, _requested = self._run_demo(humidity_advisory=True, body=refused)
        failed_checks = {item["check"]: item for item in failed["checks"]}
        self.assertFalse(failed["ok"])
        self.assertFalse(failed_checks[ISSUE]["ok"])
        self.assertFalse(failed_checks[KPI]["ok"])
        self.assertNotIn("reviewer path", failed_checks)
        self.assertNotIn(LEAK, json.dumps(failed))
        self.assertNotIn("IS50-HUMIDITY-synthetic", json.dumps(failed))

        leaked, _requested = self._run_demo(humidity_advisory=True, raw=json.dumps([LEAK]).encode())
        leaked_checks = {item["check"]: item for item in leaked["checks"]}
        self.assertFalse(leaked["ok"])
        self.assertFalse(leaked_checks["humidity advisory response is an object"]["ok"])
        self.assertNotIn(LEAK, json.dumps(leaked))
        self.assertNotIn("reviewer path", leaked_checks)

    def test_run_signature_keeps_existing_options(self):
        signature = inspect.signature(run)
        self.assertEqual(list(signature.parameters), [
            "base", "contextual", "native_kpi", "coverage_repair", "editable_receipt",
            "joint_receipt", "build_identity", "expected_snapshot", "source_root", "ca_file",
            "require_no_store", "guarded_capacity", "additional_coverage", "humidity_advisory",
        ])
        humidity = signature.parameters["humidity_advisory"]
        self.assertIs(humidity.kind, inspect.Parameter.KEYWORD_ONLY)
        self.assertIs(humidity.default, False)
        for name, parameter in signature.parameters.items():
            if name != "base":
                self.assertIs(parameter.kind, inspect.Parameter.KEYWORD_ONLY)


if __name__ == "__main__":
    unittest.main()
