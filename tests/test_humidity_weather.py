from datetime import timedelta
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from scripts.humidity_weather import (
    INSUFFICIENT_DATA,
    NORMAL,
    REGIONAL_WARNING,
    SOURCE,
    analyze,
    timestamp,
)


AS_OF = timestamp("2026-11-29T10:00:00Z")
ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "humidity_weather.py"


def feature(minutes_before, value, *, source=SOURCE, quality="V"):
    return {"properties": {
        "timestamp": (AS_OF - timedelta(minutes=minutes_before)).isoformat(),
        "station": source,
        "relativeHumidity": {"unitCode": "wmoUnit:percent", "value": value, "qualityControl": quality},
    }}


def evaluate(*features):
    return analyze({"type": "FeatureCollection", "features": list(features)}, AS_OF)


class HumidityWeatherTests(unittest.TestCase):
    def test_sixty_minutes_with_exact_gap_is_a_regional_warning_only(self):
        result = evaluate(feature(60, 80), feature(15, 82), feature(0, 86))
        self.assertEqual(result["status"], REGIONAL_WARNING)
        self.assertTrue(result["advisory"])
        self.assertEqual(result["origin"], "external_nws_local_feed")
        self.assertEqual(result["source"], SOURCE)
        self.assertEqual(result["station"], SOURCE)
        self.assertEqual(result["location_uid"], "LOC-WARE-001")
        self.assertEqual(result["as_of_utc"], AS_OF.isoformat())
        self.assertEqual(result["threshold_percent"], 80.0)
        self.assertEqual(result["max_sample_gap_minutes"], 45)
        self.assertEqual(result["quality_control"], "V")
        self.assertEqual(
            result["qualified_window_utc"],
            [(AS_OF - timedelta(minutes=60)).isoformat(), AS_OF.isoformat()],
        )
        self.assertEqual(result["suggested_action"], "check_indoor_humidity_sensor")
        self.assertEqual(result["scope"], "regional_outdoor")
        self.assertEqual(result["operational_effect"], "none")
        self.assertFalse(result["measures_indoor_environment"])
        self.assertFalse(result["creates_native_record"])
        self.assertFalse(result["releases_stock"])

    def test_fresh_feed_below_duration_is_normal(self):
        result = evaluate(feature(60, 90), feature(14, 90), feature(0, 90))
        self.assertEqual(result["status"], NORMAL)
        self.assertFalse(result["advisory"])
        self.assertTrue(result["current_feed"])
        self.assertIsNone(result["qualified_window_utc"])
        self.assertEqual(result["suggested_action"], "no_regional_advisory")
        self.assertFalse(result["measures_indoor_environment"])
        self.assertFalse(result["releases_stock"])

    def test_fresh_low_reading_ends_the_previous_warning(self):
        result = evaluate(feature(70, 90), feature(40, 92), feature(10, 94), feature(0, 50))
        self.assertEqual(result["status"], NORMAL)
        self.assertFalse(result["advisory"])
        self.assertIsNotNone(result["qualified_window_utc"])

    def test_stale_sample_is_insufficient_and_clock_and_gap_stay_closed(self):
        stale = evaluate(feature(120, 90), feature(90, 95), feature(60, 96))
        self.assertEqual(stale["status"], INSUFFICIENT_DATA)
        self.assertFalse(stale["advisory"])
        self.assertFalse(stale["current_feed"])
        self.assertEqual(stale["suggested_action"], "insufficient_external_observations")
        self.assertIsNotNone(stale["qualified_window_utc"])

        gapped = evaluate(feature(60, 90), feature(14, 90), feature(0, 90))
        self.assertEqual(gapped["status"], NORMAL)
        future = evaluate(feature(30, 90), feature(0, 90), feature(-35, 92))
        self.assertEqual(future["status"], NORMAL)
        self.assertFalse(future["advisory"])

    def test_conflict_wrong_station_and_quality_cannot_close_a_gap(self):
        for invalid in (
            [feature(30, 82), feature(30, 53)],
            [feature(30, 82, source="https://api.weather.gov/stations/OTHER")],
            [feature(30, 82, quality="X")],
        ):
            with self.subTest(invalid=invalid):
                result = evaluate(feature(60, 90), *invalid, feature(0, 90))
                self.assertNotEqual(result["status"], REGIONAL_WARNING)
                self.assertFalse(result["advisory"])
                self.assertNotEqual(result["suggested_action"], "check_indoor_humidity_sensor")

    def test_conflict_at_the_newest_instant_is_insufficient_whatever_the_values(self):
        for newest in ((90, 88), (90, 40), (20, 40), (80, 79.9)):
            with self.subTest(newest=newest):
                result = evaluate(feature(60, 90), feature(30, 90), *(feature(0, value) for value in newest))
                self.assertEqual(result["status"], INSUFFICIENT_DATA)
                self.assertFalse(result["advisory"])
                self.assertTrue(result["current_feed"])
                self.assertEqual(result["conflicts"], 1)
                self.assertEqual(result["suggested_action"], "insufficient_external_observations")
                self.assertEqual(result["operational_effect"], "none")
                self.assertFalse(result["creates_native_record"])

    def test_newest_conflict_keeps_an_earlier_window_without_a_warning(self):
        result = evaluate(feature(70, 90), feature(40, 92), feature(10, 94), feature(0, 90), feature(0, 85))
        self.assertEqual(result["status"], INSUFFICIENT_DATA)
        self.assertFalse(result["advisory"])
        self.assertEqual(
            result["qualified_window_utc"],
            [(AS_OF - timedelta(minutes=70)).isoformat(), (AS_OF - timedelta(minutes=10)).isoformat()],
        )

    def test_newest_conflict_freshness_stays_separate_from_validity(self):
        at_gap = evaluate(feature(45, 90), feature(45, 70))
        self.assertEqual(at_gap["status"], INSUFFICIENT_DATA)
        self.assertTrue(at_gap["current_feed"])
        past_gap = evaluate(feature(46, 90), feature(46, 70))
        self.assertEqual(past_gap["status"], INSUFFICIENT_DATA)
        self.assertFalse(past_gap["current_feed"])

    def test_only_the_newest_instant_conflict_blocks_the_reading(self):
        older = evaluate(feature(60, 90), feature(15, 90), feature(15, 40), feature(0, 90))
        self.assertEqual(older["status"], NORMAL)
        self.assertTrue(older["current_feed"])
        repeated = evaluate(feature(60, 90), feature(30, 90), feature(0, 90), feature(0, 90.0))
        self.assertEqual(repeated["status"], REGIONAL_WARNING)
        self.assertEqual(repeated["conflicts"], 0)
        newest = [feature(60, 90), feature(30, 90), feature(0, 90), feature(0, 40)]
        self.assertEqual(evaluate(*newest), evaluate(*reversed(newest)))

    def test_unplaceable_station_sample_blocks_only_the_negative_confirmation(self):
        low = feature(12, 53)
        high = [feature(i, 91) for i in (60, 30, 0)]
        for malformed in (None, "bad", "2026-11-29T10:00:00"):
            unknown = feature(0, 95)
            unknown["properties"]["timestamp"] = malformed
            for samples in ((low, unknown), (unknown, low)):
                self.assertFalse(evaluate(*samples)["confirmed_below_threshold"])
            self.assertTrue(evaluate(*high, unknown)["advisory"])
            unknown["properties"]["station"] = "other"
            self.assertTrue(evaluate(low, unknown)["confirmed_below_threshold"])

    def test_empty_feed_is_insufficient(self):
        result = evaluate()
        self.assertEqual(result["status"], INSUFFICIENT_DATA)
        self.assertEqual(result["observation_count"], 0)
        self.assertIsNone(result["qualified_window_utc"])
        self.assertFalse(result["creates_native_record"])

    def test_reorder_and_duplicate_do_not_change_result(self):
        first, middle, last = (feature(t, 90) for t in (60, 30, 0))
        self.assertEqual(evaluate(first, middle, last), evaluate(last, first, last, middle))

    def test_analyze_does_not_mutate_the_local_feed(self):
        feed = {"type": "FeatureCollection", "features": [feature(60, 90), feature(0, 90)]}
        before = json.dumps(feed)
        analyze(feed, AS_OF)
        self.assertEqual(json.dumps(feed), before)

    def test_cli_reads_a_local_synthetic_feed_and_prints_json(self):
        feed = {"type": "FeatureCollection", "features": [feature(60, 81), feature(30, 84), feature(0, 88)]}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "nws.json"
            path.write_text(json.dumps(feed), encoding="utf-8")
            completed = subprocess.run(
                [sys.executable, "-B", str(SCRIPT), str(path), "--as-of", "2026-11-29T10:00:00Z"],
                check=False,
                capture_output=True,
                text=True,
            )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        payload = json.loads(completed.stdout)
        self.assertEqual(payload["status"], REGIONAL_WARNING)
        self.assertEqual(payload["origin"], "external_nws_local_feed")
        self.assertEqual(payload["station"], SOURCE)
        self.assertEqual(payload["location_uid"], "LOC-WARE-001")
        self.assertEqual(payload["as_of_utc"], AS_OF.isoformat())
        self.assertEqual(len(payload["source_sha256"]), 64)
        self.assertEqual(payload["suggested_action"], "check_indoor_humidity_sensor")
        self.assertFalse(payload["measures_indoor_environment"])
        self.assertFalse(payload["creates_native_record"])
        self.assertFalse(payload["releases_stock"])


class NegativeEvidenceTests(unittest.TestCase):
    def test_newer_unusable_reading_cannot_preserve_a_negative(self):
        good = feature(10, 70)
        for rejected in (None, float("nan"), -0.1, 100.1, "70", True):
            for samples in ((good, feature(0, rejected)), (feature(0, rejected), good)):
                with self.subTest(rejected=rejected):
                    self.assertFalse(evaluate(*samples)["confirmed_below_threshold"])
        self.assertFalse(evaluate(good, feature(0, 72, quality="X"))["confirmed_below_threshold"])
        self.assertTrue(evaluate(good, feature(11, None))["confirmed_below_threshold"])

    def test_negative_precision_and_station(self):
        for samples, expected in (
            ([feature(45, 79.999)], True),
            ([feature(45 + 1 / 60, 79.999)], False),
            ([feature(0, 80)], False),
            ([feature(-5, 70)], False),
            ([feature(0, 75), feature(0, 78)], False),
            ([feature(0, 75), feature(0, 75)], True),
            ([feature(2, 70), feature(0, None, source="elsewhere")], True),
        ):
            with self.subTest(samples=samples):
                self.assertIs(evaluate(*samples)["confirmed_below_threshold"], expected)


if __name__ == "__main__":
    unittest.main()
