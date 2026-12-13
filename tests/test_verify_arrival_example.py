"""Verify the downloaded simulation with a separate offline process."""
import hashlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "verify_arrival_example.py"
SIZE = 2213


def run(path: str | None) -> subprocess.CompletedProcess[str]:
    cmd = [sys.executable, str(SCRIPT)]
    if path is not None:
        cmd.append(path)
    return subprocess.run(cmd, capture_output=True, text=True, timeout=10)


class VerifyArrivalExample(unittest.TestCase):
    def test_spaced_path_and_synthetic_bytes(self) -> None:
        usage = run(None)
        self.assertEqual(usage.returncode, 2)
        self.assertIn("usage: python3 scripts/verify_arrival_example.py FILE", usage.stderr)
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw) / "holiday rush"
            folder.mkdir()
            missing = folder / "missing example.json"
            target = folder / "other receipt.json"
            cases = [
                (missing, None, 3), (folder, None, 4), (target, b"", 5),
                (target, b"x", 7), (target, b"y" * (SIZE + 1), 6),
                (target, b"z" * SIZE, 8),
            ]
            for path, contents, code in cases:
                with self.subTest(code=code):
                    if contents is not None:
                        path.write_bytes(contents)
                    proc = run(str(path))
                    self.assertEqual(proc.returncode, code)
                    self.assertTrue(proc.stderr)
                    self.assertFalse(proc.stdout)
                    self.assertNotIn(str(path), proc.stderr)
                    self.assertNotIn("yyy", proc.stderr)

    def test_exact_download_and_server_pin(self):
        raw = (SCRIPT.parents[1] / "operator" / "arrival-example.json").read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        self.assertEqual(len(raw), SIZE)
        self.assertIn(f'ARRIVAL_EXAMPLE_SHA256 = "{digest}"',
                      SCRIPT.with_name("serve_triage.py").read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "downloaded proof.json"
            path.write_bytes(raw)
            result = run(str(path))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(digest, result.stdout)
            self.assertIn("hypothetical", result.stdout)
            path.write_bytes(raw.replace(b"76eb37dc", b"76eb37dd"))
            self.assertEqual(run(str(path)).returncode, 8)


if __name__ == "__main__":
    unittest.main()
