import json
from pathlib import Path
from unittest import TestCase

from rushproof.explain import explain


class GrokExplainTests(TestCase):
    def _load(self, name):
        return json.loads((Path(__file__).parent / "fixtures" / name).read_text())

    def test_committed_stock_shows_shortage_after_candidate(self):
        snap = self._load("committed.json")
        # Baseline accepts held; candidate accepts new instead (displaces held)
        baseline = [{"order_id": "held", "lot_id": "cookie-committed", "quantity": 3}]
        candidate = [{"order_id": "new", "lot_id": "cookie-committed", "quantity": 4}]
        result = explain(snap, baseline, candidate)
        self.assertEqual(result["gained_order_ids"], ["new"])
        self.assertEqual(result["displaced_order_ids"], ["held"])
        self.assertIn("held", result["shortages"])
        self.assertEqual(result["shortages"]["held"]["cookie"], 2)

    def test_edge_expiry_ineligible_lot_causes_shortage(self):
        snap = self._load("edge_expiry.json")
        # Edge lot expires exactly at cutoff (ship_by + 21d = 2027-01-02) so ineligible
        baseline = []
        candidate = [{"order_id": "edge", "lot_id": "bark-ok", "quantity": 1}]
        result = explain(snap, baseline, candidate)
        self.assertEqual(result["gained_order_ids"], ["edge"])
        self.assertEqual(result["shortages"], {})
        snap["lots"] = [lot for lot in snap["lots"] if lot["id"] == "bark-edge"]
        rejected = explain(snap, [], [])
        self.assertEqual(rejected["shortages"]["edge"], {"bark": 1})

    def test_missing_ingredient_reports_bark_shortage(self):
        snap = self._load("missing.json")
        baseline = []
        candidate = []  # neither accepts
        result = explain(snap, baseline, candidate)
        self.assertEqual(result["unattended_order_ids"], ["incomplete"])
        self.assertEqual(result["shortages"]["incomplete"], {"bark": 1})

    def test_tie_reports_both_or_neither_consistently(self):
        snap = self._load("tie.json")
        baseline = [{"order_id": "a", "lot_id": "cookie-shared", "quantity": 2}]
        candidate = [{"order_id": "b", "lot_id": "cookie-shared", "quantity": 2}]
        result = explain(snap, baseline, candidate)
        self.assertEqual(result["gained_order_ids"], ["b"])
        self.assertEqual(result["displaced_order_ids"], ["a"])
        self.assertIn("a", result["shortages"])
        self.assertEqual(result["shortages"]["a"]["cookie"], 2)
