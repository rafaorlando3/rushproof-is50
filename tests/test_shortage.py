import json
from pathlib import Path
from unittest import TestCase

from scripts.first_shortage import evaluate_horizon, make_scenario


class ShortageReplayTests(TestCase):
    def test_horizon_replay_reconciles_the_complete_original_snapshot(self):
        fixture = Path(__file__).parent / "fixtures" / "recovery.json"
        snapshot = json.loads(fixture.read_text())
        scenario = make_scenario(snapshot, 3, 1)
        self.assertEqual(scenario["source"]["cohort"]["first_rejection_id"], "small-a")
        self.assertEqual(scenario["source"]["cohort"]["selected_orders"], 3)
        replay = evaluate_horizon(snapshot, scenario)
        self.assertEqual(replay["baseline"]["complete_orders"], 1)
        self.assertEqual(replay["one_optimized_window_then_fefo"]["complete_orders"], 2)
