"""Anchors, refusal paths and optional end-to-end replay on an SCO export."""
from copy import deepcopy
import os
from pathlib import Path
import unittest

from rushproof.inspection_case import checked_receipt, reconstruct
from scripts.verify_inspection import read_json


class InspectionCaseTests(unittest.TestCase):
    def test_different_export_is_refused(self):
        with self.assertRaisesRegex(ValueError, "snapshot"):
            reconstruct({"orders": [], "lots": []}, "strict", "FEFO", read_json)

    def test_replaced_study_and_case_are_refused_before_replay(self):
        for name in ("inspection_selection.json", "case.json"):
            def tampered(path):
                obj = read_json(path)
                if path.name == name:
                    obj["changed"] = True
                return obj
            with self.subTest(file=name), self.assertRaisesRegex(ValueError, "Unexpected inspection input"):
                reconstruct({}, "strict", "RushProof", tampered)

    def test_invalid_labels(self):
        for args in (("Strict", "FEFO"), ("strict", "other")):
            with self.subTest(args=args), self.assertRaises(ValueError):
                reconstruct({}, *args, read_json)

    @unittest.skipUnless(os.getenv("IS50_JUDGE_SNAPSHOT"), "set IS50_JUDGE_SNAPSHOT to the demo SCO export")
    def test_replay_preserves_identities_and_rejects_consistent_swap(self):
        snap = read_json(Path(os.environ["IS50_JUDGE_SNAPSHOT"]))
        before = deepcopy(snap)
        for policy in ("strict", "inclusive"):
            portfolios = []
            for name in ("RushProof", "FEFO"):
                result = checked_receipt(snap, policy, name, read_json)
                self.assertFalse(result["physical_expiry_confirmed"])
                self.assertFalse(result["release_allowed"])
                self.assertTrue(result["simulation"])
                portfolios.append({row[0] for row in result["rows"] if row[5]})
                plan = result["protect"]
                a, b = plan["kept"][0], plan["displaced"][0]
                for key in ("kept", "displaced"):
                    plan[key] = sorted(set(plan[key]) ^ {a, b})
                for row in result["rows"]:
                    if row[0] in (a, b):
                        row[5] = not row[5]
                with self.assertRaisesRegex(ValueError, "does not match"):
                    checked_receipt(snap, policy, name, read_json, submitted=result)
            self.assertEqual(*portfolios)
        self.assertEqual(before, snap)
