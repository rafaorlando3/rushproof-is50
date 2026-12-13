"""Portable contract tests for rushproof.lot_replay.reproduce (IS50-PORTATIL-0248).

Zero dependency on coordination/team folders. Reads selection from the repo's
rushproof/lot_selection.json and optional official CSVs from IS50_DATASET.
"""

from __future__ import annotations

from copy import deepcopy
import hashlib
import importlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parent.parent
SELECTION_PATH = REPO_ROOT / "rushproof" / "lot_selection.json"

EXPECTED_SELECTION_SHA256 = "c624cc7dc2c2f4694c77ab98c81a7766ef779ae1f65a1c3caaa9e3f8e017b855"
EXPECTED_KEYS = (
    "strict_day_first",
    "strict_timestamp_first",
    "inclusive_day_first",
    "inclusive_timestamp_first",
)
EXPECTED_RECEIPT_SHA256 = {
    "strict_day_first": "290ab501a0cf6c85da89ce60b5b2297255d496ee2f8606662c53149c603a4e5b",
    "strict_timestamp_first": "a18e1c9719659287a7d8d6442ae4d1c65993fc3b71c763ef266cd2e1d3ba03ef",
    "inclusive_day_first": "a414b8bd78e2237e697e55eda63af371b220d9265e29f4d93675332829ed7aab",
    "inclusive_timestamp_first": "2ee74f44dbcd898ae2cba6e1d62a9e4d0f640673bea15e3405f4023bd266d426",
}
REQUIRED_CSVS = (
    "salesOrders.csv",
    "salesOrderLines.csv",
    "BOM.csv",
    "productInventory.csv",
)


def _canonical_sha256(obj) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _load_reproduce():
    mod = importlib.import_module("rushproof.lot_replay")
    return mod.reproduce


def _load_selection() -> dict:
    return json.loads(SELECTION_PATH.read_text(encoding="utf-8"))


def _invalid_selection_variants(base: dict) -> list[tuple[str, object]]:
    variants: list[tuple[str, object]] = [
        ("not_a_dict_list", []),
        ("not_a_dict_none", None),
    ]
    v_missing = deepcopy(base)
    del v_missing["warehouse"]
    variants.append(("missing_warehouse", v_missing))

    v_extra = deepcopy(base)
    v_extra["extra_field"] = True
    variants.append(("extra_field", v_extra))

    v_date = deepcopy(base)
    v_date["as_of"] = "2026-12-10"
    variants.append(("wrong_as_of", v_date))

    v_wh = deepcopy(base)
    v_wh["warehouse"] = "LOC-WARE-999"
    variants.append(("wrong_warehouse", v_wh))

    v_order = deepcopy(base)
    v_order["reference"]["add"] = list(reversed(v_order["reference"]["add"]))
    variants.append(("reordered_ids", v_order))

    v_id = deepcopy(base)
    v_id["alternative"]["drop"][0] = "00000000-0000-0000-0000-000000000000"
    variants.append(("altered_id", v_id))

    v_type = deepcopy(base)
    v_type["reference"]["drop"] = "not-a-list"
    variants.append(("wrong_nested_type", v_type))

    return variants


class TestLotReplayStandalone(unittest.TestCase):
    def test_selection_asset_exists_and_matches_canonical_hash(self) -> None:
        self.assertTrue(SELECTION_PATH.is_file(), f"Missing {SELECTION_PATH}")
        sel = _load_selection()
        self.assertEqual(_canonical_sha256(sel), EXPECTED_SELECTION_SHA256)

    def test_rejects_empty_or_missing_dataset_directory(self) -> None:
        reproduce = _load_reproduce()
        sel = _load_selection()
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                reproduce(Path(tmp), sel)
            with self.assertRaises(ValueError):
                reproduce(Path(tmp) / "does-not-exist", sel)


@unittest.skipUnless(os.environ.get("IS50_DATASET"), "Set IS50_DATASET to official CSV folder to run replay tests")
class TestLotReplayOfficial(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.dataset_dir = Path(os.environ["IS50_DATASET"]).resolve()
        if not cls.dataset_dir.is_dir():
            raise AssertionError(f"IS50_DATASET directory not found: {cls.dataset_dir}")

    def test_reproduce_returns_exact_four_canonical_receipts(self) -> None:
        reproduce = _load_reproduce()
        sel = _load_selection()
        before_sel = json.dumps(sel, sort_keys=True)

        result = reproduce(self.dataset_dir, sel)

        self.assertEqual(json.dumps(sel, sort_keys=True), before_sel, "reproduce() must not mutate selection")
        self.assertIsInstance(result, dict)
        self.assertEqual(set(result.keys()), set(EXPECTED_KEYS))

        for key in EXPECTED_KEYS:
            rec = result[key]
            self.assertEqual(_canonical_sha256(rec), EXPECTED_RECEIPT_SHA256[key], f"Hash mismatch for {key}")
            self.assertEqual(rec["mode"], "simulation")
            self.assertEqual(rec["baseline_count"], 82)
            self.assertEqual(rec["reference"]["count"], 89)
            self.assertEqual(rec["reference"]["retained"], 75)
            self.assertEqual(rec["alternative"]["count"], 89)
            self.assertEqual(rec["alternative"]["retained"], 77)
            self.assertEqual(rec["alternative"]["overdue"], 11)
            expected_affected = 67 if key.startswith("strict_") else 71
            self.assertEqual(rec["alternative"]["affected"], expected_affected)

    def test_refresh_cannot_change_the_selection_between_validation_and_allocation(self):
        reproduce = _load_reproduce()
        sel = _load_selection()
        read = Path.read_bytes
        opened = []

        def refresh(path):
            if not opened:
                sel["alternative"]["add"].pop()
            opened.append(path.name)
            return read(path)

        with patch.object(Path, "read_bytes", refresh):
            result = reproduce(self.dataset_dir, sel)
        self.assertCountEqual(opened, REQUIRED_CSVS)
        self.assertEqual({k: _canonical_sha256(v) for k, v in result.items()}, EXPECTED_RECEIPT_SHA256)
        with self.assertRaises(ValueError):
            reproduce(self.dataset_dir, sel)

    def test_counterproof_tampered_stock_csv_is_rejected(self) -> None:
        reproduce = _load_reproduce()
        sel = _load_selection()
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            for fn in REQUIRED_CSVS:
                shutil.copy2(self.dataset_dir / fn, tdir / fn)
            inv_path = tdir / "productInventory.csv"
            raw = inv_path.read_bytes()
            # Preserve the byte length and total SKU quantity while switching one unit across expiry dates.
            new_lot = b"258f96f8-0007-4008-9ec4-00623a2778ea,LOC-WARE-001,PART004,"
            old_lot = b"7c6c1fec-05e8-4c04-864c-c1be8d6d942e,LOC-WARE-001,PART004,"
            changed = raw.replace(new_lot + b"50.0,", new_lot + b"49.0,")
            self.assertNotEqual(raw, changed)
            tampered = changed.replace(old_lot + b"93,", old_lot + b"94,")
            self.assertNotEqual(changed, tampered)
            self.assertEqual(len(raw), len(tampered))
            inv_path.write_bytes(tampered)
            with self.assertRaises(ValueError):
                reproduce(tdir, sel)

    def test_counterproof_missing_csv_is_rejected(self) -> None:
        reproduce = _load_reproduce()
        sel = _load_selection()
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            for fn in REQUIRED_CSVS:
                if fn != "BOM.csv":
                    shutil.copy2(self.dataset_dir / fn, tdir / fn)
            with self.assertRaises(ValueError):
                reproduce(tdir, sel)

    def test_counterproof_invalid_selection_variants_rejected(self) -> None:
        reproduce = _load_reproduce()
        sel = _load_selection()
        for label, bad_sel in _invalid_selection_variants(sel):
            with self.subTest(label):
                with self.assertRaises(ValueError):
                    reproduce(self.dataset_dir, bad_sel)


if __name__ == "__main__":
    unittest.main(verbosity=2)
