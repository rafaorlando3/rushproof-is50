"""Keep the installed inspection reproducible from the published case inputs."""
import os
from pathlib import Path
import unittest

from rushproof.inspection_case import INPUTS_SHA256, ROOT, checked_receipt, reconstruct
from rushproof.inspection_inputs import compact, encode
from rushproof.triage import json_sha256
from scripts.verify_inspection import read_json


class InspectionPackageTests(unittest.TestCase):
    def test_packaged_inputs_derived_from_the_same_pinned_files(self):
        names = ("case.json", "receipts/strict.json", "receipts/inclusive.json",
                 "receipts/paired-promises.json")
        subset = compact(*(read_json(ROOT / "judge-demo" / name) for name in names))
        selection = read_json(ROOT / "rushproof/inspection_selection.json")
        self.assertEqual(subset["sources"], selection["demo_sha256"])
        self.assertEqual(json_sha256(subset), INPUTS_SHA256)
        raw = (ROOT / "rushproof/inspection_inputs.json").read_bytes()
        self.assertEqual(raw.replace(b"\r\n", b"\n"), encode(subset))
        self.assertLessEqual(len(raw), 16 * 1024)
        self.assertEqual(set(subset["receipt"]), {"id", "sku", "available_on", "expires_on", "quantity"})

    def test_unexpected_package_is_refused_even_when_website_is_present(self):
        def corrupted(path):
            obj = read_json(path)
            if path.name == "inspection_inputs.json":
                obj["protected_order_ids"].reverse()
            return obj

        with self.assertRaisesRegex(ValueError, "Unexpected inspection input"):
            reconstruct({}, "inclusive", "RushProof", corrupted, installed=True)

    def test_checkout_never_switches_to_installed_inputs(self):
        def missing(path):
            if "judge-demo" in path.parts:
                raise FileNotFoundError(path.name)
            return read_json(path)

        with self.assertRaises(FileNotFoundError):
            reconstruct({}, "strict", "FEFO", missing)

    @unittest.skipUnless(os.getenv("IS50_JUDGE_SNAPSHOT"), "set IS50_JUDGE_SNAPSHOT to the demo SCO export")
    def test_installed_matches_checkout_including_full_order_identities(self):
        snap = read_json(Path(os.environ["IS50_JUDGE_SNAPSHOT"]))

        def without_website(path):
            self.assertNotIn("judge-demo", path.parts)
            return read_json(path)

        for policy in ("strict", "inclusive"):
            for name in ("RushProof", "FEFO"):
                with self.subTest(policy=policy, portfolio=name):
                    expected = checked_receipt(snap, policy, name, read_json)
                    installed = checked_receipt(snap, policy, name, without_website, installed=True)
                    self.assertEqual(json_sha256(installed), json_sha256(expected))
                    self.assertIs(installed["physical_expiry_confirmed"], False)
                    self.assertIs(installed["release_allowed"], False)
