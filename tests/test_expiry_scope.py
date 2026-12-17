"""Regression for the judge's strict shelf-life comparison."""
import hashlib
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "judge-demo"


class ShelfLifeScope(unittest.TestCase):
    def test_groups_come_from_orders_in_the_pinned_receipt(self):
        js = (ROOT / "expiry.js").read_text()
        proof = (ROOT / "receipts/expiry-evidence.json").read_bytes()
        self.assertIn(hashlib.sha256(proof).hexdigest(), js)
        data = json.loads((ROOT / "expiry.json").read_bytes())
        self.assertEqual(data["status"], "unverified")
        scenarios = json.loads(proof)["scenarios"]
        self.assertEqual(len(scenarios), len(data["scenarios"]))
        for row, source in zip(data["scenarios"], scenarios):
            with self.subTest(expiry=row["expiry"]):
                for key in ("orders", "expiry", "improved"):
                    self.assertEqual(row[key], source[key])
                orders = source["improved_orders"]
                self.assertEqual(len(orders), len({o["id"] for o in orders}))
                self.assertEqual(len(orders), row["improved"])
                self.assertLessEqual(len(orders), row["orders"])
                for o in orders:
                    self.assertGreater(o["remaining_days_before"], 21)
                    self.assertGreater(o["remaining_days_after"], o["remaining_days_before"])

    def test_four_languages_name_the_subset_and_days(self):
        js = (ROOT / "expiry.js").read_text()
        self.assertEqual(js.count("subset: \""), 4)
        self.assertEqual(js.count("{improved}"), 4)
        self.assertEqual(js.count("{orders}"), 4)
        self.assertEqual(js.count("{before}"), 4)
        self.assertEqual(js.count("{after}"), 4)
        self.assertIn('setAttribute("aria-expanded"', js)
        self.assertIn('setAttribute("aria-controls"', js)
