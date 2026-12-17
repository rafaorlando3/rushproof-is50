"""Portable regression tests for scripts.verify_paired_units wrong/tampered receipt guidance.

Uses the checked-in receipts without requiring a running SCO instance.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
RECEIPTS_DIR = ROOT / "judge-demo" / "receipts"
WRONG_RECEIPTS = (
    "strict.json",
    "inclusive.json",
    "expiry-evidence.json",
)
REQUIRED_STDERR_TOKENS = (
    "Strict",
    "Download the paired-plan receipt (JSON)",
    "rushproof-paired-promises.json",
    "123 of 126 FEFO promises",
    "expiry unconfirmed",
)
SENTINEL = "SENTINEL_DO_NOT_ECHO_1644"


def _run_cli(args: list[str], *, stdin_bytes: bytes | None = None) -> subprocess.CompletedProcess[bytes]:
    env = dict(os.environ)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    return subprocess.run(
        [sys.executable, "-B", "-m", "scripts.verify_paired_units", *args],
        cwd=str(ROOT),
        input=stdin_bytes,
        capture_output=True,
        env=env,
        timeout=30,
        check=False,
    )


class PairedHandoffRefusalTests(unittest.TestCase):
    """Wrong or tampered valid-JSON receipts must exit 1, emit empty stdout, and guide recovery on stderr."""

    def _assert_guided_refusal(self, proc: subprocess.CompletedProcess[bytes], label: str) -> None:
        stdout = proc.stdout.decode("utf-8", errors="replace")
        stderr = proc.stderr.decode("utf-8", errors="replace")
        self.assertEqual(proc.returncode, 1, f"{label}: expected exit 1, got {proc.returncode}; stderr={stderr!r}")
        self.assertEqual(stdout, "", f"{label}: expected empty stdout, got {stdout!r}")
        for token in REQUIRED_STDERR_TOKENS:
            self.assertIn(token, stderr, f"{label}: missing {token!r} in stderr={stderr!r}")
        self.assertNotIn(SENTINEL, stderr, f"{label}: sentinel leaked into stderr={stderr!r}")
        self.assertNotIn("Verified units receipt", stderr, f"{label}: unexpected verification claim in stderr")

    def test_wrong_official_receipts_via_stdin(self) -> None:
        for name in WRONG_RECEIPTS:
            path = RECEIPTS_DIR / name
            self.assertTrue(path.is_file(), f"Missing checked-in receipt {path}")
            raw = path.read_bytes()
            with self.subTest(receipt=name, mode="text"):
                proc = _run_cli(["--paired", "-"], stdin_bytes=raw)
                self._assert_guided_refusal(proc, f"stdin:{name}")
            with self.subTest(receipt=name, mode="json"):
                proc = _run_cli(["--paired", "-", "--json"], stdin_bytes=raw)
                self._assert_guided_refusal(proc, f"stdin-json:{name}")

    def test_wrong_official_receipt_from_path_with_spaces(self) -> None:
        src = RECEIPTS_DIR / "strict.json"
        self.assertTrue(src.is_file(), f"Missing checked-in receipt {src}")
        with tempfile.TemporaryDirectory(prefix="paired handoff space ") as tmpdir:
            spaced_path = Path(tmpdir) / "wrong receipt copy.json"
            shutil.copyfile(src, spaced_path)
            proc = _run_cli(["--paired", str(spaced_path)])
            self._assert_guided_refusal(proc, f"spaced-path:{spaced_path.name}")

    def test_tampered_valid_json_with_sentinel_via_stdin_and_spaced_path(self) -> None:
        paired_path = RECEIPTS_DIR / "paired-promises.json"
        self.assertTrue(paired_path.is_file(), f"Missing checked-in receipt {paired_path}")
        tampered = json.loads(paired_path.read_text(encoding="utf-8"))
        tampered["sentinel_note"] = SENTINEL
        tampered[SENTINEL] = "tampered"
        payload = json.dumps(tampered, sort_keys=True, separators=(",", ":")).encode("utf-8")

        with self.subTest(via="stdin"):
            proc = _run_cli(["--paired", "-"], stdin_bytes=payload)
            self._assert_guided_refusal(proc, "tampered:stdin")

        with self.subTest(via="spaced_path"):
            with tempfile.TemporaryDirectory(prefix="tampered handoff space ") as tmpdir:
                spaced_path = Path(tmpdir) / "tampered paired copy.json"
                spaced_path.write_bytes(payload)
                proc = _run_cli(["--paired", str(spaced_path)])
                self._assert_guided_refusal(proc, "tampered:spaced-path")


    def test_same_totals_changed_lot_split_is_refused(self):
        paired = json.loads((RECEIPTS_DIR / "paired-promises.json").read_bytes())
        alt = paired["alternative"]
        rows = [r for r in alt["allocations"] if r["lot_id"] == paired["receipt"]["id"]]
        donor = next(r for r in rows if r["quantity"] >= 2)
        receiver = next(r for r in rows if r["order_id"] != donor["order_id"])
        before = sum(r["quantity"] for r in rows)
        donor["quantity"] -= 1
        receiver["quantity"] += 1
        self.assertEqual(sum(r["quantity"] for r in rows), before)
        self.assertEqual((alt["orders"], alt["kept_fefo"]), (131, 123))
        self._assert_guided_refusal(_run_cli(["--paired", "-"], stdin_bytes=json.dumps(paired).encode()),
                                    "reassigned unit")

    def test_invalid_download_has_static_recovery(self):
        for payload in (b"", b'{"private":', b'{"a":1,"a":2}', b"x" * (524288 + 1), b"null", bytes([255])):
            with self.subTest(length=len(payload)):
                result = _run_cli(["--paired", "-"], stdin_bytes=payload)
                self._assert_guided_refusal(result, "invalid input")
                if not payload:
                    self.assertIn(b"bundled example", result.stderr)
                    self.assertIn(b"your download", result.stderr)

    def test_recovery_filename_matches_the_judge_download_and_guide(self):
        ui = (ROOT / "judge-demo/index.html").read_text(encoding="utf-8")
        guide = (ROOT / "docs/judge-online.md").read_text(encoding="utf-8")
        self.assertIn('download="rushproof-paired-promises.json"', ui)
        self.assertIn('--paired - < rushproof-paired-promises.json', guide)


if __name__ == "__main__":
    unittest.main(verbosity=2)
