"""Independent contract tests for tools.receiving_shortfall (IS50-LIMIAR-1119)."""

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
MISSED_ORDER_ID = "f528eaa3-5b74-48c6-b8cf-bbdc7dc4fd07"

EXPECTED_RESULTS = {
    "strict": {
        "original": {
            "complete": 389,
            "missed": [],
            "plan_sha256": "2338106ec785ffd6e3821e01f9c994136ef95722f5e4b741cb3d680aed998dd4",
        },
        "short": {
            "complete": 388,
            "missed": [MISSED_ORDER_ID],
            "plan_sha256": "31fee2fd9ee98157f326a48c24f393ea936a97eca52b24f31b10b3d4882a7c17",
        },
        "restored": {
            "complete": 389,
            "missed": [],
            "plan_sha256": "c0158794388efadc97810519035bdb5e6b20207b9a768244fb7bacfc9fce897a",
        },
        "whole_min_expiry": "2027-01-05",
        "extra_min_expiry": "2027-01-03",
    },
    "inclusive": {
        "original": {
            "complete": 389,
            "missed": [],
            "plan_sha256": "6a7571f06825e663987c237eb670afda4ac3a6e0f84af43c557d9446ab1c3cc3",
        },
        "short": {
            "complete": 388,
            "missed": [MISSED_ORDER_ID],
            "plan_sha256": "3cf636ea04d43ca08796a4fa9fb0d68b0c3de7d7bb500af720f96316d963758c",
        },
        "restored": {
            "complete": 389,
            "missed": [],
            "plan_sha256": "1a8ea374ecb669768649caf57b838c80e7f21fd63c22078aaf67e22f8b404eb9",
        },
        "whole_min_expiry": "2027-01-04",
        "extra_min_expiry": "2027-01-02",
    },
}


def _env_paths():
    return os.environ.get("IS50_DATASET", "").strip(), os.environ.get("IS50_JUDGE_SNAPSHOT", "").strip()


@unittest.skipUnless(
    all(_env_paths()),
    "set IS50_DATASET and IS50_JUDGE_SNAPSHOT to run receiving_shortfall contract tests",
)
class ReceivingShortfallContractTests(unittest.TestCase):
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
                "tools.receiving_shortfall",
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

    def _import_tool(self):
        return importlib.import_module("tools.receiving_shortfall")

    def test_replay_contract_exact_counts_missed_hashes_thresholds_and_no_mutation(self):
        mod = self._import_tool()
        snap_copy = copy.deepcopy(self.snapshot)
        snap_before = copy.deepcopy(snap_copy)

        result = mod.replay(snap_copy, self.dataset_dir)

        # Must never mutate caller snapshot or alter its identity
        self.assertEqual(snap_copy, snap_before)
        self.assertEqual(snapshot_identity(snap_copy), ARRIVAL_SNAPSHOT)

        self.assertIsInstance(result, dict)
        self.assertIs(result.get("simulation"), True)
        self.assertIs(result.get("expiry_confirmed"), False)

        results = result.get("results")
        self.assertIsInstance(results, dict)
        for policy, expected in EXPECTED_RESULTS.items():
            with self.subTest(policy=policy):
                self.assertIn(policy, results)
                pol = results[policy]
                self.assertEqual(pol.get("whole_min_expiry"), expected["whole_min_expiry"])
                self.assertEqual(pol.get("extra_min_expiry"), expected["extra_min_expiry"])
                for case_name in ("original", "short", "restored"):
                    with self.subTest(case=case_name):
                        got = pol[case_name]
                        exp = expected[case_name]
                        self.assertIs(type(got["complete"]), int)
                        self.assertEqual(got["complete"], exp["complete"])
                        self.assertEqual(got["missed"], exp["missed"])
                        self.assertEqual(got["plan_sha256"], exp["plan_sha256"])

    def test_split_cannot_double_count_the_announced_quantity(self):
        mod = self._import_tool()
        lines = mod._check_lines(mod._plan(), self.dataset_dir)
        split = [("", 260, "2027-02-16"), (":extra", 1, "2027-02-16")]
        with self.assertRaisesRegex(ValueError, "announced quantity"):
            mod._lots(lines, {mod.PARTIAL: split})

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

            # 1. Tampered snapshot (changes snapshot_identity)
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
