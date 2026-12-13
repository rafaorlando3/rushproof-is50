"""Verify the operator example as a separate, fixed rehearsal of PART001."""
import hashlib
import json
import os
from pathlib import Path
import unittest

from rushproof.daily_fefo import arrival_receipt
from rushproof.partial_frontier import _Case, plan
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
        # When only six arrive, replay the same stock and derive the date from the displaced order.
        def option(defer):
            return plan(Path(os.environ["IS50_DATASET"]), units=6, policy=receipt["policy"],
                        available=receipt["available"], expiry=receipt["expiry"], allow_deferral=defer)

        alternative = option(True)
        displaced, = alternative["deferred"]
        evidence["partial"] = dict(units=6, keep=option(False), defer=alternative,
                                   deferred_due=case["orders"][displaced]["CommittedShipDate"][:10])
        # Counts alone cannot prove whether the same promises survive without the shipment.
        replay = _Case(Path(os.environ["IS50_DATASET"]), receipt["policy"])
        self.assertEqual(replay.original, case["base"])
        kept = {}
        for name in ("keep", "defer"):
            branch = evidence["partial"][name]
            originals = replay.original - set(branch["deferred"])
            completed, _ = replay.run(originals | set(branch["added"]), None)
            self.assertEqual(len(completed), branch["replay_without"])
            self.assertEqual(completed & replay.original, originals)
            kept[name] = len(completed & replay.original)
        evidence["partial"]["replay_original"] = kept
        expected = json.dumps(evidence, sort_keys=True, separators=(",", ":")) + "\n"
        self.assertEqual(expected.encode(), (ASSETS / "arrival-example.json").read_bytes())
