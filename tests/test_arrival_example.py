"""Verify the operator example as a separate, fixed rehearsal of PART001."""
import hashlib
import json
import os
from pathlib import Path
import unittest

from rushproof.daily_fefo import arrival_receipt
from scripts.serve_triage import ARRIVAL_EXAMPLE_SHA256, ARRIVAL_SNAPSHOT
from tests.test_daily_fefo_snapshot import build_case, SKU

ASSETS = Path(__file__).resolve().parents[1] / "operator"


class ArrivalExampleTests(unittest.TestCase):
    def test_receiver_and_browser_pin_identical_bytes(self):
        raw = (ASSETS / "arrival-example.json").read_bytes()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), ARRIVAL_EXAMPLE_SHA256)
        self.assertIn(ARRIVAL_EXAMPLE_SHA256, (ASSETS / "arrival-example.js").read_text(encoding="utf-8"))
        horizon = json.loads((ASSETS / "receiving-horizon.json").read_bytes())
        self.assertEqual(horizon["snapshot_sha256"], ARRIVAL_SNAPSHOT)
        receipt = json.loads(raw)["receipt"]
        self.assertIs(receipt["simulation"], True)
        rows = receipt["exposure"]
        self.assertEqual(len({row["id"][:8] for row in rows}), len(rows))
        self.assertEqual([r["pinned"] for r in rows], [r["chronological"] for r in rows])
        self.assertEqual([r["protected"] for r in rows if not r["pinned"]], [4])

    @unittest.skipUnless(os.environ.get("IS50_DATASET"), "Needs the pinned contest CSVs")
    def test_reconstruct_from_verified_contest_data(self):
        case = build_case(Path(os.environ["IS50_DATASET"]), "strict", "2027-01-05")
        self.assertEqual(case["served"], case["base"])
        chosen = case["base"].union(case["added"])
        due = [case["orders"][i]["CommittedShipDate"][:10] for i in chosen]
        case["lots"][-1]["id"] = "hypothetical-7"
        receipt = arrival_receipt(case["rows"], case["lots"], "strict", arrival_id="hypothetical-7")
        evidence = dict(sku=SKU, original=len(case["base"]), total=len(chosen),
                        overdue=sum(day < "2026-12-11" for day in due), receipt=receipt)
        expected = json.dumps(evidence, sort_keys=True, separators=(",", ":")) + "\n"
        self.assertEqual(expected.encode(), (ASSETS / "arrival-example.json").read_bytes())
