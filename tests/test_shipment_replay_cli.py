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


class ShipmentReplayCliSnapshotTests(unittest.TestCase):
    def setUp(self):
        self.snap_src = load_snapshot_path_or_skip(self)
        self.snap_text = self.snap_src.read_text(encoding="utf-8")
        self.expected_json = json.dumps(json.loads(STRESS_PATH.read_text(encoding="utf-8")), indent=2) + "\n"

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
                if ln.split() == ["Quantity", "Expiry", "Held", "Conditional", "FEFO"]:
                    header_idx = i
                    break
            self.assertIsNotNone(header_idx, f"missing expected summary header in:\n{proc_stdin.stdout}")

            row_tokens = [ln.split() for ln in lines[header_idx + 1 : header_idx + 6]]
            self.assertEqual(row_tokens, EXPECTED_ROWS, f"summary rows mismatch:\n{proc_stdin.stdout}")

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
