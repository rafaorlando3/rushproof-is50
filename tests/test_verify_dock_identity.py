"""Isolated unit tests for scripts.verify_dock_identity (no private files, no live SCO)."""

from __future__ import annotations

import ast
import copy
import io
import json
import pathlib
import sys
import tempfile
import types
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

from rushproof.dock_inputs import PacketRefused
from rushproof.dock_replay import packet_sha256
from scripts import verify_dock_identity


def _hex(ch: str) -> str:
    return ch * 64


def _sample_packet() -> dict:
    return {
        "snapshot": {"orders": [], "lots": []},
        "paired": [],
        "primary": {
            "sku": "PART001",
            "quantity": 117,
            "available_on": "2026-12-15",
            "expires_on": "2027-01-13",
        },
        "secondary": {
            "sku": "PART004",
            "quantity": 9,
            "expires_on": "2027-01-10",
        },
        "leads": {},
    }


def _sample_identity(pkt_sha: str) -> dict:
    def row(orders, baskets, ref131, fefo126, missing, changed, tag):
        return {
            "orders": orders,
            "baskets": baskets,
            "reference_131": ref131,
            "fefo_126": fefo126,
            "previous_131_missing": missing,
            "source_plan": _hex(tag),
            "closed_sha": _hex("a"),
            "new_plan": _hex(tag),
            "stock_sha": _hex("b"),
            "changed_lot_orders": changed,
        }

    miss2 = [
        "50e1fd5c-cc22-4c90-be89-cb95d2ae6820",
        "846732b0-95a5-4b89-ad8b-8547934c195b",
    ]
    return {
        "format": "rushproof_dock_identity_v1",
        "simulation_only": True,
        "release_allowed": False,
        "physical_confirmation": False,
        "packet_sha256": pkt_sha,
        "hypothesis": {
            "sku": "PART004",
            "quantity": 9,
            "expires_on": "2027-01-10",
            "arrivals": ["2026-12-19", "2026-12-20"],
        },
        "cases": {
            "advance|21|19|10|9": row(137, 274, 131, 125, [], [], "1"),
            "advance|21|20|10|9": row(131, 262, 129, 123, miss2, ["8da4a9f0-3d65-4739-8743-bfa4e2585494"], "2"),
            "advance|20|19|10|9": row(137, 274, 131, 125, [], [], "3"),
            "advance|20|20|10|9": row(134, 268, 131, 124, [], ["12c0df08-1931-48e7-bf4f-469805196c27"], "4"),
            "wait|21|19|10|9": row(137, 274, 131, 124, [], [], "5"),
            "wait|21|20|10|9": row(131, 261, 131, 123, [], ["8da4a9f0-3d65-4739-8743-bfa4e2585494"], "6"),
            "wait|20|19|10|9": row(137, 274, 131, 124, [], [], "7"),
            "wait|20|20|10|9": row(136, 273, 131, 124, [], ["12c0df08-1931-48e7-bf4f-469805196c27"], "8"),
        },
    }


class TestVerifyDockIdentity(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        self.snap_path = self.root / "snapshot.json"
        self.paired_path = self.root / "paired.json"
        self.dataset_dir = self.root / "dataset"
        self.dataset_dir.mkdir()
        self.snap_path.write_text(json.dumps({"orders": [], "lots": []}), encoding="utf-8")
        self.paired_path.write_text(json.dumps({"receipt": {"id": "r1"}}), encoding="utf-8")

        self.pkt = _sample_packet()
        self.pkt_sha = packet_sha256(self.pkt)
        self.expected = _sample_identity(self.pkt_sha)

    def tearDown(self):
        self.tmp.cleanup()

    def _run_cli(self, extra_args: list[str], build_fn=None, packet_fn=None, paired_arg=None, stdin_bytes: bytes | None = None):
        stub_mod = types.ModuleType("rushproof.dock_identity")
        stub_mod.build_identity = build_fn or (lambda pkt, fefo: copy.deepcopy(self.expected))

        argv = [
            "--snapshot", str(self.snap_path),
            "--dataset", str(self.dataset_dir),
            "--paired", paired_arg if paired_arg is not None else str(self.paired_path),
            *extra_args,
        ]
        out, err = io.StringIO(), io.StringIO()
        code = 0
        patches = [
            mock.patch.dict(sys.modules, {"rushproof.dock_identity": stub_mod}),
            mock.patch.object(verify_dock_identity, "build_packet", side_effect=packet_fn or (lambda s, d, p: self.pkt)),
            mock.patch.object(verify_dock_identity, "original_fefo_ids", return_value={"o1"}),
        ]
        if stdin_bytes is not None:
            fake_stdin = types.SimpleNamespace(buffer=io.BytesIO(stdin_bytes))
            patches.append(mock.patch.object(sys, "stdin", fake_stdin))

        with redirect_stdout(out), redirect_stderr(err):
            for p in patches:
                p.start()
            try:
                verify_dock_identity.main(argv)
            except SystemExit as exc:
                code = exc.code if isinstance(exc.code, int) else 1
            finally:
                for p in reversed(patches):
                    p.stop()
        return code, out.getvalue(), err.getvalue()

    def test_lazy_import_of_dock_identity_and_reused_helpers(self):
        src = pathlib.Path(verify_dock_identity.__file__).read_text(encoding="utf-8")
        tree = ast.parse(src)
        for node in tree.body:
            if isinstance(node, ast.ImportFrom) and node.module == "rushproof.dock_identity":
                self.fail("rushproof.dock_identity must be imported lazily inside a function")
            if isinstance(node, ast.Import):
                for alias in node.names:
                    self.assertNotEqual(alias.name, "rushproof.dock_identity")
        reused = set()
        for node in tree.body:
            if isinstance(node, ast.ImportFrom) and node.module == "scripts.verify_dock_example":
                reused.update(a.name for a in node.names)
        self.assertTrue({"build_packet", "original_fefo_ids"}.issubset(reused))

    def test_json_output_is_canonical_and_clean(self):
        code, out, err = self._run_cli(["--json"])
        self.assertEqual(code, 0, err)
        self.assertEqual(err, "")
        parsed = json.loads(out)
        self.assertEqual(parsed, self.expected)
        self.assertEqual(out.strip(), json.dumps(self.expected, sort_keys=True, separators=(",", ":")))

    def test_paired_stdin_works_and_rejects_bad_stdin(self):
        good_bytes = json.dumps({"receipt": {"id": "from-stdin"}}).encode("utf-8")
        code, out, err = self._run_cli(["--json"], paired_arg="-", stdin_bytes=good_bytes)
        self.assertEqual(code, 0, err)
        self.assertEqual(json.loads(out), self.expected)

        # Duplicate key on stdin must be rejected
        dup_bytes = b'{"receipt":{"id":"a"},"receipt":{"id":"b"}}'
        code, out, err = self._run_cli(["--json"], paired_arg="-", stdin_bytes=dup_bytes)
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")
        self.assertIn("Dock identity rejected", err)

        # Oversized stdin (>512 KiB) must be rejected
        big_bytes = b" " * (512 * 1024 + 5)
        code, out, _ = self._run_cli(["--json"], paired_arg="-", stdin_bytes=big_bytes)
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")

    def test_default_english_output_style_and_computed_values(self):
        code, out, err = self._run_cli([])
        self.assertEqual(code, 0, err)
        self.assertEqual(err, "")
        self.assertNotIn("\u2014", out)
        self.assertNotIn(";", out)
        self.assertNotIn("byte-for-byte", out)
        self.assertIn("Wait without physical confirmation", out)
        self.assertIn("never dispatch", out)
        self.assertIn("117 PART001 available 2026-12-15 exp. 2027-01-13", out)
        self.assertIn("9 PART004 exp. 2027-01-10 slipping from 2026-12-19 to 2026-12-20", out)
        self.assertIn("21 days left", out)
        self.assertIn("strict >21", out)
        self.assertIn("inclusive >=21", out)
        self.assertIn("2026-12-17", out)
        self.assertIn("loses 2 reference orders (50e1fd5c, 846732b0)", out)
        self.assertIn(self.pkt_sha[:12], out)
        self.assertNotIn(self.pkt_sha, out)

        # Verify drop count is computed dynamically (not hardcoded to 2)
        one_miss = copy.deepcopy(self.expected)
        one_miss["cases"]["advance|21|20|10|9"]["previous_131_missing"] = ["50e1fd5c-cc22-4c90-be89-cb95d2ae6820"]
        one_miss["cases"]["advance|21|20|10|9"]["reference_131"] = 130
        code, out2, err2 = self._run_cli([], build_fn=lambda pkt, fefo: copy.deepcopy(one_miss))
        self.assertEqual(code, 0, err2)
        self.assertIn("loses 1 reference order (50e1fd5c)", out2)

    def test_check_accepts_reordered_keys_and_rejects_tamper_duplicate_nonfinite_and_missing(self):
        # Different key order + pretty formatting must be accepted by typed canonical comparison
        reordered = dict(reversed(list(self.expected.items())))
        reordered["cases"] = dict(reversed(list(self.expected["cases"].items())))
        good = self.root / "reordered.json"
        good.write_text(json.dumps(reordered, indent=2, sort_keys=False) + "\n", encoding="utf-8")
        code, out, err = self._run_cli(["--check", str(good)])
        self.assertEqual(code, 0, err)
        self.assertIn("Checked receipt matches reconstructed canonical JSON", out)
        self.assertNotIn("byte-for-byte", out)

        # Tampered reference_131
        bad_val = copy.deepcopy(self.expected)
        bad_val["cases"]["advance|21|20|10|9"]["reference_131"] = 131
        p_tamper = self.root / "tamper.json"
        p_tamper.write_text(json.dumps(bad_val), encoding="utf-8")
        code, out, err = self._run_cli(["--check", str(p_tamper), "--json"])
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")
        self.assertIn("Dock identity rejected", err)

        # Bool in place of int
        bad_bool = copy.deepcopy(self.expected)
        bad_bool["cases"]["advance|21|20|10|9"]["orders"] = True
        p_bool = self.root / "bool.json"
        p_bool.write_text(json.dumps(bad_bool), encoding="utf-8")
        code, out, _ = self._run_cli(["--check", str(p_bool)])
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")

        # Duplicate JSON key
        raw_good = json.dumps(self.expected, sort_keys=True)
        p_dup = self.root / "dup.json"
        p_dup.write_text(raw_good[:-1] + ',"format":"rushproof_dock_identity_v1"}', encoding="utf-8")
        code, out, _ = self._run_cli(["--check", str(p_dup)])
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")

        # Non-finite constant (NaN)
        p_nan = self.root / "nan.json"
        p_nan.write_text(raw_good.replace("274", "NaN", 1), encoding="utf-8")
        code, out, _ = self._run_cli(["--check", str(p_nan)])
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")

        # Missing check file
        code, out, _ = self._run_cli(["--check", str(self.root / "does-not-exist.json")])
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")

        # Missing snapshot source
        self.snap_path.unlink()
        code, out, _ = self._run_cli(["--json"])
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")

    def test_rejects_engine_value_error_and_packet_refused(self):
        code, out, err = self._run_cli([], build_fn=lambda *a: (_ for _ in ()).throw(ValueError("bad pin")))
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")
        self.assertIn("Dock identity rejected", err)

        code, out, err = self._run_cli([], packet_fn=lambda *a: (_ for _ in ()).throw(PacketRefused("bad csv")))
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")
        self.assertIn("bad csv", err)


if __name__ == "__main__":
    unittest.main()
