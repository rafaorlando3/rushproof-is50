"""Saved SCO facts must not override or masquerade as the six planning files."""
from datetime import date, datetime
from hashlib import sha256
import json
from pathlib import Path
import unittest


DEMO = Path(__file__).resolve().parents[1] / "judge-demo"
FILE = "receipts/sco-tasks-snapshot.json"


def read(name):
    return json.loads((DEMO / name).read_bytes())


class SavedChecks(unittest.TestCase):
    def setUp(self):
        self.record = read(FILE)

    def test_pin_and_scope(self):
        digest = sha256((DEMO / FILE).read_bytes()).hexdigest()
        self.assertIn(f'const SCO_CHECKS_SHA = "{digest}"', (DEMO / "review.js").read_text("utf-8"))
        files = read("verify-manifest.json")["files"]
        self.assertNotIn(FILE, files)
        self.assertEqual(len(files), 6)
        self.assertIs(self.record["live"], False)
        self.assertEqual(self.record["schema"], "rushproof.sco-checks.v1")
        for source in ("case.json", "receipts/paired-promises.json"):
            self.assertEqual(self.record["snapshot_sha256"], read(source)["snapshot_sha256"])
        self.assertEqual(self.record["as_of"], read("case.json")["as_of"])
        self.assertEqual(self.record["warehouse"], "LOC-WARE-001")

    def test_shipments_are_not_order_counts(self):
        supplier = self.record["supplier"]
        self.assertEqual(supplier["basis"], "committed_civil_day")
        values = [supplier["on_time"], supplier["delivered"]]
        self.assertEqual(values, [994, 1667])
        for source in ("sql", "pivot", "kpi"):
            self.assertEqual(self.record["dashboard"][source], values)

    def test_old_lot_is_rejected_on_the_second_day(self):
        lot = self.record["lot"]
        first, second = lot["switch"]
        self.assertEqual(lot["part"], "PART004")
        self.assertEqual(lot["strict_over_days"], 21)
        self.assertNotEqual(first["id"], second["id"])
        for row in (first, second):
            remaining = date.fromisoformat(row["expires"]) - date.fromisoformat(row["ship"])
            self.assertEqual(remaining.days, row["days_left"])
            self.assertGreater(remaining.days, lot["strict_over_days"])
        old_days = (date.fromisoformat(first["expires"]) - date.fromisoformat(second["ship"])).days
        self.assertEqual(old_days, 21)
        self.assertEqual(self.record["excluded_at_switch"], {
            "id": first["id"], "ship": second["ship"], "days_left": old_days, "eligible": False,
        })

    def test_outdoor_window_and_capture_are_not_the_stock_date(self):
        w = self.record["weather"]
        self.assertEqual(w["station"], "KMDT")
        self.assertEqual(w["scope"], "regional_outdoor")
        self.assertEqual(w["stock_action"], "none")
        self.assertEqual(w["observed_utc"], "2026-11-29T08:56:00+00:00")
        self.assertEqual([w["threshold_pct"], w["window_minutes"]], [80, 60])
        stock = date.fromisoformat(self.record["as_of"])
        self.assertLess(datetime.fromisoformat(w["observed_utc"]).date(), stock)
        first, last = map(datetime.fromisoformat, self.record["captured_utc"])
        self.assertLess(stock, first.date())
        self.assertTrue(0 <= (last-first).total_seconds() < 20)
        self.assertIs(type(self.record["dashboard"]["open_advisories"]), int)
        self.assertEqual(self.record["dashboard"]["open_advisories"], 1)
