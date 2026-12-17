"""Unittest CLI contract suite for tools.replay_shipment_stress via Python subprocess (no Docker).

IS50-GUIA-2036:
- Tests public CLI invocations:
    python3 -m tools.replay_shipment_stress - --summary
    python3 -m tools.replay_shipment_stress "<path with spaces>" --summary
    python3 -m tools.replay_shipment_stress -
    python3 -m tools.replay_shipment_stress "<path with spaces>"
- Snapshot-independent tests always run: missing args, missing file, empty stdin, invalid/incomplete
  JSON, unknown flag — asserting non-zero exit, empty stdout, no Python traceback, and no input echo.
- Snapshot-dependent tests skip explicitly when IS50_JUDGE_SNAPSHOT is unset or missing; when present,
  verify byte-for-byte JSON parity (path with spaces and stdin) and --summary table + caveats.
"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
STRESS_PATH = REPO_ROOT / "judge-demo" / "stress.json"

EXPECTED_ROWS = [
    ["117", "2027-01-13", "131", "131", "126"],
    ["75", "2027-01-13", "131", "131", "126"],
    ["74", "2027-01-13", "130", "130", "126"],
    ["117", "2027-01-12", "125", "128", "125"],
    ["117", "2027-01-11", "122", "124", "123"],
]


def run_cli(args, stdin_text=None):
    return subprocess.run(
        [sys.executable, "-m", "tools.replay_shipment_stress", *args],
        cwd=str(REPO_ROOT),
        input=stdin_text,
        capture_output=True,
        text=True,
        timeout=60,
    )


def load_snapshot_path_or_skip(case: unittest.TestCase) -> Path:
    raw = os.environ.get("IS50_JUDGE_SNAPSHOT", "").strip()
    if not raw:
        case.skipTest("IS50_JUDGE_SNAPSHOT is not set")
    snap = Path(raw)
    if not snap.is_file():
        case.skipTest(f"IS50_JUDGE_SNAPSHOT file not found: {snap}")
    return snap


class ShipmentReplayCliErrorTests(unittest.TestCase):
    def _assert_clean_failure(self, proc, forbidden_tokens=()):
        self.assertNotEqual(proc.returncode, 0, f"expected non-zero exit, got 0 (stdout={proc.stdout!r})")
        self.assertEqual(proc.stdout, "", f"must not emit partial report on stdout: {proc.stdout!r}")
        self.assertTrue(proc.stderr.strip(), "must emit a concise error message on stderr")
        self.assertNotIn("Traceback", proc.stderr, f"must not print raw Python traceback: {proc.stderr!r}")
        combined = proc.stdout + "\n" + proc.stderr
        for token in forbidden_tokens:
            self.assertNotIn(token, combined, f"must not echo untrusted input token {token!r}")

    def test_no_arguments_fails_cleanly_without_traceback(self):
        proc = run_cli([])
        self._assert_clean_failure(proc)

    def test_missing_file_path_with_spaces_fails_cleanly(self):
        with tempfile.TemporaryDirectory(prefix="is50 cli missing ") as tmp:
            missing = Path(tmp) / "no such snapshot.json"
            proc = run_cli([str(missing), "--summary"])
            self._assert_clean_failure(proc)

    def test_empty_stdin_fails_cleanly_in_json_and_summary_modes(self):
        for args in (["-"], ["-", "--summary"]):
            with self.subTest(args=args):
                proc = run_cli(args, stdin_text="")
                self._assert_clean_failure(proc)

    def test_malformed_json_on_stdin_fails_without_echo(self):
        canary = "CANARY_SECRET_TOKEN_98765"
        proc = run_cli(["-", "--summary"], stdin_text=f'{{"broken": "{canary}"')
        self._assert_clean_failure(proc, forbidden_tokens=(canary,))

    def test_incomplete_snapshot_json_on_stdin_and_file_fails_without_echo(self):
        canary = "CANARY_INCOMPLETE_43210"
        payload = json.dumps({"orders": [], "canary": canary})

        proc_stdin = run_cli(["-", "--summary"], stdin_text=payload)
        self._assert_clean_failure(proc_stdin, forbidden_tokens=(canary,))

        with tempfile.TemporaryDirectory(prefix="is50 cli spaces ") as tmp:
            bad_file = Path(tmp) / "incomplete snapshot.json"
            bad_file.write_text(payload, encoding="utf-8")
            proc_file = run_cli([str(bad_file), "--summary"])
            self._assert_clean_failure(proc_file, forbidden_tokens=(canary,))

    def test_non_object_json_array_fails_cleanly_without_echo(self):
        canary = "CANARY_ARRAY_13579"
        proc = run_cli(["-"], stdin_text=json.dumps([canary]))
        self._assert_clean_failure(proc, forbidden_tokens=(canary,))

    def test_unknown_flag_fails_cleanly_without_traceback(self):
        proc = run_cli(["-", "--unknown-option"], stdin_text="{}")
        self._assert_clean_failure(proc)


class ShipmentReplaySummaryTests(unittest.TestCase):
    def test_summary_uses_verified_receipt_fields_and_observed_margins(self):
        from unittest.mock import patch
        from tools import replay_shipment_stress as replay

        strict = replay.load_receipt("strict.json")
        paired = replay.load_receipt("paired-promises.json")
        paired["receipt"].update(quantity=118, expires_on="2027-01-14")
        cases = json.loads(STRESS_PATH.read_text(encoding="utf-8"))["cases"]
        for case in cases:
            case["fefo"] = case["kept"] - 1
        with patch.object(replay, "load_receipt", side_effect=[strict, paired]):
            report = replay.summary({"orders": []}, {"cases": cases})
        self.assertNotIn("does not always beat FEFO", report)
        self.assertIn("118 units", report)
        self.assertIn("2027-01-14", report)


class ShipmentReplayCliSnapshotTests(unittest.TestCase):
    def setUp(self):
        self.snap_src = load_snapshot_path_or_skip(self)
        self.snap_text = self.snap_src.read_text(encoding="utf-8")
        self.expected_json = json.dumps(json.loads(STRESS_PATH.read_text(encoding="utf-8")), indent=2) + "\n"

    def test_changed_scenario_rejects_the_whole_summary(self):
        import contextlib
        import io
        from unittest.mock import patch
        from tools import replay_shipment_stress as replay

        with tempfile.TemporaryDirectory(prefix="replay audit ") as tmp:
            root = Path(tmp)
            shutil.copytree(STRESS_PATH.parent / "receipts", root / "receipts")
            data = json.loads(STRESS_PATH.read_text(encoding="utf-8"))
            # Using conditional recovery here would reverse the Jan 11 result.
            row = data["cases"][-1]
            self.assertLess(row["kept"], row["fefo"])
            self.assertGreater(row["conditional"], row["fefo"])
            row["kept"] = row["conditional"]
            (root / "stress.json").write_text(json.dumps(data), encoding="utf-8")
            stdout, stderr = io.StringIO(), io.StringIO()
            with patch.object(replay, "ROOT", root), contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = replay.main([str(self.snap_src), "--summary"])
            self.assertEqual(code, 1)
            self.assertEqual(stdout.getvalue(), "")
            self.assertIn("rebuilt scenarios differ", stderr.getvalue())

    def test_json_output_byte_for_byte_identical_for_path_with_spaces_and_stdin(self):
        with tempfile.TemporaryDirectory(prefix="is50 snapshot dir ") as tmp:
            spaced_path = Path(tmp) / "sco snapshot copy.json"
            shutil.copy2(self.snap_src, spaced_path)

            proc_path = run_cli([str(spaced_path)])
            self.assertEqual(proc_path.returncode, 0, proc_path.stderr)
            self.assertEqual(proc_path.stderr, "")
            self.assertEqual(proc_path.stdout, self.expected_json)

            proc_stdin = run_cli(["-"], stdin_text=self.snap_text)
            self.assertEqual(proc_stdin.returncode, 0, proc_stdin.stderr)
            self.assertEqual(proc_stdin.stderr, "")
            self.assertEqual(proc_stdin.stdout, proc_path.stdout)

    def test_summary_output_header_five_rows_and_caveats_for_stdin_and_path_with_spaces(self):
        with tempfile.TemporaryDirectory(prefix="is50 summary dir ") as tmp:
            spaced_path = Path(tmp) / "sco snapshot copy.json"
            shutil.copy2(self.snap_src, spaced_path)

            proc_stdin = run_cli(["-", "--summary"], stdin_text=self.snap_text)
            self.assertEqual(proc_stdin.returncode, 0, proc_stdin.stderr)
            self.assertEqual(proc_stdin.stderr, "")

            proc_path = run_cli([str(spaced_path), "--summary"])
            self.assertEqual(proc_path.returncode, 0, proc_path.stderr)
            self.assertEqual(proc_path.stderr, "")
            self.assertEqual(proc_stdin.stdout, proc_path.stdout)

            lines = [ln.strip() for ln in proc_stdin.stdout.splitlines() if ln.strip()]
            header_idx = None
            for i, ln in enumerate(lines):
                if ln.split() == ["Quantity", "Expiry", "Covered", "Conditional", "FEFO", "vs", "FEFO"]:
                    header_idx = i
                    break
            self.assertIsNotNone(header_idx, f"missing expected summary header in:\n{proc_stdin.stdout}")

            row_tokens = [ln.split() for ln in lines[header_idx + 1 : header_idx + 6]]
            self.assertEqual([row[:-1] for row in row_tokens], EXPECTED_ROWS)
            self.assertEqual([row[-1] for row in row_tokens], ["+5", "+5", "+4", "0", "-1"])
            for row in row_tokens:
                self.assertEqual(int(row[-1]), int(row[2]) - int(row[4]))
            self.assertTrue(all(len(line) <= 80 for line in proc_stdin.stdout.splitlines()))
            self.assertIn("117 units", proc_stdin.stdout)
            self.assertIn("2027-01-13", "\n".join(lines[:header_idx]))
            self.assertNotRegex(proc_stdin.stdout.lower(), r"\b(held|hold)\b")
            self.assertIn("Covered minus FEFO", proc_stdin.stdout)
            self.assertIn("FEFO replans around the protected orders", proc_stdin.stdout)
            self.assertIn("does not always beat FEFO", proc_stdin.stdout)
            self.assertIn("match judge-demo/stress.json", proc_stdin.stdout)

            lower = proc_stdin.stdout.lower()
            self.assertIn("part001", lower)
            self.assertIn("strict", lower)
            self.assertIn("21", lower)
            self.assertIn("simulat", lower)
            self.assertTrue(
                "unconfirmed" in lower or "not confirmed" in lower or "hypothetical" in lower,
                f"summary must flag unconfirmed/hypothetical expiry:\n{proc_stdin.stdout}",
            )
            self.assertTrue(
                "availab" in lower or "free" in lower or "depend" in lower or "conditional" in lower,
                f"summary must note availability dependency:\n{proc_stdin.stdout}",
            )


if __name__ == "__main__":
    unittest.main()
