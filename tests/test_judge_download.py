"""--receipt for tools.build_judge_promise_receipt: only the pinned strict paired receipt is accepted, then rechecked.

Byte and argument checks run everywhere. The end-to-end recomputation needs the verified planning snapshot in
IS50_JUDGE_SNAPSHOT and is skipped without it.
"""
from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest

from tools import build_judge_promise_receipt as tool

ROOT = Path(__file__).resolve().parents[1] / "judge-demo"
PAIRED = ROOT / "receipts" / "paired-promises.json"
SNAPSHOT = os.environ.get("IS50_JUDGE_SNAPSHOT")


def run(args):
    out, err = io.StringIO(), io.StringIO()
    code = 0
    with redirect_stdout(out), redirect_stderr(err):
        try:
            tool.main(args)
        except SystemExit as stop:
            code = stop.code
    return code, out.getvalue(), err.getvalue()


class PinnedReceiptTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)

    def copy(self, data, name="download.json"):
        path = self.tmp / name
        path.write_bytes(data)
        return path

    def test_pinned_bytes_are_accepted_under_any_file_name(self):
        path = self.copy(PAIRED.read_bytes(), "rushproof-paired (1).json")
        baseline, payload = tool.load_pinned_receipt(path, ROOT)
        self.assertEqual(payload["policy"]["id"], "strict")
        self.assertEqual(payload["alternative"]["kept_fefo"], 123)
        self.assertEqual(baseline["case_id"], payload["case_id"])

    def test_other_receipts_and_edits_are_refused_with_the_cause(self):
        raw = PAIRED.read_bytes()
        cases = {
            "strict original": (ROOT / "receipts" / "strict.json").read_bytes(),
            "inclusive": (ROOT / "receipts" / "inclusive.json").read_bytes(),
            "trailing space": raw + b" ",
            "reformatted": (json.dumps(json.loads(raw), indent=1) + "\n").encode(),
            "kept 124": raw.replace(b'"kept_fefo": 123', b'"kept_fefo": 124', 1),
            "empty": b"",
        }
        risk = Path(__file__).resolve().parents[1] / "docs" / "evidence" / "strict-risk-alternative.json"
        if risk.is_file():
            cases["risk alternative 74"] = risk.read_bytes()
        for label, data in cases.items():
            with self.subTest(label):
                with self.assertRaises(tool.ReceiptRefused) as caught:
                    tool.load_pinned_receipt(self.copy(data), ROOT)
                self.assertIn("not the strict paired receipt", str(caught.exception))

    def test_missing_file_and_broken_manifest_name_the_cause(self):
        with self.assertRaisesRegex(tool.ReceiptRefused, "cannot be read"):
            tool.load_pinned_receipt(self.tmp / "absent.json", ROOT)
        fake = self.tmp / "root"
        shutil.copytree(ROOT, fake)
        (fake / "verify-manifest.json").write_text("{}")
        with self.assertRaisesRegex(tool.ReceiptRefused, "verify-manifest.json"):
            tool.load_pinned_receipt(self.copy(PAIRED.read_bytes()), fake)
        shutil.rmtree(fake)
        shutil.copytree(ROOT, fake)
        strict = fake / "receipts" / "strict.json"
        strict.write_bytes(strict.read_bytes() + b"\n")
        with self.assertRaisesRegex(tool.ReceiptRefused, "strict receipt does not match"):
            tool.load_pinned_receipt(self.copy(PAIRED.read_bytes()), fake)

    def test_cli_refuses_without_traceback_and_keeps_old_modes(self):
        bad = self.copy(b"{}")
        snap = self.copy(b"{}", "snapshot.json")
        code, out, err = run(["--snapshot", str(snap), "--receipt", str(bad), "--root", str(ROOT)])
        self.assertEqual((code, out), (2, ""))
        self.assertTrue(err.startswith("error: The chosen file is not the strict paired receipt"))
        self.assertNotIn("Traceback", err)
        code, out, err = run(["--snapshot", str(snap), "--receipt", str(self.copy(PAIRED.read_bytes())), "--root", str(ROOT)])
        self.assertEqual(code, 2)
        self.assertIn("error: The snapshot does not declare a native SCO source", err)
        self.assertNotIn("Traceback", err)
        code, _, err = run(["--evidence", str(self.tmp), "--receipt", str(bad)])
        self.assertEqual(code, 2)
        self.assertIn("--receipt needs --snapshot", err)
        code, _, err = run(["--receipt", str(bad)])
        self.assertEqual(code, 2)


NATIVE = {"mode": "sco_native", "sco_connected": True, "include_confirmed_future_lots": False}


class SnapshotInputTests(unittest.TestCase):
    """--receipt only: declared native source, strict JSON. Neither proves the export is authentic."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.receipt = self.tmp / "download.json"
        self.receipt.write_bytes(PAIRED.read_bytes())

    def check(self, text):
        snap = self.tmp / "snapshot.json"
        snap.write_text(text, encoding="utf-8")
        code, out, err = run(["--snapshot", str(snap), "--receipt", str(self.receipt), "--root", str(ROOT)])
        self.assertEqual((code, out), (2, ""))
        self.assertTrue(err.startswith("error: "), err)
        self.assertNotIn("Traceback", err)
        return err

    def test_fixture_and_missing_source_are_refused(self):
        for source in ({"mode": "fixture", "sco_connected": False, "include_confirmed_future_lots": False},
                       {**NATIVE, "include_confirmed_future_lots": True}, None):
            body = {"as_of": "2026-12-11", "orders": [], "lots": []}
            if source is not None:
                body["source"] = source
            with self.subTest(source=source):
                self.assertIn("does not declare a native SCO source", self.check(json.dumps(body)))

    def test_duplicate_keys_and_deep_nesting_are_refused(self):
        self.assertIn("duplicate keys", self.check('{"as_of": "2026-12-11", "as_of": "2026-12-12"}'))
        deep = '{"source": ' + '{"a": ' * 40 + "1" + "}" * 40 + "}"
        self.assertIn("nested deeper", self.check(deep))
        self.assertRegex(self.check("[" * 100000 + "]" * 100000), r"nested (too deeply|deeper)")
        self.assertIn("not valid UTF-8 JSON", self.check("{not json"))

    def test_native_declaration_alone_is_not_enough(self):
        body = {"source": NATIVE, "as_of": "2026-12-11", "min_shelf_life_days": 21, "orders": [], "lots": []}
        self.assertIn("assumptions disagree", self.check(json.dumps(body)))

    def test_non_json_numbers_are_refused(self):
        for token in ("NaN", "Infinity", "-Infinity"):
            with self.subTest(token=token):
                self.assertIn("not valid UTF-8 JSON", self.check('{"source":' + token + '}'))

    def test_original_cli_does_not_apply_the_new_checks(self):
        from unittest.mock import patch

        path = self.tmp / "legacy.json"
        path.write_text('{"legacy": true}', encoding="utf-8")
        with patch.object(tool, "verify_export", return_value={"ok": True}) as verify:
            code, out, err = run(["--snapshot", str(path), "--root", str(ROOT)])
        self.assertEqual((code, err, json.loads(out)), (0, "", {"ok": True}))
        verify.assert_called_once()
        self.assertEqual(verify.call_args.args[0], {"legacy": True})
        self.assertEqual(verify.call_args.args[2], json.loads(PAIRED.read_bytes()))


@unittest.skipUnless(SNAPSHOT, "set IS50_JUDGE_SNAPSHOT to the verified planning snapshot")
class RecomputedReceiptTests(unittest.TestCase):
    def test_downloaded_copy_recomputes_the_published_claims(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "download.json"
            path.write_bytes(PAIRED.read_bytes())
            code, out, err = run(["--snapshot", SNAPSHOT, "--receipt", str(path), "--root", str(ROOT)])
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(json.loads(out), {"orders": 131, "fefo": 126, "kept_fefo": 123, "protected": 96,
                                           "risk_delta_vs_fefo": -48})
        # Same result as the existing mode that reads the receipt in place.
        code2, out2, _ = run(["--snapshot", SNAPSHOT, "--root", str(ROOT)])
        self.assertEqual((code2, json.loads(out2)), (0, json.loads(out)))

    def test_another_snapshot_is_refused(self):
        snapshot = json.loads(Path(SNAPSHOT).read_bytes())
        snapshot["lots"] = snapshot["lots"][1:]
        with tempfile.TemporaryDirectory() as folder:
            snap = Path(folder) / "other.json"
            snap.write_text(json.dumps(snapshot))
            path = Path(folder) / "download.json"
            path.write_bytes(PAIRED.read_bytes())
            code, out, err = run(["--snapshot", str(snap), "--receipt", str(path), "--root", str(ROOT)])
        self.assertEqual((code, out), (2, ""))
        self.assertIn("snapshot", err)
        self.assertNotIn("Traceback", err)


if __name__ == "__main__":
    unittest.main()
