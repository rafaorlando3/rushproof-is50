"""Independent portable contract tests for rushproof.lot_tie (IS50-DESEMPATE-0333).

Zero dependency on coordination folders. Uses rushproof/lot_selection.json from
the checkout and optional official CSVs from IS50_DATASET (cleanly skipped when
IS50_DATASET is unset).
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

REQUIRED_CSVS = (
    "salesOrders.csv",
    "salesOrderLines.csv",
    "BOM.csv",
    "productInventory.csv",
)

EXPECTED_TOP_KEYS = frozenset({"mode", "value_source", "policies", "sha256"})
EXPECTED_POLICY_KEYS = frozenset({
    "orders",
    "retained",
    "changed_orders",
    "changed_lots",
    "changes",
    "day_source_sha256",
    "timestamp_source_sha256",
})
EXPECTED_ITEM_KEYS = frozenset({
    "order_id",
    "sku",
    "quantity",
    "day_lot",
    "day_expiry",
    "timestamp_lot",
    "timestamp_expiry",
})

DAY_LOT = "4a296906-5ded-4741-a11e-22ee9936ac39"
DAY_EXPIRY = "2027-01-10 12:48:00"
TS_LOT = "ff7cdb7c-2da2-42eb-978b-c5a4f0ccee74"
TS_EXPIRY = "2027-01-10 12:46:00"


def _canonical_sha256(obj) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _reseal(receipt: dict) -> dict:
    out = deepcopy(receipt)
    payload = {k: v for k, v in out.items() if k != "sha256"}
    out["sha256"] = _canonical_sha256(payload)
    return out


def _load_lot_tie():
    return importlib.import_module("rushproof.lot_tie")


def _load_selection() -> dict:
    return json.loads(SELECTION_PATH.read_text(encoding="utf-8"))


class TestLotTieStandalone(unittest.TestCase):
    def test_build_and_verify_reject_missing_directory(self) -> None:
        mod = _load_lot_tie()
        sel = _load_selection()
        with tempfile.TemporaryDirectory() as tmp:
            empty = Path(tmp)
            with self.assertRaises(ValueError):
                mod.build(empty, sel)
            with self.assertRaises(ValueError):
                mod.build(empty / "missing", sel)
            with self.assertRaises(ValueError):
                mod.verify(empty, sel, {})

    def test_verify_rejects_non_dict_receipt(self) -> None:
        mod = _load_lot_tie()
        sel = _load_selection()
        with tempfile.TemporaryDirectory() as tmp:
            for bad in (None, [], "receipt", 123):
                with self.subTest(bad=type(bad).__name__), self.assertRaises(ValueError):
                    mod.verify(Path(tmp), sel, bad)


@unittest.skipUnless(os.environ.get("IS50_DATASET"), "Set IS50_DATASET to official CSV folder to run lot_tie tests")
class TestLotTieOfficial(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.dataset_dir = Path(os.environ["IS50_DATASET"]).resolve()
        if not cls.dataset_dir.is_dir():
            raise AssertionError(f"IS50_DATASET directory not found: {cls.dataset_dir}")

    def test_build_and_verify_exact_contract_and_replay_hashes(self) -> None:
        mod = _load_lot_tie()
        lot_replay = importlib.import_module("rushproof.lot_replay")
        sel = _load_selection()
        before_sel = json.dumps(sel, sort_keys=True)

        replay = lot_replay.reproduce(self.dataset_dir, sel)
        receipt = mod.build(self.dataset_dir, sel)

        self.assertEqual(json.dumps(sel, sort_keys=True), before_sel, "build() must not mutate selection")
        self.assertIsInstance(receipt, dict)
        self.assertEqual(set(receipt.keys()), EXPECTED_TOP_KEYS)
        self.assertEqual(receipt["mode"], "simulation")
        self.assertEqual(receipt["value_source"], "salesOrders.csv")

        expected_sha = _canonical_sha256({k: v for k, v in receipt.items() if k != "sha256"})
        self.assertEqual(receipt["sha256"], expected_sha)

        policies = receipt["policies"]
        self.assertEqual(set(policies.keys()), {"strict", "inclusive"})

        for pol_name in ("strict", "inclusive"):
            with self.subTest(policy=pol_name):
                pol = policies[pol_name]
                self.assertEqual(set(pol.keys()), EXPECTED_POLICY_KEYS)
                for int_field, exp_val in (("orders", 89), ("retained", 77), ("changed_orders", 0), ("changed_lots", 19)):
                    self.assertIs(type(pol[int_field]), int)
                    self.assertEqual(pol[int_field], exp_val)

                # Must match source_sha256 from lot_replay.reproduce
                self.assertEqual(pol["day_source_sha256"], replay[f"{pol_name}_day_first"]["source_sha256"])
                self.assertEqual(pol["timestamp_source_sha256"], replay[f"{pol_name}_timestamp_first"]["source_sha256"])

                changes = pol["changes"]
                self.assertIsInstance(changes, list)
                self.assertEqual(len(changes), 19)
                order_keys = [(item["order_id"], item["sku"]) for item in changes]
                self.assertEqual(order_keys, sorted(order_keys), "changes must be sorted by (order_id, sku)")
                self.assertEqual(len(set(order_keys)), 19, "duplicate (order_id, sku) in changes")

                for item in changes:
                    self.assertEqual(set(item.keys()), EXPECTED_ITEM_KEYS)
                    self.assertEqual(item["sku"], "PART006")
                    self.assertIs(type(item["quantity"]), int)
                    self.assertEqual(item["quantity"], 1)
                    self.assertEqual(item["day_lot"], DAY_LOT)
                    self.assertEqual(item["day_expiry"], DAY_EXPIRY)
                    self.assertEqual(item["timestamp_lot"], TS_LOT)
                    self.assertEqual(item["timestamp_expiry"], TS_EXPIRY)

        # verify() returns strict True and does not mutate receipt
        before_rec = json.dumps(receipt, sort_keys=True)
        self.assertIs(mod.verify(self.dataset_dir, sel, receipt), True)
        self.assertEqual(json.dumps(receipt, sort_keys=True), before_rec)

    def test_refresh_during_read_keeps_inputs_at_verification_start(self) -> None:
        mod = _load_lot_tie()
        sel = _load_selection()
        receipt = mod.build(self.dataset_dir, sel)
        read_universe = mod.LR._universe

        def refresh(*args, **kwargs):
            sel["alternative"]["add"].clear()
            receipt["policies"]["strict"]["changes"][0]["day_lot"] = "refresh"
            return read_universe(*args, **kwargs)

        with patch.object(mod.LR, "_universe", side_effect=refresh) as reader:
            self.assertIs(mod.verify(self.dataset_dir, sel, receipt), True)
            reader.assert_called_once()
        with self.assertRaises(ValueError):
            mod.verify(self.dataset_dir, _load_selection(), receipt)

    def test_no_mutable_cache_between_build_calls(self) -> None:
        mod = _load_lot_tie()
        sel = _load_selection()
        r1 = mod.build(self.dataset_dir, sel)
        snap = deepcopy(r1)
        r1["mode"] = "tampered"
        r1["policies"]["strict"]["changes"][0]["quantity"] = 999
        r2 = mod.build(self.dataset_dir, sel)
        self.assertEqual(r2, snap)
        self.assertIs(mod.verify(self.dataset_dir, sel, r2), True)

    def test_verify_rejects_forgery_even_with_recalculated_sha256(self) -> None:
        mod = _load_lot_tie()
        sel = _load_selection()
        valid = mod.build(self.dataset_dir, sel)

        forgeries: list[tuple[str, dict]] = []

        # 1. Raw hash mismatch (not resealed)
        bad_hash = deepcopy(valid)
        bad_hash["sha256"] = "0" * 64
        forgeries.append(("raw_bad_sha256", bad_hash))

        # 2. Wrong mode + resealed
        m_mode = deepcopy(valid)
        m_mode["mode"] = "live"
        forgeries.append(("wrong_mode_resealed", _reseal(m_mode)))

        # 3. Wrong value_source + resealed
        m_vs = deepcopy(valid)
        m_vs["value_source"] = "other.csv"
        forgeries.append(("wrong_value_source_resealed", _reseal(m_vs)))

        # 4. Extra top-level field + resealed
        m_extra = deepcopy(valid)
        m_extra["extra"] = 1
        forgeries.append(("extra_top_key_resealed", _reseal(m_extra)))

        # 5. Missing top-level field + resealed
        m_miss = deepcopy(valid)
        del m_miss["value_source"]
        forgeries.append(("missing_value_source_resealed", _reseal(m_miss)))

        # 6. Tampered replay source_sha256 + resealed
        m_src = deepcopy(valid)
        m_src["policies"]["strict"]["day_source_sha256"] = "f" * 64
        forgeries.append(("bad_day_source_sha_resealed", _reseal(m_src)))

        m_ts_src = deepcopy(valid)
        m_ts_src["policies"]["inclusive"]["timestamp_source_sha256"] = "e" * 64
        forgeries.append(("bad_timestamp_source_sha_resealed", _reseal(m_ts_src)))

        # 7. Ordering contrast: reversed changes list + resealed
        m_order = deepcopy(valid)
        m_order["policies"]["strict"]["changes"] = list(reversed(m_order["policies"]["strict"]["changes"]))
        forgeries.append(("reordered_changes_resealed", _reseal(m_order)))

        # 8. Swapped day_lot and timestamp_lot + resealed
        m_swap = deepcopy(valid)
        c0 = m_swap["policies"]["strict"]["changes"][0]
        c0["day_lot"], c0["timestamp_lot"] = c0["timestamp_lot"], c0["day_lot"]
        forgeries.append(("swapped_lots_resealed", _reseal(m_swap)))

        # 9. Wrong changed_lots count + resealed
        m_cnt = deepcopy(valid)
        m_cnt["policies"]["strict"]["changed_lots"] = 18
        forgeries.append(("wrong_changed_lots_resealed", _reseal(m_cnt)))

        # 10. Bool/float disguised as int + resealed
        m_bool_qty = deepcopy(valid)
        m_bool_qty["policies"]["strict"]["changes"][0]["quantity"] = True
        forgeries.append(("bool_quantity_resealed", _reseal(m_bool_qty)))

        m_bool_zero = deepcopy(valid)
        m_bool_zero["policies"]["strict"]["changed_orders"] = False
        forgeries.append(("bool_changed_orders_resealed", _reseal(m_bool_zero)))

        m_float_qty = deepcopy(valid)
        m_float_qty["policies"]["strict"]["changes"][0]["quantity"] = 1.0
        forgeries.append(("float_quantity_resealed", _reseal(m_float_qty)))

        m_float_ord = deepcopy(valid)
        m_float_ord["policies"]["inclusive"]["orders"] = 89.0
        forgeries.append(("float_orders_resealed", _reseal(m_float_ord)))

        # 11. Extra key inside change item + resealed
        m_item_extra = deepcopy(valid)
        m_item_extra["policies"]["strict"]["changes"][0]["ship"] = "2026-12-11"
        forgeries.append(("extra_item_key_resealed", _reseal(m_item_extra)))

        for label, bad_receipt in forgeries:
            with self.subTest(label):
                with self.assertRaises(ValueError):
                    mod.verify(self.dataset_dir, sel, bad_receipt)

    def test_tampered_csv_rejected_by_build_and_verify(self) -> None:
        mod = _load_lot_tie()
        sel = _load_selection()
        valid = mod.build(self.dataset_dir, sel)
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            for fn in REQUIRED_CSVS:
                shutil.copy2(self.dataset_dir / fn, tdir / fn)
            inv = tdir / "productInventory.csv"
            inv.write_text(inv.read_text(encoding="utf-8") + "\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                mod.build(tdir, sel)
            with self.assertRaises(ValueError):
                mod.verify(tdir, sel, valid)


if __name__ == "__main__":
    unittest.main(verbosity=2)
