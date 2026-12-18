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


class RebindTests(unittest.TestCase):
    """--rebind: a model recording bound to the current facts, offline, with audio only when its narration still holds."""

    def _recorded(self, tmp, narration_from_template=True, clip=b"clip"):
        import hashlib
        out = {"format": "rushproof_sam_ai_v1", "generated_utc": "2026-12-17T22:26:46+00:00", "text_model": rec.TEXT_MODEL,
               "voice": rec.VOICE, "facts_sha256": "e" * 64, "locales": {}}
        allowed = rec.verified_numbers(DATA)
        texts = {"decide": "By Jan 25 RushProof covers 131 orders versus 126 with FEFO; by Dec 20, 71 versus 72.",
                 "call": "Please read the expiry on the label of the 117 candy canes.",
                 "notice": "Your order may be delayed by short stock."}
        audio = Path(tmp) / "audio"
        audio.mkdir()
        for loc in rec.LOCALES:
            (audio / f"sam-monday-{loc}.m4a").write_bytes(clip)
            text = rec.narration_text(DATA, loc, texts["decide"]) if narration_from_template else "old wording"
            out["locales"][loc] = {**{k: {"text": v, "source": "model", "checks": []} for k, v in texts.items()},
                                   "model_refusals": [],
                                   "narration": {"text": text, "src": f"./audio/sam-monday-{loc}.m4a", "bytes": len(clip),
                                                 "sha256": hashlib.sha256(clip).hexdigest(), "voice": rec.VOICE}}
        path = Path(tmp) / "sam-ai.json"
        path.write_text(json.dumps(out))
        return path, audio

    def _run(self, path, audio):
        import tempfile
        tmp = Path(tempfile.mkdtemp())
        with mock.patch.object(rec, "OUT", tmp / "out.json"), mock.patch.object(rec, "AUDIO", tmp / "a"), \
                mock.patch.object(rec, "OPERATOR", tmp / "op"):
            (tmp / "op").mkdir()
            pending = rec.rebind(DATA, rec.verified_numbers(DATA), path, audio)
            return pending, json.loads((tmp / "out.json").read_text())

    def test_unchanged_narration_keeps_its_audio_and_keys_are_recomputed(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            pending, out = self._run(*self._recorded(tmp))
        self.assertEqual(pending, [])
        en = out["locales"]["en"]
        self.assertEqual([c["key"] for c in en["decide"]["checks"]], ["date", "option1", "option2", "date", "week_plan", "week_fefo"])
        self.assertIn("src", en["narration"])
        self.assertEqual(out["recorded"]["facts_sha256"], "e" * 64)

    def test_changed_wording_withholds_the_audio(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            pending, out = self._run(*self._recorded(tmp, narration_from_template=False))
        self.assertEqual(pending, list(rec.LOCALES))
        self.assertNotIn("src", out["locales"]["en"]["narration"])

    def test_a_wrong_number_or_a_fixed_text_is_refused(self):
        import tempfile
        for change in ({"decide": {"text": "Pack 132 orders by Jan 25, not 126; by Dec 20, 71 versus 72.", "source": "model"}},
                       {"call": {"text": "Please read the label of the 117 candy canes.", "source": "rule"}},
                       {"notice": {"text": "Delay until Dec 20.", "source": "model"}}):
            with tempfile.TemporaryDirectory() as tmp, self.subTest(change=list(change)):
                path, audio = self._recorded(tmp)
                data = json.loads(path.read_text())
                data["locales"]["es"].update(change)
                path.write_text(json.dumps(data))
                with self.assertRaises(rec.Refused):
                    self._run(path, audio)


class HeardBackTests(unittest.TestCase):
    """--verify-audio: a clip whose spoken numbers differ from its text is taken out of the manifest."""

    def test_a_clip_that_says_121_for_71_is_withheld(self):
        import tempfile, hashlib, shutil
        tmp = Path(tempfile.mkdtemp())
        cur = json.loads((Path(__file__).resolve().parents[1] / "judge-demo" / "receipts" / "sam-ai.json").read_text())
        audio = tmp / "a"
        audio.mkdir()
        for loc in rec.LOCALES:
            n = cur["locales"][loc]["narration"]
            if n.get("src"):
                (audio / Path(n["src"]).name).write_bytes(b"x")
                n["sha256"] = hashlib.sha256(b"x").hexdigest()
        (tmp / "out.json").write_text(json.dumps(cur))
        def hear(clip, loc):
            text = cur["locales"][loc]["narration"]["text"]
            return text.replace("71", "121") if loc == "es" else text
        with mock.patch.object(rec, "OUT", tmp / "out.json"), mock.patch.object(rec, "AUDIO", audio), \
                mock.patch.object(rec, "OPERATOR", tmp / "op"):
            (tmp / "op").mkdir()
            problems = rec.verify_audio(hear=hear)
            out = json.loads((tmp / "out.json").read_text())
        self.assertEqual(len(problems), 1)
        self.assertIn("121", problems[0])
        self.assertNotIn("src", out["locales"]["es"]["narration"])
        self.assertTrue(out["locales"]["en"]["narration"]["heard"]["match"])
        shutil.rmtree(tmp)
