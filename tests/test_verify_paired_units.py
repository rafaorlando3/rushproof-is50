"""Integrity and negative tests for scripts.verify_paired_units.

Real inputs only through IS50_DOCK_SNAPSHOT (native SCO snapshot) and IS50_DOCK_DATASET (official CSV directory),
as in tests/test_dock_inputs.py. The paired receipt is the repository's judge-demo copy.
"""
import copy
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from rushproof.triage import json_sha256
from scripts import verify_paired_units as vpu

ROOT = Path(__file__).resolve().parents[1]
PAIRED = ROOT / "judge-demo" / "receipts" / "paired-promises.json"
SNAPSHOT = os.environ.get("IS50_DOCK_SNAPSHOT")
DATASET = os.environ.get("IS50_DOCK_DATASET")
EXPECTED = {"paired": (131, 261), "fefo": (126, 251), "common": (123, 242), "added": (8, 19), "removed": (3, 9),
            "snapshot": (389, 787)}


def cli(*args, stdin=None):
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    return subprocess.run([sys.executable, "-m", "scripts.verify_paired_units", *args], cwd=ROOT, input=stdin,
                          capture_output=True, timeout=120, env=env)


class Offline(unittest.TestCase):
    def test_csv_reader_refuses_wrong_bytes_and_oversize(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "x.csv").write_bytes(b"\xef\xbb\xbfID,Category\nP1,Gift Basket\n")
            from hashlib import sha256
            pin = sha256((Path(tmp) / "x.csv").read_bytes()).hexdigest()
            fields, rows = vpu._csv(tmp, "x.csv", pin)
            self.assertEqual((fields, rows), (["ID", "Category"], [{"ID": "P1", "Category": "Gift Basket"}]))
            with self.assertRaisesRegex(vpu.UnitsRefused, "pinned bytes"):
                vpu._csv(tmp, "x.csv", "0" * 64)
            with mock.patch.object(vpu, "MAX_CSV_BYTES", 4), self.assertRaisesRegex(vpu.UnitsRefused, "exceeds"):
                vpu._csv(tmp, "x.csv", pin)

    def test_paired_receipt_is_pinned_before_anything_else(self):
        paired = json.loads(PAIRED.read_bytes())
        for bad in (None, [], {}, {**paired, "extra": 1}):
            with self.assertRaisesRegex(vpu.UnitsRefused, "pinned receipt"):
                vpu.verify({}, "/nonexistent", bad)

    def test_text_scopes_the_counts_and_never_calls_the_base_complete(self):
        r = {k: {"orders": o, "units": u} for k, (o, u) in EXPECTED.items()}
        hypothesis = json.loads(PAIRED.read_bytes())["receipt"]
        text = vpu._text(r, hypothesis)
        self.assertNotIn("\u2014", text)
        self.assertTrue(text.startswith("Scope: strict paired plan of the published receipt."))
        self.assertIn("hypothetical PART001 receipt of 117 units expiring 2027-01-13, not confirmed", text)
        self.assertIn("Check arrival, quantity and expiry in SCO", text)
        self.assertIn("Strict paired plan: 131 complete orders, 261 physical baskets.", text)
        self.assertIn("Balance against FEFO: +5 complete orders and +10 physical baskets.", text)
        self.assertIn("Snapshot base: 389 open orders holding 787 physical baskets. This is the input population, "
                      "not a fulfillment count.", text)
        self.assertNotIn("any plan", text)
        self.assertNotIn("389 complete", text)
        self.assertIn("Orders and baskets are different measures.", text)

    def test_cli_reports_the_reason(self):
        out = cli("--snapshot", "/nonexistent/snapshot.json", "--dataset", "/nonexistent", "--paired", str(PAIRED))
        self.assertEqual(out.returncode, 1)
        self.assertIn(b"cannot read the native SCO snapshot", out.stderr)
        out = cli("--snapshot", "/x", "--dataset", "/x", "--paired", "-", stdin=b'{"kind":"forged"}')
        self.assertEqual(out.returncode, 1)
        self.assertIn(b"paired receipt does not match the pinned receipt", out.stderr)
        out = cli("--snapshot", "/x", "--dataset", "/x", "--paired", "-", stdin=b'{"a":1,"a":2}')
        self.assertEqual(out.returncode, 1)
        self.assertIn(b"duplicate fields", out.stderr)
        out = cli("--snapshot", "/x", "--dataset", "/x", "--paired", "-", stdin=b"  \n")
        self.assertEqual(out.returncode, 1)
        self.assertIn(b"standard input is empty", out.stderr)
        self.assertIn(b"--paired - < judge-demo/receipts/paired-promises.json", out.stderr)


def image_like(tmp):
    """Copy only what the Dockerfile copies into /opt/rushproof: no judge-demo, no tests."""
    root = Path(tmp) / "rushproof"
    for name in ("operator", "rushproof", "sco", "scripts"):
        shutil.copytree(ROOT / name, root / name, ignore=shutil.ignore_patterns("__pycache__"))
    return root


def run_in(root, *args, stdin=None):
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    return subprocess.run([sys.executable, "-m", "scripts.verify_paired_units", *args], cwd=root, input=stdin,
                          capture_output=True, timeout=120, env=env)


class ImageLayout(unittest.TestCase):
    def test_missing_default_receipt_gives_the_pipe_command_without_local_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = image_like(tmp)
            self.assertFalse((root / "judge-demo").exists())
            out = run_in(root, "--snapshot", "/x", "--dataset", "/x")
            self.assertEqual(out.returncode, 1)
            err = out.stderr.decode()
            self.assertIn("the default paired receipt is not part of this install", err)
            self.assertIn("docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.verify_paired_units "
                          "--paired - < judge-demo/receipts/paired-promises.json", err)
            self.assertNotIn(tmp, err)

    @unittest.skipIf(vpu.SNAPSHOT.exists(), "a runtime snapshot exists on this machine")
    def test_missing_runtime_snapshot_is_explained(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = run_in(image_like(tmp), "--paired", "-", stdin=PAIRED.read_bytes())
            self.assertEqual(out.returncode, 1)
            self.assertIn(b"the runtime SCO snapshot is not there yet", out.stderr)


@unittest.skipUnless(SNAPSHOT and DATASET, "set IS50_DOCK_SNAPSHOT and IS50_DOCK_DATASET")
class Real(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.snapshot = json.loads(Path(SNAPSHOT).read_bytes())
        cls.paired = json.loads(PAIRED.read_bytes())
        cls.result = vpu.verify(copy.deepcopy(cls.snapshot), Path(DATASET), copy.deepcopy(cls.paired))

    def test_counts_flags_sources_and_pin(self):
        r = self.result
        self.assertEqual({k: (r[k]["orders"], r[k]["units"]) for k in vpu.SETS}, EXPECTED)
        for flag in ("release_allowed", "new_promises", "physical_confirmation", "shipment_confirmed"):
            self.assertIs(r[flag], False)
        self.assertEqual(r["sources"]["counted_lines"], 787)
        self.assertEqual(r["sources"]["sales_order_lines_csv_sha256"], vpu.SALES_SHA256)
        self.assertEqual(json_sha256(r), vpu.RESULT_SHA256)
        self.assertEqual(r, vpu.verify(copy.deepcopy(self.snapshot), Path(DATASET), copy.deepcopy(self.paired)))

    def test_same_count_cannot_replace_a_protected_order(self):
        packet = vpu.build_packet(self.snapshot, Path(DATASET), self.paired)
        paired = {row["order_id"] for row in packet["paired"]}
        fefo = vpu.original_fefo_ids(packet["snapshot"], self.paired["receipt"])
        for outsider in (min(paired - fefo), min(fefo - paired)):
            with self.subTest(covered_by_paired=outsider in paired):
                changed = {**packet, "protected": [outsider, *packet["protected"][1:]]}
                self.assertEqual(len(set(changed["protected"])), self.paired["protected_count"])
                with mock.patch.object(vpu, "build_packet", return_value=changed):
                    with self.assertRaisesRegex(vpu.UnitsRefused, "protected reservations"):
                        vpu.verify(self.snapshot, Path(DATASET), self.paired)

    def test_cli_text_json_and_stdin_agree(self):
        text = cli("--snapshot", SNAPSHOT, "--dataset", DATASET, "--paired", str(PAIRED))
        self.assertEqual(text.returncode, 0, text.stderr)
        self.assertIn(b"Strict paired plan: 131 complete orders, 261 physical baskets.", text.stdout)
        self.assertIn(vpu.RESULT_SHA256.encode(), text.stdout)
        self.assertIn(b"123 shared orders already include all 96 protected reservations", text.stdout)
        as_json = cli("--snapshot", SNAPSHOT, "--dataset", DATASET, "--json")
        piped = cli("--snapshot", SNAPSHOT, "--dataset", DATASET, "--paired", "-", "--json", stdin=PAIRED.read_bytes())
        self.assertEqual((as_json.returncode, piped.returncode), (0, 0))
        self.assertEqual(as_json.stdout, piped.stdout)
        self.assertEqual(json.loads(as_json.stdout), self.result)

    def test_image_layout_with_piped_receipt_matches_checkout(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = image_like(tmp)
            shutil.copytree(DATASET, root / "dataset")
            out = run_in(root, "--snapshot", SNAPSHOT, "--paired", "-", "--json", stdin=PAIRED.read_bytes())
            self.assertEqual(out.returncode, 0, out.stderr)
            self.assertEqual(json.loads(out.stdout), self.result)
            text = run_in(root, "--snapshot", SNAPSHOT, "--paired", "-", stdin=PAIRED.read_bytes())
            self.assertEqual(text.returncode, 0, text.stderr)
            self.assertIn(vpu.RESULT_SHA256.encode(), text.stdout)
            self.assertNotIn(b"389 complete", text.stdout)

    def test_divergent_inputs_are_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "dataset"
            shutil.copytree(DATASET, data)
            raw = (data / "products.csv").read_bytes()
            (data / "products.csv").write_bytes(raw.replace(b",Gift Basket,", b",Gift Box,", 1))
            with self.assertRaisesRegex(vpu.UnitsRefused, "products.csv does not match"):
                vpu.verify(copy.deepcopy(self.snapshot), data, copy.deepcopy(self.paired))
            # Past the pin, the category rule itself refuses.
            from hashlib import sha256
            with mock.patch.object(vpu, "PRODUCTS_SHA256", sha256((data / "products.csv").read_bytes()).hexdigest()):
                with self.assertRaisesRegex(vpu.UnitsRefused, "is not a Gift Basket"):
                    vpu.verify(copy.deepcopy(self.snapshot), data, copy.deepcopy(self.paired))
            (data / "products.csv").write_bytes(raw)
            sales = (data / "salesOrderLines.csv").read_bytes()
            (data / "salesOrderLines.csv").write_bytes(sales.replace(b",Each,Active,", b",Each,Cancelled,", 1))
            with self.assertRaises(ValueError):
                vpu.verify(copy.deepcopy(self.snapshot), data, copy.deepcopy(self.paired))
            (data / "salesOrderLines.csv").write_bytes(sales)
            self.assertEqual(vpu.verify(copy.deepcopy(self.snapshot), data, copy.deepcopy(self.paired)), self.result)
        with mock.patch.object(vpu, "RESULT_SHA256", "0" * 64), self.assertRaisesRegex(vpu.UnitsRefused, "pinned receipt"):
            vpu.verify(copy.deepcopy(self.snapshot), Path(DATASET), copy.deepcopy(self.paired))
        bad = copy.deepcopy(self.paired)
        bad["alternative"]["allocations"] = bad["alternative"]["allocations"][1:]
        with self.assertRaises(vpu.UnitsRefused):
            vpu.verify(copy.deepcopy(self.snapshot), Path(DATASET), bad)
        snap = copy.deepcopy(self.snapshot)
        snap["orders"] = snap["orders"][1:]
        with self.assertRaises(ValueError):
            vpu.verify(snap, Path(DATASET), copy.deepcopy(self.paired))


if __name__ == "__main__":
    unittest.main()
