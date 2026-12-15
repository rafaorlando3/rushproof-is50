"""CLI contract for tools.verify_judge_risk_alternative: a refused file gives a non-zero exit, empty stdout and one
short English stderr line with cause and next step, without traceback, path, file content or order IDs.

Receipt checks run everywhere. Recomputation needs the verified planning snapshot in IS50_JUDGE_SNAPSHOT and is
skipped without it.
"""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
RISK = ROOT / "docs" / "evidence" / "strict-risk-alternative.json"
PAIRED = ROOT / "judge-demo" / "receipts" / "paired-promises.json"
SNAPSHOT = os.environ.get("IS50_JUDGE_SNAPSHOT")
MARKER = "ZZ-INJECTED-TEXT-7f3a"
ORDER_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-")


def run(args):
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    proc = subprocess.run([sys.executable, "-B", "-m", "tools.verify_judge_risk_alternative", *args],
                          cwd=ROOT, env=env, capture_output=True, text=True, timeout=120)
    return proc.returncode, proc.stdout, proc.stderr


class RefusalContract(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)
        self.risk = json.loads(RISK.read_bytes())

    def write(self, data, name="chosen.json"):
        path = self.tmp / name
        path.write_bytes(data if isinstance(data, bytes) else json.dumps(data).encode())
        return path

    def refused(self, receipt, snapshot=None, expect=()):
        snapshot = snapshot or str(self.tmp / "no-snapshot.json")
        code, out, err = run(["--snapshot", str(snapshot), "--receipt", str(receipt)])
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")
        self.assertNotIn("Traceback", err)
        self.assertEqual(len(err.strip().splitlines()), 1, err)
        self.assertTrue(err.startswith("error: "), err)
        self.assertTrue(err.isascii(), err)
        self.assertNotIn(str(self.tmp), err)
        self.assertNotIn(MARKER, err)
        self.assertIsNone(ORDER_ID.search(err), err)
        for text in expect:
            self.assertIn(text, err)
        return err

    def test_paired_receipt_is_named_and_redirected(self):
        self.refused(PAIRED, expect=("paired-plan receipt", "paired-promises.json", "strict-risk-alternative.json"))

    def test_reformatted_paired_receipt_is_still_recognised(self):
        paired = json.loads(PAIRED.read_bytes())
        self.refused(self.write(paired), expect=("paired-promises.json", "strict-risk-alternative.json"))

    def test_missing_file(self):
        self.refused(self.tmp / "absent.json", expect=("cannot be read", "strict-risk-alternative.json"))

    def test_invalid_json(self):
        self.refused(self.write(b'{"kind": "' + MARKER.encode()), expect=("not valid UTF-8 JSON",))

    def test_other_kind_is_not_echoed(self):
        self.risk["kind"] = MARKER
        self.refused(self.write(self.risk), expect=("not a strict risk-alternative receipt",))

    def test_confirmed_expiry_claim(self):
        self.risk["physical_expiry_confirmed"] = True
        self.refused(self.write(self.risk), expect=("confirmed physical expiry", "strict-risk-alternative.json"))

    def test_malformed_fields(self):
        cases = [
            lambda r: r.pop("allocations"),
            lambda r: r.update(allocations=[{"lot_id": MARKER}]),
            lambda r: r.update(allocations=[{"lot_id": "x", "order_id": "y", "quantity": True}]),
            lambda r: r.update(outcomes=[MARKER]),
            lambda r: r.update(receipt=MARKER),
            lambda r: r.update(physical_expiry_confirmed="false"),
            lambda r: r.pop("snapshot_sha256"),
        ]
        for index, change in enumerate(cases):
            with self.subTest(case=index):
                receipt = json.loads(RISK.read_bytes())
                change(receipt)
                self.refused(self.write(receipt, f"m{index}.json"), expect=("missing or malformed fields",))

    def test_valid_receipt_with_missing_snapshot(self):
        self.refused(RISK, expect=("snapshot cannot be read", "--snapshot"))

    def test_broken_snapshot(self):
        self.refused(RISK, snapshot=self.write(b"[1, 2", "snap.json"), expect=("snapshot is not valid UTF-8 JSON",))
        self.refused(RISK, snapshot=self.write({"note": MARKER}, "snap2.json"), expect=("SCO export structure",))


DEMO = ROOT / "judge-demo"
REFERENCES = ("verify-manifest.json", "receipts/strict.json", "receipts/paired-promises.json")
PUBLISHED_MANIFEST = "d0451d9bd735660b29434f26111e9cd710f3e95a4b4c8fc06195ac00167d6d66"


def reference_copy(tmp):
    """Copy only the manifest and the two pinned receipts. The other four pinned files are not required."""
    root = tmp / "demo"
    for rel in REFERENCES:
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        data = (DEMO / rel).read_bytes()
        target.write_bytes(data)
    return root


def edit(path, dotted, value):
    data = json.loads(path.read_bytes())
    node = data
    *parents, last = dotted.split(".")
    for key in parents:
        node = node[key]
    node[last] = value
    path.write_text(json.dumps(data, indent=2))


class ReferencePins(unittest.TestCase):
    """--root must hold the published verify-manifest.json and the strict and paired receipts it pins."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def run_root(self, root):
        return run(["--snapshot", str(self.tmp / "no-snapshot.json"), "--receipt", str(RISK), "--root", str(root)])

    def refused(self, root, *expect):
        code, out, err = self.run_root(root)
        self.assertEqual(code, 2, err)
        self.assertEqual(out, "")
        self.assertNotIn("Traceback", err)
        self.assertEqual(len(err.strip().splitlines()), 1, err)
        self.assertTrue(err.startswith("error: ") and err.isascii(), err)
        self.assertNotIn(str(self.tmp), err)
        self.assertNotIn(MARKER, err)
        self.assertIsNone(ORDER_ID.search(err), err)
        self.assertIn("--root", err)
        for text in expect:
            self.assertIn(text, err)

    def passes_references(self, root):
        # The snapshot is read after the references, so reaching its error proves the references were accepted.
        code, out, err = self.run_root(root)
        self.assertEqual((code, out), (2, ""))
        self.assertIn("snapshot cannot be read", err)

    def test_published_manifest_pin_matches_the_guide(self):
        self.assertEqual(hashlib.sha256((DEMO / "verify-manifest.json").read_bytes()).hexdigest(), PUBLISHED_MANIFEST)
        self.assertIn(PUBLISHED_MANIFEST, (ROOT / "docs" / "judge-online.md").read_text(encoding="utf-8"))
        risk = hashlib.sha256(RISK.read_bytes()).hexdigest()
        self.assertNotIn(risk, json.loads((DEMO / "verify-manifest.json").read_bytes())["files"].values())

    def test_intact_three_file_copy(self):
        self.passes_references(reference_copy(self.tmp))

    def test_changed_line_endings_are_not_the_published_bytes(self):
        for rel in REFERENCES:
            with self.subTest(reference=rel):
                root = reference_copy(self.tmp)
                path = root / rel
                path.write_bytes(path.read_bytes().replace(b"\n", b"\r\n"))
                self.refused(root, "published manifest")

    def test_swapped_strict_totals(self):
        root = reference_copy(self.tmp)
        edit(root / "receipts/strict.json", "totals.rushproof", 999)
        self.refused(root, "strict receipt does not match the published manifest")

    def test_swapped_paired_provenance(self):
        root = reference_copy(self.tmp)
        edit(root / "receipts/paired-promises.json", "paired_run_sha256", "0" * 64)
        self.refused(root, "paired receipt does not match the published manifest")

    def test_contradictory_policy_text(self):
        root = reference_copy(self.tmp)
        for rel in ("receipts/strict.json", "receipts/paired-promises.json"):
            edit(root / rel, "policy.allocator_rule", "expires_on >= ship_by + 21 days")
        self.refused(root, "does not match the published manifest")

    def test_injected_note_is_not_echoed(self):
        root = reference_copy(self.tmp)
        edit(root / "receipts/strict.json", "notice", MARKER)
        self.refused(root, "strict receipt does not match the published manifest")

    def test_rewritten_manifest(self):
        root = reference_copy(self.tmp)
        edit(root / "receipts/strict.json", "totals.rushproof", 999)
        manifest = json.loads((root / "verify-manifest.json").read_bytes())
        manifest["files"]["receipts/strict.json"] = hashlib.sha256((root / "receipts/strict.json").read_bytes()).hexdigest()
        (root / "verify-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
        self.refused(root, "verify-manifest.json is not the published manifest")

    def test_reformatted_manifest(self):
        root = reference_copy(self.tmp)
        manifest = json.loads((root / "verify-manifest.json").read_bytes())
        (root / "verify-manifest.json").write_text(json.dumps(manifest))
        self.refused(root, "verify-manifest.json is not the published manifest")

    def test_crlf_does_not_hide_a_swap(self):
        root = reference_copy(self.tmp)
        edit(root / "receipts/strict.json", "totals.rushproof", 999)
        path = root / "receipts/strict.json"
        path.write_bytes(path.read_bytes().replace(b"\n", b"\r\n"))
        self.refused(root, "strict receipt does not match the published manifest")

    def test_missing_manifest_and_receipts(self):
        for rel, what in zip(REFERENCES, ("verify-manifest.json", "strict receipt", "paired receipt")):
            with self.subTest(missing=rel):
                root = reference_copy(Path(tempfile.mkdtemp(dir=self.tmp)))
                (root / rel).unlink()
                self.refused(root, what, "cannot be read")

    def test_oversized_references(self):
        sys.path.insert(0, str(ROOT))
        from tools.verify_judge_risk_alternative import MANIFEST_LIMIT, RECEIPT_LIMIT
        for rel, limit, what in (("verify-manifest.json", MANIFEST_LIMIT, "verify-manifest.json"),
                                 ("receipts/strict.json", RECEIPT_LIMIT, "strict receipt")):
            with self.subTest(file=rel):
                root = reference_copy(Path(tempfile.mkdtemp(dir=self.tmp)))
                with open(root / rel, "ab") as stream:
                    stream.write(b" " * (limit + 1))
                self.refused(root, what, "too large")

    def test_each_reference_is_opened_once(self):
        sys.path.insert(0, str(ROOT))
        import builtins
        import io
        from unittest import mock
        from tools import verify_judge_risk_alternative as tool
        root = reference_copy(self.tmp)
        opened = []
        real_open = builtins.open

        def counting(file, *args, **kwargs):
            opened.append(Path(file).resolve())
            return real_open(file, *args, **kwargs)

        with mock.patch.object(builtins, "open", counting), mock.patch.object(io, "open", counting), \
                contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit):
                tool.main(["--snapshot", str(self.tmp / "absent.json"), "--receipt", str(RISK), "--root", str(root)])
        for rel in REFERENCES:
            self.assertEqual(opened.count((root / rel).resolve()), 1, rel)
        others = [p for p in opened if root.resolve() in p.parents and p not in {(root / r).resolve() for r in REFERENCES}]
        self.assertEqual(others, [])


@unittest.skipUnless(SNAPSHOT, "set IS50_JUDGE_SNAPSHOT to the verified planning snapshot")
class Recomputation(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def changed(self, change, name):
        receipt = json.loads(RISK.read_bytes())
        change(receipt)
        path = self.tmp / name
        path.write_text(json.dumps(receipt))
        code, out, err = run(["--snapshot", SNAPSHOT, "--receipt", str(path)])
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")
        self.assertNotIn("Traceback", err)
        self.assertNotIn(str(self.tmp), err)
        self.assertIsNone(ORDER_ID.search(err), err)
        return err

    def test_success_output_is_the_api_result(self):
        sys.path.insert(0, str(ROOT))
        from tools.verify_judge_risk_alternative import read_json, verify_risk_alternative
        receipts = ROOT / "judge-demo" / "receipts"
        expected = verify_risk_alternative(read_json(Path(SNAPSHOT)), read_json(receipts / "strict.json"),
                                           read_json(PAIRED), read_json(RISK))
        for args in (["--snapshot", SNAPSHOT, "--receipt", str(RISK)], ["--snapshot", SNAPSHOT]):
            code, out, err = run(args)
            self.assertEqual((code, err), (0, ""))
            self.assertEqual(out, json.dumps(expected, indent=2) + "\n")
        self.assertEqual((expected["delta_units_at_risk_vs_fefo"], expected["delta_units_at_risk_vs_public_paired"]),
                         (-74, -26))

    def test_equivalent_references_and_reformatted_risk_keep_the_output(self):
        code, expected, err = run(["--snapshot", SNAPSHOT, "--receipt", str(RISK)])
        self.assertEqual((code, err), (0, ""))
        reformatted = self.tmp / "risk-compact.json"
        reformatted.write_text(json.dumps(json.loads(RISK.read_bytes()), separators=(",", ":")))
        root = reference_copy(self.tmp)
        for receipt in (RISK, reformatted):
            with self.subTest(receipt=receipt.name):
                code, out, err = run(["--snapshot", SNAPSHOT, "--receipt", str(receipt), "--root", str(root)])
                self.assertEqual((code, err, out), (0, "", expected))

    def test_totals_divergence(self):
        def bump(receipt):
            receipt["outcomes"]["complete_orders"] += 1
        err = self.changed(bump, "totals.json")
        self.assertIn("totals disagree", err)

    def test_equivalent_numbers_cannot_replace_json_types(self):
        for field, key, value in (("policy", "accept_day_21", 0), ("policy", "minimum_days", 21.0),
                                  ("outcomes", "target_complete", 1), ("receipt", "quantity", 117.0)):
            with self.subTest(field=field, key=key):
                def substitute(receipt):
                    receipt[field][key] = value
                err = self.changed(substitute, "type.json")
                self.assertIn("strict-risk-alternative.json", err)

    def test_changed_allocation(self):
        def shift(receipt):
            receipt["allocations"][0]["quantity"] += 1
        err = self.changed(shift, "alloc.json")
        self.assertIn("strict-risk-alternative.json", err)

    def test_other_snapshot(self):
        snapshot = json.loads(Path(SNAPSHOT).read_bytes())
        snapshot["lots"] = snapshot["lots"][1:]
        path = self.tmp / "snap.json"
        path.write_text(json.dumps(snapshot))
        code, out, err = run(["--snapshot", str(path), "--receipt", str(RISK)])
        self.assertEqual((code != 0, out), (True, ""))
        self.assertNotIn("Traceback", err)
        self.assertIn("snapshot does not match", err)


if __name__ == "__main__":
    unittest.main()
