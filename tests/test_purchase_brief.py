"""Independent subprocess contract tests for tools.purchase_followup --brief (IS50-ORIGEM-1049).

Pure Python stdlib unittest. Exercises the CLI via subprocess and IS50_DATASET:
- Projection brief for mixed single-line PO 02f10989 (<= 90 words, Trace + Reconcile, exact SHA-256 of JSON stdout).
- Projection brief for mixed two-SKU PO 00d6f170 (no cross-SKU sum, exact SHA-256).
- Snapshot brief for 2026-12-11 PO 01ac1c54 (Snapshot header, exact SHA-256).
- Clean refusals (missing --order, prefix ID, out-of-scope 11/12 PO, unsupported date) with empty stdout.
- Zero files written by the CLI.
"""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parent.parent
DATASET_ENV = os.environ.get("IS50_DATASET", "").strip()
HAS_DATASET = bool(DATASET_ENV) and Path(DATASET_ENV).is_dir()

PO_MIXED_1 = "02f10989-fe6a-4834-9bd4-5f27ebf747d4"
PO_MIXED_2 = "00d6f170-6db0-4b43-a50e-ccde38843d12"
PO_SNAP_11 = "01ac1c54-93bf-4164-8cdc-500647159ff0"

NO_RESEND = "Do not request a new shipment because of the missing link alone."
RESHIP_RE = re.compile(r"\b(reship|re-ship|reorder|re-order|new shipment|ship again)\b", re.I)


def _run_cli(args: list[str], *, cwd: Path | None = None) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{REPO_ROOT}{os.pathsep}{existing}" if existing else str(REPO_ROOT)
    return subprocess.run(
        [sys.executable, "-m", "tools.purchase_followup", *args],
        cwd=str(cwd or REPO_ROOT),
        env=env,
        capture_output=True,
        check=False,
    )


class PurchaseOutputTests(unittest.TestCase):
    def test_digest_input_has_the_same_bytes_with_crlf_translation(self):
        from tools.purchase_followup import emit

        text = '{"po": "simulated"}\n'
        raw = io.BytesIO()
        with io.TextIOWrapper(raw, encoding="utf-8", newline="\r\n") as stream:
            with contextlib.redirect_stdout(stream):
                emit(text)
            stream.flush()
            self.assertEqual(raw.getvalue(), text.encode("utf-8"))
        with contextlib.redirect_stdout(io.StringIO()) as output:
            emit(text)
        self.assertEqual(output.getvalue(), text)


@unittest.skipUnless(HAS_DATASET, "IS50_DATASET directory not set")
class PurchaseBriefContractTests(unittest.TestCase):
    def _run_pair(self, as_of: str, order_id: str, *, cwd: Path | None = None) -> tuple[bytes, str, dict]:
        base_args = ["--dataset", DATASET_ENV, "--as-of", as_of, "--order", order_id]
        p_json = _run_cli(base_args, cwd=cwd)
        self.assertEqual(p_json.returncode, 0, p_json.stderr.decode("utf-8", "replace"))
        parsed = json.loads(p_json.stdout.decode("utf-8"))

        p_brief = _run_cli([*base_args, "--brief"], cwd=cwd)
        self.assertEqual(p_brief.returncode, 0, p_brief.stderr.decode("utf-8", "replace"))
        self.assertEqual(p_brief.stderr, b"")
        self.assertTrue(p_brief.stdout.endswith(b"\n"), "brief output must end with LF")
        brief_text = p_brief.stdout.decode("utf-8")
        return p_json.stdout, brief_text, parsed

    def assert_no_resend(self, brief):
        # Match each unassigned balance, then reject any extra advice to ship again.
        notices = [line for line in brief.splitlines() if line.strip().startswith("Reconcile ")]
        self.assertTrue(notices)
        for line in notices:
            self.assertTrue(line.endswith(NO_RESEND), line)
        self.assertIsNone(RESHIP_RE.search(brief.replace(NO_RESEND, "")))

    def test_projection_brief_02f10989_contract_digest_word_limit_and_no_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            json_bytes, brief, parsed = self._run_pair("2026-12-25", PO_MIXED_1, cwd=tmp_path)
            self.assertEqual(list(tmp_path.iterdir()), [], "CLI --brief must not write any files")

        self.assertEqual(parsed["orders"][0]["po"], PO_MIXED_1)
        lines = [ln for ln in brief.splitlines() if ln.strip()]
        self.assertGreaterEqual(len(lines), 3)

        # First line: Projection with ISO date; projection mentions 'no new receipts' and 2026-12-11.
        self.assertIn("Projection", lines[0])
        self.assertIn("2026-12-25", lines[0])
        self.assertIn("no new receipts", brief.lower())
        self.assertIn("2026-12-11", brief)

        # Word limit: <= 90 words for 02f10989.
        word_count = len(brief.split())
        self.assertLessEqual(word_count, 90, f"Expected <= 90 words, got {word_count}: {brief!r}")

        # Full PO, supplier, due date, SKU, ordered/received, Trace + full shipment + ETA, Reconcile.
        for token in (
            PO_MIXED_1,
            "SUP-0005",
            "2026-12-15",
            "PART003",
            "300",
            "0",
            "Trace",
            "186",
            "6fe7e02d-6f23-4972-acdf-365fc163ec8a",
            "2026-12-12",
            "Reconcile",
            "114",
        ):
            self.assertIn(token, brief, f"Missing required token {token!r} in brief")
        self.assert_no_resend(brief)

        # Last line: exact 'SHA-256 ' + hex digest of standard JSON stdout bytes.
        expected_digest = hashlib.sha256(json_bytes).hexdigest()
        self.assertEqual(lines[-1], f"SHA-256 {expected_digest}")

    def test_projection_brief_00d6f170_two_skus_not_summed_and_digest(self):
        json_bytes, brief, _ = self._run_pair("2026-12-25", PO_MIXED_2)
        lines = [ln for ln in brief.splitlines() if ln.strip()]
        self.assertIn("Projection", lines[0])
        self.assertIn("2026-12-25", lines[0])
        self.assertIn("no new receipts", brief.lower())
        self.assertIn("2026-12-11", brief)

        for token in (
            PO_MIXED_2,
            "SUP-0004",
            "2026-12-17",
            "PART015",
            "380",
            "Reconcile",
            "PART006",
            "340",
            "Trace",
            "aed439aa-f74d-4526-be27-55d728cde826",
            "2026-12-13",
        ):
            self.assertIn(token, brief, f"Missing required token {token!r} in brief")

        self.assertNotRegex(brief, r"\b720\b", "Must not sum units across different SKUs (380 + 340)")
        self.assert_no_resend(brief)
        expected_digest = hashlib.sha256(json_bytes).hexdigest()
        self.assertEqual(lines[-1], f"SHA-256 {expected_digest}")

    def test_snapshot_brief_2026_12_11_header_and_digest(self):
        json_bytes, brief, _ = self._run_pair("2026-12-11", PO_SNAP_11)
        lines = [ln for ln in brief.splitlines() if ln.strip()]
        self.assertIn("Snapshot", lines[0])
        self.assertNotIn("Projection", lines[0])
        self.assertIn("2026-12-11", lines[0])

        for token in (
            PO_SNAP_11,
            "SUP-0004",
            "PART012",
            "310",
            "PART001",
            "210",
            "PART005",
            "260",
            "Trace",
            "cbe56f78-404e-4c9c-9dae-1df0fc329629",
            "2026-12-08",
        ):
            self.assertIn(token, brief, f"Missing required token {token!r} in brief")

        expected_digest = hashlib.sha256(json_bytes).hexdigest()
        self.assertEqual(lines[-1], f"SHA-256 {expected_digest}")

    def test_brief_refusals_emit_error_and_no_stdout(self):
        bad_cases = [
            ("missing_order", ["--dataset", DATASET_ENV, "--as-of", "2026-12-25", "--brief"]),
            ("prefix_order", ["--dataset", DATASET_ENV, "--as-of", "2026-12-25", "--order", "02f10989", "--brief"]),
            ("out_of_scope_11_12", ["--dataset", DATASET_ENV, "--as-of", "2026-12-11", "--order", PO_MIXED_1, "--brief"]),
            ("unsupported_date", ["--dataset", DATASET_ENV, "--as-of", "2026-12-20", "--order", PO_MIXED_1, "--brief"]),
        ]
        for label, args in bad_cases:
            with self.subTest(case=label):
                p = _run_cli(args)
                self.assertNotEqual(p.returncode, 0, f"{label} should fail")
                self.assertEqual(p.stdout, b"", f"{label} must emit no stdout on error")
                self.assertTrue(p.stderr.decode("utf-8", "replace").strip(), f"{label} must emit readable stderr")


if __name__ == "__main__":
    unittest.main()
