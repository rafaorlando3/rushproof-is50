"""Numbers guard and rule texts of scripts.record_sam_ai (no network)."""
import json
from pathlib import Path
import unittest
from unittest import mock

from scripts import record_sam_ai as rec

DATA = json.loads((Path(__file__).resolve().parents[1] / "judge-demo" / "receipts" / "sam-monday.json").read_text())


class GuardTests(unittest.TestCase):
    def setUp(self):
        self.allowed = rec.verified_numbers(DATA)

    def test_verified_numbers_cover_the_cards(self):
        for n in (131, 126, 5, 3, 117, 153, 267, 21, 31, 80, 60, 389, 17, 18, 19, 14, 71, 72, 77, 20, 25):
            self.assertIn(n, self.allowed, n)

    def test_an_invented_number_is_refused_with_its_value(self):
        with self.assertRaisesRegex(rec.Refused, r"\[132\]"):
            rec.check_text("Pack 132 orders instead of 126.", self.allowed)
        with self.assertRaisesRegex(rec.Refused, r"\[40\]"):
            rec.check_text("About 40% of trucks are late.", self.allowed)

    def test_thousands_and_required_numbers(self):
        checks = rec.check_text("994 of 1,667 deliveries were on time.", self.allowed)
        self.assertEqual([c["value"] for c in checks], [994, 1667])
        with self.assertRaisesRegex(rec.Refused, "missing"):
            rec.check_text("Pack 131 orders.", self.allowed, (131, 126))

    def test_rule_texts_pass_the_guard_in_every_language(self):
        for loc in rec.LOCALES:
            texts, refusals = rec.checked_texts(DATA, loc, self.allowed, use_model=False)
            self.assertEqual(refusals, [])
            self.assertEqual({t["source"] for t in texts.values()}, {"rule"})
            rec.check_text(rec.narration_text(DATA, loc, texts["decide"]["text"]), self.allowed)
            self.assertNotIn("\u2014", json.dumps(texts, ensure_ascii=False))

    def test_a_model_that_invents_twice_falls_back_to_the_rule(self):
        bad = {"decide": "Pack 131, not 126, saving 900 dollars.", "call": "Hi, 117 canes.", "notice": "Hello."}
        with mock.patch.object(rec, "ask_model", return_value=bad) as ask:
            texts, refusals = rec.checked_texts(DATA, "en", self.allowed, use_model=True)
        self.assertEqual(ask.call_count, 2)
        self.assertEqual(len(refusals), 2)
        self.assertIn("900", refusals[0])
        self.assertEqual(texts["decide"]["source"], "rule")

    def test_a_good_model_answer_is_kept_with_its_checks(self):
        good = {"decide": "By Jan 25 RushProof packs 131 orders and FEFO 126; due by Dec 20 it is 71 against 72.",
                "call": "Hi, Sam here. Can you read me the label date on the 117 candy canes?",
                "notice": "Hello, stock is short this week and your order may ship a little later."}
        with mock.patch.object(rec, "ask_model", return_value=good):
            texts, refusals = rec.checked_texts(DATA, "en", self.allowed, use_model=True)
        self.assertEqual(texts["decide"]["source"], "model")
        self.assertEqual([c["value"] for c in texts["decide"]["checks"]], [25, 131, 126, 20, 71, 72])

    def test_a_model_that_calls_the_horizon_weekly_must_carry_the_week(self):
        lazy = {"decide": "Pack 131 orders, not 126, this week.", "call": "Hi, 117 canes.", "notice": "Hello."}
        with mock.patch.object(rec, "ask_model", return_value=lazy):
            texts, refusals = rec.checked_texts(DATA, "en", self.allowed, use_model=True)
        self.assertIn("missing", refusals[0])
        self.assertEqual(texts["decide"]["source"], "rule")


if __name__ == "__main__":
    unittest.main()
