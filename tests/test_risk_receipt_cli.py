"""CLI contract for tools.verify_judge_risk_alternative: a refused file gives a non-zero exit, empty stdout and one
short English stderr line with cause and next step, without traceback, path, file content or order IDs.

Receipt checks run everywhere. Recomputation needs the verified planning snapshot in IS50_JUDGE_SNAPSHOT and is
skipped without it.
"""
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
