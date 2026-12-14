"""Independent contract tests for tools.pick_lock (IS50-SEPARACAO-1134)."""

import copy
import importlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from rushproof.reviewer_build import snapshot_identity
from scripts.serve_triage import ARRIVAL_SNAPSHOT

REPO_ROOT = Path(__file__).resolve().parents[1]
TARGET_ID = "f528eaa3-5b74-48c6-b8cf-bbdc7dc4fd07"

EXPECTED = {
    "strict": {
        "target_id": TARGET_ID,
        "short_plan_sha256": "31fee2fd9ee98157f326a48c24f393ea936a97eca52b24f31b10b3d4882a7c17",
        "flexible_min_expiry": "2027-01-03",
        "locked_min_expiry": "2027-02-16",
        "locked_before": 388,
        "locked_at": 389,
        "locked_plan_sha256": "2937fbdf40dffdf1e18f0883e1cb07e66f2177490f03f3b73e3669260d532645",
    },
    "inclusive": {
        "target_id": TARGET_ID,
        "short_plan_sha256": "3cf636ea04d43ca08796a4fa9fb0d68b0c3de7d7bb500af720f96316d963758c",
        "flexible_min_expiry": "2027-01-02",
        "locked_min_expiry": "2027-02-15",
        "locked_before": 388,
        "locked_at": 389,
        "locked_plan_sha256": "3772ce53ebf1d3dc86df43cffb553135a08876859ef5ac6306e00c845c2e74e0",
    },
}


def _env_paths():
    return os.environ.get("IS50_DATASET", "").strip(), os.environ.get("IS50_JUDGE_SNAPSHOT", "").strip()


@unittest.skipUnless(
    all(_env_paths()),
    "set IS50_DATASET and IS50_JUDGE_SNAPSHOT to run pick_lock contract tests",
)
class PickLockContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        ds_raw, snap_raw = _env_paths()
        cls.dataset_dir = Path(ds_raw).resolve()
        cls.snapshot_path = Path(snap_raw).resolve()
        if not cls.dataset_dir.is_dir():
            raise AssertionError(f"IS50_DATASET directory not found: {cls.dataset_dir}")
        if not cls.snapshot_path.is_file():
            raise AssertionError(f"IS50_JUDGE_SNAPSHOT file not found: {cls.snapshot_path}")
        cls.snapshot = json.loads(cls.snapshot_path.read_text(encoding="utf-8"))
        if snapshot_identity(cls.snapshot) != ARRIVAL_SNAPSHOT:
            raise AssertionError("IS50_JUDGE_SNAPSHOT does not match ARRIVAL_SNAPSHOT")

    def _import_tool(self):
        return importlib.import_module("tools.pick_lock")

    def _run_cli(self, snapshot_path, dataset_dir, *, cwd=None):
        env = os.environ.copy()
        py_path = str(REPO_ROOT)
        if env.get("PYTHONPATH"):
            py_path = py_path + os.pathsep + env["PYTHONPATH"]
        env["PYTHONPATH"] = py_path
        return subprocess.run(
            [
                sys.executable,
                "-m",
                "tools.pick_lock",
                "--snapshot",
                str(snapshot_path),
                "--dataset",
                str(dataset_dir),
            ],
            cwd=str(cwd or REPO_ROOT),
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_replay_contract_exact_thresholds_counts_hashes_and_no_mutation(self):
        mod = self._import_tool()
        snap_copy = copy.deepcopy(self.snapshot)
        snap_before = copy.deepcopy(snap_copy)

        result = mod.replay(snap_copy, self.dataset_dir)

        self.assertEqual(snap_copy, snap_before)
        self.assertEqual(snapshot_identity(snap_copy), ARRIVAL_SNAPSHOT)

        self.assertIsInstance(result, dict)
        self.assertIs(result.get("simulation"), True)
        self.assertIs(result.get("expiry_confirmed"), False)

        results = result.get("results")
        self.assertIsInstance(results, dict)
        for policy, exp in EXPECTED.items():
            with self.subTest(policy=policy):
                self.assertIn(policy, results)
                pol = results[policy]
                self.assertEqual(pol.get("target_id"), exp["target_id"])
                self.assertEqual(pol.get("short_plan_sha256"), exp["short_plan_sha256"])
                self.assertEqual(pol.get("flexible_min_expiry"), exp["flexible_min_expiry"])
                self.assertEqual(pol.get("locked_min_expiry"), exp["locked_min_expiry"])
                self.assertIs(type(pol.get("locked_before")), int)
                self.assertIs(type(pol.get("locked_at")), int)
                self.assertEqual(pol.get("locked_before"), exp["locked_before"])
                self.assertEqual(pol.get("locked_at"), exp["locked_at"])
                self.assertEqual(pol.get("locked_plan_sha256"), exp["locked_plan_sha256"])

    def test_one_exchange_preserves_every_other_pick_before_packing(self):
        results = self._import_tool().replay(self.snapshot, self.dataset_dir)["results"]
        for policy, digest in {
            "strict": "8ee517e5bbe60d29be5244828074ad1a636990299bd6f4e9d1544dcae66f063f",
            "inclusive": "cd0b3e15fe885f1bc5006d634b2b82aee6aed02ebbc5e1ed99c501eae279fcf9",
        }.items():
            with self.subTest(policy=policy):
                result = results[policy]
                self.assertEqual(len(set(result["flexible_changed_ids"])), 7)
                swap = result["one_swap"]
                self.assertEqual(swap["complete"], 389)
                self.assertEqual(swap["plan_sha256"], digest)
                donor = swap["donor_id"]
                self.assertEqual(swap["donor_ship_by"], "2026-12-12")
                self.assertIn(donor, result["flexible_changed_ids"])
                changes = swap["changes"]
                self.assertEqual({row["order_id"] for row in changes}, {donor, TARGET_ID})
                self.assertEqual(len(changes), 6)
                delta = {(row["order_id"], row["lot_id"]): row["quantity"] for row in changes}
                self.assertEqual(delta[donor, swap["extra_lot_id"]], 1)
                self.assertEqual(delta[donor, swap["old_lot_id"]], -1)
                self.assertEqual(delta[TARGET_ID, swap["old_lot_id"]], 1)
                self.assertEqual(sum(n for (oid, _), n in delta.items() if oid == TARGET_ID), 4)
                self.assertEqual({row["order_id"] for row in result["locked_new_lines"]}, {TARGET_ID})

    def test_cli_matches_replay_json_and_writes_no_files(self):
        mod = self._import_tool()
        expected = mod.replay(copy.deepcopy(self.snapshot), self.dataset_dir)

        with tempfile.TemporaryDirectory() as tmp:
            proc = self._run_cli(self.snapshot_path, self.dataset_dir, cwd=tmp)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(proc.stderr.strip(), "")
            self.assertEqual(list(Path(tmp).iterdir()), [])
            parsed = json.loads(proc.stdout)
            self.assertEqual(parsed, expected)

    def test_refuses_tampered_snapshot_or_divergent_dataset_without_partial_output(self):
        mod = self._import_tool()

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)

            # 1. Tampered snapshot
            bad_snap = copy.deepcopy(self.snapshot)
            bad_snap["lots"][0]["quantity"] += 1
            bad_snap_path = tmp_path / "bad_snapshot.json"
            bad_snap_path.write_text(json.dumps(bad_snap), encoding="utf-8")

            with self.subTest(case="replay_tampered_snapshot"):
                with self.assertRaises(ValueError):
                    mod.replay(bad_snap, self.dataset_dir)

            with self.subTest(case="cli_tampered_snapshot"):
                proc = self._run_cli(bad_snap_path, self.dataset_dir)
                self.assertNotEqual(proc.returncode, 0)
                self.assertEqual(proc.stdout, "")
                self.assertTrue(proc.stderr.strip())

            # 2. Missing snapshot / missing dataset
            missing_snap = tmp_path / "missing_snapshot.json"
            missing_ds = tmp_path / "missing_dataset"

            with self.subTest(case="replay_missing_dataset"):
                with self.assertRaises(ValueError):
                    mod.replay(copy.deepcopy(self.snapshot), missing_ds)

            with self.subTest(case="cli_missing_snapshot"):
                proc = self._run_cli(missing_snap, self.dataset_dir)
                self.assertNotEqual(proc.returncode, 0)
                self.assertEqual(proc.stdout, "")
                self.assertTrue(proc.stderr.strip())

            with self.subTest(case="cli_missing_dataset"):
                proc = self._run_cli(self.snapshot_path, missing_ds)
                self.assertNotEqual(proc.returncode, 0)
                self.assertEqual(proc.stdout, "")
                self.assertTrue(proc.stderr.strip())

            # 3. Divergent dataset CSV copy
            bad_ds = tmp_path / "bad_dataset"
            shutil.copytree(self.dataset_dir, bad_ds)
            ship_csv = bad_ds / "supplyShipments.csv"
            ship_csv.write_bytes(ship_csv.read_bytes() + b"\n")
            with self.subTest(case="replay_divergent_dataset"):
                with self.assertRaises(ValueError):
                    mod.replay(copy.deepcopy(self.snapshot), bad_ds)

            with self.subTest(case="cli_divergent_dataset"):
                proc = self._run_cli(self.snapshot_path, bad_ds)
                self.assertNotEqual(proc.returncode, 0)
                self.assertEqual(proc.stdout, "")
                self.assertTrue(proc.stderr.strip())


if __name__ == "__main__":
    unittest.main()
