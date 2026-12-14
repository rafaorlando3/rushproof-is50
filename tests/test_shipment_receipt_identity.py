"""Unittest contract suite for receipt-vs-simulation identity verification in tools.replay_shipment_stress.

IS50-IDENTIDADE-2021:
- Uses ONLY the public API tools.replay_shipment_stress.rebuild(snapshot) and patches ROOT to a temp copy.
- Reads the SCO snapshot from IS50_JUDGE_SNAPSHOT; skips explicitly when unset or missing.
- Positive tests: unaltered baseline matches stress.json; reformatted JSON with identical structure succeeds.
- Negative tests: mutations that must raise ValueError even when aggregate totals still coincide
  (swapping restored_fefo on the same date, quantity/date/ID/protected/policy mismatches, duplicate JSON keys).
"""

import copy
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest import mock

from tools import replay_shipment_stress

REPO_ROOT = Path(__file__).resolve().parents[1]
ORIG_DEMO = REPO_ROOT / "judge-demo"


def _load_snapshot_or_skip(case: unittest.TestCase) -> dict:
    raw = os.environ.get("IS50_JUDGE_SNAPSHOT", "").strip()
    if not raw:
        case.skipTest("IS50_JUDGE_SNAPSHOT is not set")
    snap_path = Path(raw)
    if not snap_path.is_file():
        case.skipTest(f"IS50_JUDGE_SNAPSHOT file not found: {snap_path}")
    return json.loads(snap_path.read_text(encoding="utf-8"))


class ShipmentReceiptIdentityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.expected_stress = json.loads((ORIG_DEMO / "stress.json").read_text(encoding="utf-8"))

    def setUp(self):
        self.snapshot = _load_snapshot_or_skip(self)
        self._tmp = tempfile.TemporaryDirectory(prefix="is50-identidade-")
        self.addCleanup(self._tmp.cleanup)
        self.tmp_root = Path(self._tmp.name)
        receipts_dir = self.tmp_root / "receipts"
        receipts_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ORIG_DEMO / "receipts" / "strict.json", receipts_dir / "strict.json")
        shutil.copy2(ORIG_DEMO / "receipts" / "paired-promises.json", receipts_dir / "paired-promises.json")
        shutil.copy2(ORIG_DEMO / "stress.json", self.tmp_root / "stress.json")

    def _rebuild_in_tmp(self):
        with mock.patch.object(replay_shipment_stress, "ROOT", self.tmp_root):
            return replay_shipment_stress.rebuild(copy.deepcopy(self.snapshot))

    def _mutate_json(self, rel_path: str, mutator) -> None:
        p = self.tmp_root / rel_path
        data = json.loads(p.read_text(encoding="utf-8"))
        mutator(data)
        p.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    # --- Positive contract tests ---

    def test_baseline_matches_published_stress_json(self):
        out = self._rebuild_in_tmp()
        self.assertEqual(out, self.expected_stress)

    def test_reformatted_json_with_same_structure_remains_valid(self):
        # Compact single-line strict.json + re-ordered indented paired-promises.json
        strict_p = self.tmp_root / "receipts" / "strict.json"
        paired_p = self.tmp_root / "receipts" / "paired-promises.json"
        strict_obj = json.loads(strict_p.read_text(encoding="utf-8"))
        paired_obj = json.loads(paired_p.read_text(encoding="utf-8"))

        strict_p.write_text(json.dumps(strict_obj, separators=(",", ":"), sort_keys=False), encoding="utf-8")
        # Reverse top-level key insertion order in paired-promises.json
        rev_paired = {k: paired_obj[k] for k in reversed(list(paired_obj.keys()))}
        paired_p.write_text(json.dumps(rev_paired, indent=4, sort_keys=False) + "\n", encoding="utf-8")

        out = self._rebuild_in_tmp()
        self.assertEqual(out, self.expected_stress)

    # --- Negative identity / consistency contract tests (must raise ValueError) ---

    def test_swapped_restored_fefo_same_date_raises_value_error(self):
        def mutate(paired):
            for entry in paired["alternative"]["restored_fefo"]:
                if entry["id"] == "fc94b526-da28-40a7-94d3-beedbe5f10e9":
                    entry["id"] = "b6e91426-7a31-403d-a68d-487e4df18dd3"
        self._mutate_json("receipts/paired-promises.json", mutate)
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_receipt_quantity_mismatch_raises_value_error(self):
        self._mutate_json("receipts/paired-promises.json", lambda d: d["receipt"].__setitem__("quantity", 118))
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_strict_receipt_quantity_mismatch_raises_value_error(self):
        self._mutate_json("receipts/strict.json", lambda d: d["receipt"].__setitem__("quantity", 116))
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_case_id_mismatch_between_receipts_raises_value_error(self):
        self._mutate_json("receipts/strict.json", lambda d: d.__setitem__("case_id", "b6e91426-7a31-403d-a68d-487e4df18dd3"))
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_receipt_expiry_date_mismatch_raises_value_error(self):
        self._mutate_json("receipts/paired-promises.json", lambda d: d["receipt"].__setitem__("expires_on", "2027-01-14"))
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_receipt_available_on_date_mismatch_raises_value_error(self):
        self._mutate_json("receipts/paired-promises.json", lambda d: d["receipt"].__setitem__("available_on", "2026-12-12"))
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_protected_count_mismatch_raises_value_error(self):
        self._mutate_json("receipts/paired-promises.json", lambda d: d.__setitem__("protected_count", 95))
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_strict_policy_mismatch_raises_value_error(self):
        self._mutate_json("receipts/strict.json", lambda d: d["policy"].__setitem__("accept_day_21", True))
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_paired_policy_id_mismatch_raises_value_error(self):
        self._mutate_json("receipts/paired-promises.json", lambda d: d["policy"].__setitem__("id", "inclusive"))
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_alternative_kept_fefo_count_mismatch_raises_value_error(self):
        self._mutate_json("receipts/paired-promises.json", lambda d: d["alternative"].__setitem__("kept_fefo", 122))
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_lost_fefo_by_date_mismatch_raises_value_error(self):
        self._mutate_json("receipts/paired-promises.json", lambda d: d["alternative"]["lost_fefo_by_date"].__setitem__("2026-12-18", 2))
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()

    def test_duplicate_literal_json_key_raises_value_error(self):
        paired_p = self.tmp_root / "receipts" / "paired-promises.json"
        raw_text = paired_p.read_text(encoding="utf-8")
        marker = '"protected_count": 96'
        self.assertIn(marker, raw_text)
        # Inject a literal duplicate key right before the valid key
        dup_text = raw_text.replace(marker, '"protected_count": 95, "protected_count": 96', 1)
        paired_p.write_text(dup_text, encoding="utf-8")
        with self.assertRaises(ValueError):
            self._rebuild_in_tmp()


if __name__ == "__main__":
    unittest.main()
