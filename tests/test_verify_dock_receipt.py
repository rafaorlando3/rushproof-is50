"""CLI boundary and independent replay of the isolated dock evidence."""
from copy import deepcopy
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from scripts import verify_dock_receipt as cli


class DockInputTests(unittest.TestCase):
    def test_ambiguous_documents(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "input.json"
            for raw in ('{"rows":[{"quantity":1,"quantity":2}]}', '{"gain":NaN}', '[Infinity]', 'null 0'):
                with self.subTest(raw=raw), self.assertRaises(ValueError):
                    path.write_text(raw, encoding="utf-8")
                    cli.read_document(path)

    def test_requires_both_plans_and_no_extra_claims(self):
        for document in ([], {}, {"receipt": {}, "before": []},
                         {"receipt": {}, "before": [], "after": [], "delivered": True}):
            with self.assertRaises(ValueError):
                cli.check_export({}, "deb80f67", document)

    def test_cli_rejects_missing_packet(self):
        with tempfile.TemporaryDirectory() as folder:
            missing = Path(folder) / "absent.json"
            result = self.run_cli(missing, "deb80f67", "--export")
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, "")
            self.assertIn("rejected", result.stderr)
            self.assertFalse(missing.exists())

    @staticmethod
    def run_cli(packet, lead, *args):
        return subprocess.run(
            [sys.executable, "-B", "-m", "scripts.verify_dock_receipt",
             "--packet", str(packet), "--lead", lead, *map(str, args)],
            cwd=Path(__file__).resolve().parents[1], text=True, capture_output=True, timeout=30,
        )

    @unittest.skipUnless(os.environ.get("IS50_DOCK_PACKET"), "Requires the separate historical input")
    def test_fresh_process_export_verify_and_refuse_changes(self):
        packet = Path(os.environ["IS50_DOCK_PACKET"]).resolve()
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "saved comparison.json"
            for lead, expected in [("deb80f67", "5 fewer."), ("10596417", "No reduction.")]:
                export = self.run_cli(packet, lead, "--export")
                self.assertEqual(export.returncode, 0, export.stderr)
                path.write_text(export.stdout, encoding="utf-8")
                check = self.run_cli(packet, lead, "--verify", path)
                self.assertEqual(check.returncode, 0, check.stderr)
                self.assertIn("Simulation only.", check.stdout)
                self.assertIn(expected, check.stdout)
                record = json.loads(export.stdout)
                for key in ("saved", "release_allowed"):
                    bad = deepcopy(record)
                    bad["receipt"][key] = True
                    path.write_text(json.dumps(bad), encoding="utf-8")
                    check = self.run_cli(packet, lead, "--verify", path)
                    self.assertEqual(check.returncode, 1)
                    self.assertEqual(check.stdout, "")
