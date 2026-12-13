"""Independent CLI contract tests for scripts.compare_promises (IS50-COMANDO-0348).

Runs the CLI via subprocess from the repository root using Python stdlib only.
Zero dependency on coordination folders. Uses optional IS50_DATASET for tests
requiring the four official 90f15b9 CSV files and skips them cleanly when unset.
"""

from __future__ import annotations

from copy import deepcopy
import codecs
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

from rushproof import lot_replay, lot_tie

REPO_ROOT = Path(__file__).resolve().parent.parent
SELECTION_PATH = REPO_ROOT / "rushproof" / "lot_selection.json"
REQUIRED_CSVS = (
    "salesOrders.csv",
    "salesOrderLines.csv",
    "BOM.csv",
    "productInventory.csv",
)
EXPECTED_JSON_KEYS = {"mode", "shipment", "open_orders", "replay", "tie", "sha256"}
UUID_RE = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.IGNORECASE)
FORBIDDEN_DEFAULT_IDS = (
    "PART006",
    "4a296906",
    "ff7cdb7c",
    "7520547d",
    "f0e4c4df",
    "0f7e0390",
)
RECOVERY_HINTS = (
    "copy",
    "place",
    "provide",
    "restore",
    "download",
    "add",
    "include",
    "check",
    "point",
    "pass",
    "supply",
    "ensure",
    "directory",
    "folder",
    "dataset",
    "official",
)


def _canonical_sha256(obj: dict) -> str:
    raw = json.dumps(
        obj,
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _rehash(receipt: dict) -> dict:
    updated = deepcopy(receipt)
    body = {k: v for k, v in updated.items() if k != "sha256"}
    updated["sha256"] = _canonical_sha256(body)
    return updated


def _parse_strict_json(raw: str) -> dict:
    def _no_duplicate_keys(pairs: list[tuple[str, object]]) -> dict:
        out: dict = {}
        for key, value in pairs:
            if key in out:
                raise ValueError(f"duplicate JSON key: {key!r}")
            out[key] = value
        return out

    def _no_nonfinite(token: str) -> None:
        raise ValueError(f"non-finite JSON constant: {token!r}")

    parsed = json.loads(raw, object_pairs_hook=_no_duplicate_keys, parse_constant=_no_nonfinite)
    if type(parsed) is not dict:
        raise ValueError(f"expected JSON object, got {type(parsed).__name__}")
    return parsed


def _run_cli(*args: str, cwd: Path = REPO_ROOT) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-B", "-m", "scripts.compare_promises", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        timeout=60,
    )


def _official_dataset_dir() -> Path | None:
    raw = os.environ.get("IS50_DATASET", "").strip()
    if not raw:
        return None
    return Path(raw)


def _load_selection() -> dict:
    return json.loads(SELECTION_PATH.read_text(encoding="utf-8"))


def _copy_official_csvs(src: Path, dst: Path, *, omit: tuple[str, ...] = ()) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for name in REQUIRED_CSVS:
        if name in omit:
            continue
        shutil.copy2(src / name, dst / name)


class _CliAssertionsMixin:
    def assert_cli_error(
        self,
        proc: subprocess.CompletedProcess[str],
        *,
        forbidden_substrings: tuple[str, ...] = (),
    ) -> None:
        self.assertEqual(proc.returncode, 2, f"expected exit 2, got {proc.returncode}; stderr={proc.stderr!r}")
        self.assertEqual(proc.stdout, "", f"expected empty stdout on error, got {proc.stdout!r}")
        stderr = proc.stderr.strip()
        self.assertTrue(stderr, "expected short English error message on stderr")
        self.assertNotIn("Traceback", stderr)
        self.assertNotIn('File "', stderr)
        self.assertLessEqual(len(stderr.splitlines()), 6, f"stderr should be concise, got: {stderr!r}")
        for forbidden in forbidden_substrings:
            self.assertNotIn(forbidden, stderr, f"stderr leaked forbidden content {forbidden!r}")


class TestComparePromisesCliErrors(_CliAssertionsMixin, unittest.TestCase):
    """CLI error-handling tests that run without IS50_DATASET."""

    def test_missing_dataset_directory_returns_exit_2_without_traceback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing_dir = Path(tmp) / "missing dataset dir"
            proc = _run_cli(str(missing_dir))
            self.assert_cli_error(proc)

    def test_missing_official_csv_names_file_and_recovery_action(self) -> None:
        sentinel = "SENTINEL_DUMMY_CSV_CONTENT_847291"
        for missing_name in REQUIRED_CSVS:
            with self.subTest(missing=missing_name):
                with tempfile.TemporaryDirectory() as tmp:
                    ds = Path(tmp) / "partial dataset"
                    ds.mkdir()
                    for name in REQUIRED_CSVS:
                        if name != missing_name:
                            (ds / name).write_text(f"col\n{sentinel}\n", encoding="utf-8")
                    proc = _run_cli(str(ds))
                    self.assert_cli_error(proc, forbidden_substrings=(sentinel,))
                    self.assertIn(
                        missing_name,
                        proc.stderr,
                        f"stderr must name missing CSV {missing_name!r}, got {proc.stderr!r}",
                    )
                    lower_err = proc.stderr.lower()
                    self.assertTrue(
                        any(hint in lower_err for hint in RECOVERY_HINTS),
                        f"stderr must include a recovery action for {missing_name!r}, got {proc.stderr!r}",
                    )

    def test_corrupted_csv_fails_closed_without_echoing_file_contents(self) -> None:
        sentinel = "SENTINEL_CORRUPT_CSV_SECRET_339102"
        with tempfile.TemporaryDirectory() as tmp:
            ds = Path(tmp) / "corrupt dataset"
            ds.mkdir()
            for name in REQUIRED_CSVS:
                (ds / name).write_text(f"ID,Value\n1,{sentinel}\n", encoding="utf-8")
            proc = _run_cli(str(ds))
            self.assert_cli_error(proc, forbidden_substrings=(sentinel,))

    def test_invalid_and_mutually_exclusive_cli_flags(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ds = Path(tmp) / "empty dir"
            ds.mkdir()
            receipt_file = Path(tmp) / "receipt.json"
            receipt_file.write_text("{}", encoding="utf-8")
            cases = [
                ("no_args", []),
                ("unknown_flag", [str(ds), "--not-a-real-flag"]),
                ("json_and_example", [str(ds), "--json", "--example"]),
                ("json_and_verify", [str(ds), "--json", "--verify", str(receipt_file)]),
                ("example_and_verify", [str(ds), "--example", "--verify", str(receipt_file)]),
            ]
            for label, args in cases:
                with self.subTest(case=label):
                    proc = _run_cli(*args)
                    self.assert_cli_error(proc)

    def test_verify_missing_directory_and_malformed_json_fail_closed_without_echo(self) -> None:
        sentinel = "SENTINEL_BAD_VERIFY_BODY_551298"
        with tempfile.TemporaryDirectory() as tmp:
            ds = Path(tmp) / "dataset"
            ds.mkdir()
            missing_file = Path(tmp) / "does not exist.json"
            bad_file = Path(tmp) / "malformed receipt.json"
            bad_file.write_text(f"{{not valid json: {sentinel}", encoding="utf-8")

            for label, target in (
                ("missing_file", missing_file),
                ("directory_as_file", ds),
                ("malformed_json", bad_file),
            ):
                with self.subTest(case=label):
                    proc = _run_cli(str(ds), "--verify", str(target))
                    self.assert_cli_error(proc, forbidden_substrings=(sentinel,))


class TestComparePromisesCliOfficialDataset(_CliAssertionsMixin, unittest.TestCase):
    """End-to-end CLI contract tests against the four official 90f15b9 CSVs."""

    def _require_dataset(self) -> Path:
        ds = _official_dataset_dir()
        if ds is None:
            self.skipTest("IS50_DATASET not set")
        if not ds.is_dir():
            self.skipTest(f"IS50_DATASET directory not found: {ds}")
        return ds

    def test_default_output_is_concise_english_without_ids_and_writes_no_files(self) -> None:
        ds = self._require_dataset()
        with tempfile.TemporaryDirectory() as tmp:
            work_ds = Path(tmp) / "dataset"
            _copy_official_csvs(ds, work_ds)
            before_ds = sorted(p.name for p in work_ds.iterdir())
            before_repo = sorted(p.name for p in REPO_ROOT.iterdir())

            proc = _run_cli(str(work_ds))
            self.assertEqual(proc.returncode, 0, f"stderr={proc.stderr!r}")
            self.assertEqual(proc.stderr, "")
            self.assertEqual(sorted(p.name for p in work_ds.iterdir()), before_ds)
            self.assertEqual(sorted(p.name for p in REPO_ROOT.iterdir()), before_repo)

            out = proc.stdout.strip()
            words = out.split()
            self.assertGreater(len(words), 0)
            self.assertLessEqual(len(words), 100, f"default output exceeded 100 words ({len(words)}): {out!r}")

            for token in ("146", "82", "89", "75", "77", "182", "180", "79.98", "CSV", "11", "19", "--example"):
                self.assertIn(token, out, f"missing required token {token!r} in default output: {out!r}")
            lower_out = out.lower()
            for phrase in ("simulation", "strict", "inclusive", "no shipment"):
                self.assertIn(phrase, lower_out, f"missing required phrase {phrase!r} in default output: {out!r}")

            self.assertIsNone(UUID_RE.search(out), f"default output must not contain UUIDs: {out!r}")
            for forbidden_id in FORBIDDEN_DEFAULT_IDS:
                self.assertNotIn(forbidden_id, out, f"default output must omit ID {forbidden_id!r}: {out!r}")

    def test_example_output_contains_expected_ids_and_times(self) -> None:
        ds = self._require_dataset()
        proc = _run_cli(str(ds), "--example")
        self.assertEqual(proc.returncode, 0, f"stderr={proc.stderr!r}")
        self.assertEqual(proc.stderr, "")
        for token in ("PART006", "4a296906", "ff7cdb7c", "12:48", "12:46", "7520547d", "f0e4c4df"):
            self.assertIn(token, proc.stdout, f"missing {token!r} in --example output: {proc.stdout!r}")

    def test_json_output_matches_exact_contract_and_is_deterministic(self) -> None:
        ds = self._require_dataset()
        proc_a = _run_cli(str(ds), "--json")
        proc_b = _run_cli(str(ds), "--json")
        self.assertEqual(proc_a.returncode, 0, f"stderr={proc_a.stderr!r}")
        self.assertEqual(proc_b.returncode, 0, f"stderr={proc_b.stderr!r}")
        self.assertEqual(proc_a.stderr, "")
        self.assertEqual(proc_b.stderr, "")
        self.assertEqual(proc_a.stdout, proc_b.stdout)

        payload = _parse_strict_json(proc_a.stdout)
        self.assertEqual(set(payload.keys()), EXPECTED_JSON_KEYS)
        self.assertEqual(payload["mode"], "simulation")
        self.assertIs(type(payload["shipment"]), bool)
        self.assertFalse(payload["shipment"])
        self.assertIs(type(payload["open_orders"]), int)
        self.assertEqual(payload["open_orders"], 146)

        selection = _load_selection()
        expected_replay = lot_replay.reproduce(ds, selection)
        expected_tie = lot_tie.build(ds, selection)
        self.assertEqual(payload["replay"], expected_replay)
        self.assertEqual(payload["tie"], expected_tie)

        expected_sha = _canonical_sha256({k: v for k, v in payload.items() if k != "sha256"})
        self.assertEqual(payload["sha256"], expected_sha)

    def test_spaced_and_unicode_paths_work_across_default_example_json_and_verify(self) -> None:
        ds = self._require_dataset()
        with tempfile.TemporaryDirectory() as tmp:
            spaced_ds = Path(tmp) / "holiday rush ç" / "official csvs 90f15b9"
            _copy_official_csvs(ds, spaced_ds)
            proof_dir = Path(tmp) / "proof output ã"
            proof_dir.mkdir(parents=True, exist_ok=True)
            receipt_path = proof_dir / "compare promises receipt.json"

            p_def = _run_cli(str(spaced_ds))
            self.assertEqual(p_def.returncode, 0, f"stderr={p_def.stderr!r}")
            self.assertEqual(p_def.stderr, "")

            p_ex = _run_cli(str(spaced_ds), "--example")
            self.assertEqual(p_ex.returncode, 0, f"stderr={p_ex.stderr!r}")
            self.assertEqual(p_ex.stderr, "")
            self.assertIn("PART006", p_ex.stdout)

            p_json = _run_cli(str(spaced_ds), "--json")
            self.assertEqual(p_json.returncode, 0, f"stderr={p_json.stderr!r}")
            self.assertEqual(p_json.stderr, "")
            receipt_path.write_text(p_json.stdout, encoding="utf-8")

            p_ver = _run_cli(str(spaced_ds), "--verify", str(receipt_path))
            self.assertEqual(p_ver.returncode, 0, f"stderr={p_ver.stderr!r}")
            self.assertEqual(p_ver.stderr, "")
            self.assertIn("Verified", p_ver.stdout)

    def test_redirected_receipts_keep_the_same_content_across_encodings(self) -> None:
        ds = self._require_dataset()
        result = _run_cli(str(ds), "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        forged = _parse_strict_json(result.stdout)
        forged["shipment"] = 0
        counterfeit = json.dumps(_rehash(forged), ensure_ascii=False)
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "redirected receipt.json"
            for enc, prefix in (("utf-8", codecs.BOM_UTF8), ("utf-16-le", codecs.BOM_UTF16_LE)):
                with self.subTest(encoding=enc):
                    target.write_bytes(prefix + result.stdout.encode(enc))
                    verified = _run_cli(str(ds), "--verify", str(target))
                    self.assertEqual(verified.returncode, 0, verified.stderr)
                    self.assertIn("Verified", verified.stdout)
                    target.write_bytes(prefix + counterfeit.encode(enc))
                    self.assert_cli_error(_run_cli(str(ds), "--verify", str(target)))

    def test_verify_rejects_duplicates_nonfinite_swapped_types_and_tampering(self) -> None:
        ds = self._require_dataset()
        p_json = _run_cli(str(ds), "--json")
        self.assertEqual(p_json.returncode, 0, f"stderr={p_json.stderr!r}")
        valid_raw = p_json.stdout
        valid = _parse_strict_json(valid_raw)

        # Build forged variants with recalculated sha256 to prove reconstruction-based verification.
        def _mut_mode() -> dict:
            d = deepcopy(valid)
            d["mode"] = "live"
            return _rehash(d)

        def _mut_shipment_true() -> dict:
            d = deepcopy(valid)
            d["shipment"] = True
            return _rehash(d)

        def _mut_shipment_int() -> dict:
            d = deepcopy(valid)
            d["shipment"] = 0
            return _rehash(d)

        def _mut_open_orders_value() -> dict:
            d = deepcopy(valid)
            d["open_orders"] = 131
            return _rehash(d)

        def _mut_open_orders_float() -> dict:
            d = deepcopy(valid)
            d["open_orders"] = 146.0
            return _rehash(d)

        def _mut_open_orders_bool() -> dict:
            d = deepcopy(valid)
            d["open_orders"] = True
            return _rehash(d)

        def _mut_extra_key() -> dict:
            d = deepcopy(valid)
            d["extra"] = 1
            return _rehash(d)

        def _mut_missing_key() -> dict:
            d = deepcopy(valid)
            d.pop("open_orders")
            return _rehash(d)

        def _mut_tie_changed_lots() -> dict:
            d = deepcopy(valid)
            d["tie"]["policies"]["strict"]["changed_lots"] = 18
            d["tie"]["sha256"] = _canonical_sha256({k: v for k, v in d["tie"].items() if k != "sha256"})
            return _rehash(d)

        def _mut_tie_swap_lots() -> dict:
            d = deepcopy(valid)
            item = d["tie"]["policies"]["strict"]["changes"][0]
            item["day_lot"], item["timestamp_lot"] = item["timestamp_lot"], item["day_lot"]
            d["tie"]["sha256"] = _canonical_sha256({k: v for k, v in d["tie"].items() if k != "sha256"})
            return _rehash(d)

        def _mut_tie_qty_bool() -> dict:
            d = deepcopy(valid)
            d["tie"]["policies"]["strict"]["changes"][0]["quantity"] = True
            d["tie"]["sha256"] = _canonical_sha256({k: v for k, v in d["tie"].items() if k != "sha256"})
            return _rehash(d)

        def _mut_tie_orders_float() -> dict:
            d = deepcopy(valid)
            d["tie"]["policies"]["strict"]["orders"] = 89.0
            d["tie"]["sha256"] = _canonical_sha256({k: v for k, v in d["tie"].items() if k != "sha256"})
            return _rehash(d)

        def _mut_replay_source_sha() -> dict:
            d = deepcopy(valid)
            d["replay"]["strict_day_first"]["source_sha256"] = "0" * 64
            return _rehash(d)

        def _mut_bad_sha_no_rehash() -> dict:
            d = deepcopy(valid)
            d["sha256"] = "f" * 64
            return d

        def _inject_constant(const: str) -> str:
            mutated, count = re.subn(r'("open_orders"\s*:\s*)146\b', rf"\g<1>{const}", valid_raw, count=1)
            self.assertEqual(count, 1, f"failed to inject {const} into valid JSON output")
            return mutated

        raw_cases: list[tuple[str, str]] = [
            ("duplicate_top_level_key", '{"mode":"simulation",' + valid_raw.lstrip()[1:]),
            (
                "duplicate_sha256_key",
                valid_raw.rstrip()[:-1] + f',"sha256":"{valid["sha256"]}"}}',
            ),
            ("nonfinite_nan", _inject_constant("NaN")),
            ("nonfinite_infinity", _inject_constant("Infinity")),
            ("nonfinite_neg_infinity", _inject_constant("-Infinity")),
        ]
        dict_cases: list[tuple[str, dict]] = [
            ("mode_live_rehashed", _mut_mode()),
            ("shipment_true_rehashed", _mut_shipment_true()),
            ("shipment_int_rehashed", _mut_shipment_int()),
            ("open_orders_131_rehashed", _mut_open_orders_value()),
            ("open_orders_float_rehashed", _mut_open_orders_float()),
            ("open_orders_bool_rehashed", _mut_open_orders_bool()),
            ("extra_key_rehashed", _mut_extra_key()),
            ("missing_key_rehashed", _mut_missing_key()),
            ("tie_changed_lots_rehashed", _mut_tie_changed_lots()),
            ("tie_swap_lots_rehashed", _mut_tie_swap_lots()),
            ("tie_qty_bool_rehashed", _mut_tie_qty_bool()),
            ("tie_orders_float_rehashed", _mut_tie_orders_float()),
            ("replay_source_sha_rehashed", _mut_replay_source_sha()),
            ("bad_sha_unrehashed", _mut_bad_sha_no_rehash()),
        ]

        with tempfile.TemporaryDirectory() as tmp:
            for label, raw_text in raw_cases:
                with self.subTest(case=label):
                    target = Path(tmp) / f"{label}.json"
                    target.write_text(raw_text, encoding="utf-8")
                    proc = _run_cli(str(ds), "--verify", str(target))
                    self.assert_cli_error(proc)

            for label, payload in dict_cases:
                with self.subTest(case=label):
                    target = Path(tmp) / f"{label}.json"
                    target.write_text(
                        json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")),
                        encoding="utf-8",
                    )
                    proc = _run_cli(str(ds), "--verify", str(target))
                    self.assert_cli_error(proc)

    def test_recovery_after_restoring_missing_csv_and_reject_tampered_csv_copy(self) -> None:
        ds = self._require_dataset()
        with tempfile.TemporaryDirectory() as tmp:
            work_ds = Path(tmp) / "recoverable dataset"
            _copy_official_csvs(ds, work_ds, omit=("productInventory.csv",))

            # Step 1: Missing CSV fails with exit 2 and names the missing file.
            p_fail = _run_cli(str(work_ds))
            self.assert_cli_error(p_fail)
            self.assertIn("productInventory.csv", p_fail.stderr)

            # Step 2: Restoring the missing CSV recovers the CLI cleanly.
            shutil.copy2(ds / "productInventory.csv", work_ds / "productInventory.csv")
            p_ok = _run_cli(str(work_ds))
            self.assertEqual(p_ok.returncode, 0, f"stderr={p_ok.stderr!r}")
            self.assertEqual(p_ok.stderr, "")
            self.assertIn("146", p_ok.stdout)

            # Step 3: Receipt generated on valid copy is rejected if a CSV is later tampered.
            p_json = _run_cli(str(work_ds), "--json")
            self.assertEqual(p_json.returncode, 0, f"stderr={p_json.stderr!r}")
            receipt_path = Path(tmp) / "valid.json"
            receipt_path.write_text(p_json.stdout, encoding="utf-8")

            p_ver_ok = _run_cli(str(work_ds), "--verify", str(receipt_path))
            self.assertEqual(p_ver_ok.returncode, 0, f"stderr={p_ver_ok.stderr!r}")
            self.assertIn("Verified", p_ver_ok.stdout)

            so_path = work_ds / "salesOrders.csv"
            so_path.write_bytes(so_path.read_bytes() + b"\n")
            p_ver_bad = _run_cli(str(work_ds), "--verify", str(receipt_path))
            self.assert_cli_error(p_ver_bad)


if __name__ == "__main__":
    unittest.main()
