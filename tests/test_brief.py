import json
from pathlib import Path
import sys
from unittest import TestCase

from rushproof import baseline, decision, oracle
from rushproof.brief import build_brief
from rushproof.report import compare


class BriefTests(TestCase):
    def setUp(self):
        fixture = Path(__file__).parent / "fixtures" / "recovery.json"
        snapshot = json.loads(fixture.read_text())
        self.report = compare(
            snapshot, baseline.allocate(snapshot), decision.allocate(snapshot),
            oracle.optimal_score(snapshot), snapshot["source"],
        )

    def test_model_prioritizes_verified_findings(self):
        command = [sys.executable, "-c", 'print(\'{"priorities":["verification","fulfilment"]}\')']
        brief = build_brief(self.report, "review", command)
        self.assertEqual(brief["mode"], "ai-verified")
        self.assertEqual([row["id"] for row in brief["findings"]], ["verification", "fulfilment"])
        self.assertIn("Candidate 2; FEFO 1", brief["findings"][1]["text"])

    def test_unknown_key_or_extra_content_falls_back(self):
        for response in (
            {"priorities": ["imaginary", "fulfilment"]},
            {"priorities": ["fulfilment", "fulfilment"]},
            {"priorities": ["scope", "fulfilment"], "text": "unverified"},
        ):
            command = [sys.executable, "-c", "print(" + repr(json.dumps(response)) + ")"]
            brief = build_brief(self.report, "stock", command)
            self.assertEqual(brief["mode"], "deterministic-fallback")
            self.assertEqual(brief["findings"][0]["id"], "expiry")
