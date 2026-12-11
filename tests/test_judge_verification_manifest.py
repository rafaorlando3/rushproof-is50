"""Judge demo integrity manifest: deterministic build, read-only check, explicit failures.

Every test works on a temporary copy of the fixed files; the published judge-demo folder is never
touched. Set IS50_JUDGE_DEMO to a judge-demo folder to also check a copy of the real published files.
"""

from contextlib import redirect_stderr, redirect_stdout
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from tools import build_judge_verification_manifest as manifest

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "tools" / "build_judge_verification_manifest.py"
REAL_DEMO = os.environ.get("IS50_JUDGE_DEMO")


def run(*argv):
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = manifest.main(list(argv))
    return code, out.getvalue(), err.getvalue()


def state(root):
    """Bytes and mtime of every file under root, to prove a step wrote nothing."""
    return {str(p.relative_to(root)): (p.read_bytes(), p.stat().st_mtime_ns)
            for p in sorted(root.rglob("*")) if p.is_file()}


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "judge-demo"
        (self.root / "receipts").mkdir(parents=True)
        for index, relative in enumerate(manifest.FILES):
            (self.root / relative).write_bytes(json.dumps({"fixture": index, "path": relative}).encode())
        (self.root / "index.html").write_text("<!doctype html>")

    def tearDown(self):
        self.tmp.cleanup()

    def built(self):
        code, out, err = run("--root", str(self.root))
        self.assertEqual((code, err), (0, ""), err)
        return (self.root / manifest.MANIFEST).read_bytes()

    def assert_check_fails(self, *needles):
        before = state(self.root)
        code, out, err = run("--root", str(self.root), "--check")
        self.assertEqual(code, 1, out + err)
        self.assertEqual(out, "")
        for needle in needles:
            self.assertIn(needle, err)
        self.assertEqual(state(self.root), before, "check must not write")
        return err

    def test_build_matches_contract_and_is_deterministic(self):
        raw = self.built()
        document = json.loads(raw)
        self.assertEqual(list(document), ["schema", "files"])
        self.assertEqual(document["schema"], "rushproof.judge-integrity.v1")
        self.assertEqual(list(document["files"]), list(manifest.FILES))
        for relative, digest in document["files"].items():
            self.assertEqual(digest, sha256((self.root / relative).read_bytes()).hexdigest())
        self.assertTrue(raw.endswith(b"\n"))
        mtime = (self.root / manifest.MANIFEST).stat().st_mtime_ns
        code, out, _ = run("--root", str(self.root))
        self.assertEqual(code, 0)
        self.assertTrue(out.startswith("UNCHANGED"))
        self.assertEqual((self.root / manifest.MANIFEST).read_bytes(), raw)
        self.assertEqual((self.root / manifest.MANIFEST).stat().st_mtime_ns, mtime)
        self.assertEqual(sorted(p.name for p in self.root.iterdir() if p.name.startswith(".")), [])

    def test_check_passes_and_writes_nothing(self):
        self.built()
        before = state(self.root)
        code, out, err = run("--root", str(self.root), "--check")
        self.assertEqual((code, err), (0, ""))
        self.assertIn(f"{len(manifest.FILES)} files match", out)
        self.assertIn("not a signature", out)
        self.assertEqual(state(self.root), before)

    def test_one_altered_byte_in_any_file_fails(self):
        self.built()
        for relative in manifest.FILES:
            with self.subTest(relative=relative):
                path = self.root / relative
                original = path.read_bytes()
                path.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
                self.assert_check_fails(f"{relative}: sha256", "differs from manifest")
                path.write_bytes(original)
        self.assertEqual(run("--root", str(self.root), "--check")[0], 0)

    def test_missing_file_fails_check_and_build_preserves_manifest(self):
        raw = self.built()
        (self.root / "receipts" / "inclusive.json").unlink()
        self.assert_check_fails("receipts/inclusive.json: missing")
        code, out, err = run("--root", str(self.root))
        self.assertEqual(code, 1)
        self.assertIn("existing manifest preserved", err)
        self.assertIn("receipts/inclusive.json: missing", err)
        self.assertEqual((self.root / manifest.MANIFEST).read_bytes(), raw)

    def test_missing_input_never_creates_a_manifest(self):
        (self.root / "expiry.json").unlink()
        before = state(self.root)
        code, _, err = run("--root", str(self.root))
        self.assertEqual(code, 1)
        self.assertIn("expiry.json: missing", err)
        self.assertFalse((self.root / manifest.MANIFEST).exists())
        self.assertEqual(state(self.root), before)

    def test_every_missing_input_is_reported(self):
        (self.root / "case.json").unlink()
        shutil.rmtree(self.root / "receipts")
        code, _, err = run("--root", str(self.root))
        self.assertEqual(code, 1)
        for relative in ("case.json", "receipts/strict.json", "receipts/inclusive.json", "receipts/expiry-evidence.json"):
            self.assertIn(f"{relative}: missing", err)

    def test_missing_manifest_fails(self):
        self.assert_check_fails("verify-manifest.json: missing")

    def test_malformed_or_stale_manifests_fail(self):
        raw = self.built()
        good = json.loads(raw)
        digest = good["files"]["case.json"]

        def variant(**change):
            document = json.loads(raw)
            for key, value in change.items():
                if key == "files":
                    document["files"] = value
                else:
                    document[key] = value
            return (json.dumps(document, indent=2) + "\n").encode()

        cases = {
            "not json": (b"{not json", "malformed JSON"),
            "array": (b"[]\n", "top level must be an object"),
            "extra top key": (variant(signature="x"), "top level must be an object"),
            "wrong schema": (variant(schema="rushproof.judge-integrity.v0"), "schema must be"),
            "missing entry": (variant(files={k: v for k, v in good["files"].items() if k != "expiry.json"}),
                              "no entry for expiry.json"),
            "extra entry": (variant(files={**good["files"], "../secret.json": digest}), "unexpected entry"),
            "uppercase hex": (variant(files={**good["files"], "case.json": digest.upper()}), "64 lowercase hex"),
            "short hex": (variant(files={**good["files"], "case.json": digest[:63]}), "64 lowercase hex"),
            "not a string": (variant(files={**good["files"], "case.json": 7}), "64 lowercase hex"),
            "stale digest": (variant(files={**good["files"], "case.json": "0" * 64}), "differs from manifest"),
            "duplicate key": (raw.replace(b'"schema"', b'"schema": "x",\n  "schema"', 1), "duplicate key"),
            "NaN constant": (raw.replace(f'"{digest}"'.encode(), b"NaN", 1), "malformed JSON"),
            "non canonical": (json.dumps(good, separators=(",", ":")).encode(), "not canonical"),
            "not utf-8": (b"\xff\xfe", "malformed JSON"),
        }
        for name, (content, needle) in cases.items():
            with self.subTest(name=name):
                (self.root / manifest.MANIFEST).write_bytes(content)
                self.assert_check_fails(needle)

    def test_symbolic_links_are_refused(self):
        self.built()
        outside = Path(self.tmp.name) / "outside.json"
        outside.write_bytes((self.root / "case.json").read_bytes())
        (self.root / "case.json").unlink()
        (self.root / "case.json").symlink_to(outside)
        self.assert_check_fails("case.json: symbolic link refused")
        self.assertEqual(run("--root", str(self.root))[0], 1)

    def test_linked_receipts_folder_is_refused(self):
        moved = Path(self.tmp.name) / "elsewhere"
        (self.root / "receipts").rename(moved)
        (self.root / "receipts").symlink_to(moved, target_is_directory=True)
        code, _, err = run("--root", str(self.root))
        self.assertEqual(code, 1)
        self.assertIn("symbolic link refused (receipts)", err)
        self.assertFalse((self.root / manifest.MANIFEST).exists())

    def test_manifest_path_that_is_not_a_file_is_left_alone(self):
        (self.root / manifest.MANIFEST).mkdir()
        code, _, err = run("--root", str(self.root))
        self.assertEqual(code, 1)
        self.assertIn("not a regular file", err)
        self.assertTrue((self.root / manifest.MANIFEST).is_dir())

    def test_root_must_be_a_directory(self):
        code, _, err = run("--root", str(self.root / "nope"), "--check")
        self.assertEqual(code, 1)
        self.assertIn("not a real directory", err)

    def test_command_line_exit_codes(self):
        base = [sys.executable, str(SCRIPT), "--root", str(self.root)]
        self.assertEqual(subprocess.run(base, capture_output=True, text=True, cwd=REPO).returncode, 0)
        ok = subprocess.run(base + ["--check"], capture_output=True, text=True, cwd=REPO)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        (self.root / "receipts" / "strict.json").write_bytes(b"{}")
        bad = subprocess.run(base + ["--check"], capture_output=True, text=True, cwd=REPO)
        self.assertEqual(bad.returncode, 1)
        self.assertIn("FAIL check: receipts/strict.json: sha256", bad.stderr)
        usage = subprocess.run([sys.executable, str(SCRIPT)], capture_output=True, text=True, cwd=REPO)
        self.assertEqual(usage.returncode, 2)


@unittest.skipUnless(REAL_DEMO, "set IS50_JUDGE_DEMO to a judge-demo folder to check a copy of the published files")
class PublishedFilesTests(unittest.TestCase):
    def test_copy_of_published_files_builds_and_checks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "judge-demo"
            for relative in manifest.FILES:
                (root / relative).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(Path(REAL_DEMO) / relative, root / relative)
            self.assertEqual(run("--root", str(root))[0], 0)
            self.assertEqual(run("--root", str(root), "--check")[0], 0)
            document = json.loads((root / manifest.MANIFEST).read_text())
            for relative in manifest.FILES:
                self.assertEqual(document["files"][relative],
                                 sha256((Path(REAL_DEMO) / relative).read_bytes()).hexdigest())


if __name__ == "__main__":
    unittest.main()
