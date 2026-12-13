"""Receipt-efficiency ordering for the individual editable receipt: only when strictly better on risk."""

from copy import deepcopy
from datetime import date
import json
import os
from pathlib import Path
import unittest
from unittest import mock

from rushproof.operator_receipt import simulate_operator_receipt, tie_break_operator_receipt
from rushproof.recovery import PreparedRecovery
from rushproof.triage import json_sha256
from scripts.verify_recovery_receipt import verify_receipt
from tests.test_operator_tie import CURRENT, PROPOSAL, SHIP_BY, TARGET, FEFO17, FEFO19, ALT20, LATE22, sim

ROUND = Path(os.environ["IS50_EFFICIENCY_DATA"]) if os.environ.get("IS50_EFFICIENCY_DATA") else None
TIE = Path(os.environ["IS50_TIE_DATA"]) if os.environ.get("IS50_TIE_DATA") else None
SECOND = "60061e07-6ec0-4b56-b22d-9fd101907bf2"


class FakePrepared:
    supports_receipt_efficiency = True

    def __init__(self, selected, efficient):
        self.selected, self.efficient, self.calls = selected, efficient, []

    def simulate(self, *, order_id, proposal, alternate_coverage=False, receipt_efficiency=False):
        self.calls.append("efficiency" if receipt_efficiency else alternate_coverage)
        if receipt_efficiency:
            return self.efficient
        return self.selected  # the deadline plan equals the current one, so the tie-break keeps it


def choose(efficient, selected=CURRENT, proposal=PROPOSAL, ship_by=SHIP_BY):
    prepared = FakePrepared(selected, efficient)
    return simulate_operator_receipt(prepared, TARGET, proposal, ship_by), prepared


class EfficiencyRuleTests(unittest.TestCase):
    def test_switches_only_with_strictly_lower_risk_and_no_new_loss(self):
        better = sim([TARGET, ALT20], [FEFO17, FEFO19], 116420, result_plan_sha256="f" * 64)
        self.assertIs(choose(better)[0], better)
        earlier = sim([TARGET, FEFO19], [FEFO17], 116429)
        self.assertIs(choose(earlier)[0], earlier, "fewer FEFO losses and earlier dates also qualify")

    def test_keeps_the_selected_plan_otherwise(self):
        cases = {
            "missing target": sim([FEFO17, ALT20], [FEFO19], 116400),
            "equal risk": sim([TARGET, ALT20], [FEFO17, FEFO19], 116430, result_plan_sha256="f" * 64),
            "more risk": sim([TARGET, ALT20], [FEFO17, FEFO19], 116431, result_plan_sha256="f" * 64),
            "new FEFO loss": sim([TARGET, ALT20], [FEFO17, FEFO19, LATE22], 116400),
            "fewer orders": sim([TARGET], [FEFO17, FEFO19], 116400, total=97),
            "more orders": sim([TARGET, ALT20, LATE22], [FEFO17, FEFO19], 116400, total=99),
            "later dates": sim([TARGET, LATE22], [FEFO17, FEFO19], 116400),
            "violations": sim([TARGET, ALT20], [FEFO17, FEFO19], 116400, violations=["x"]),
            "other reference": sim([TARGET, ALT20], [FEFO17, FEFO19], 116400, reference_plan_sha256="e" * 64),
            "other reservations": sim([TARGET, ALT20], [FEFO17, FEFO19], 116400, protected_order_ids=["P1"]),
            "strategy mark": sim([TARGET, ALT20], [FEFO17, FEFO19], 116400, allocation_strategy="x"),
        }
        tampered = deepcopy(sim([TARGET, ALT20], [FEFO17, FEFO19], 116400))
        tampered["after"]["remaining_at_risk"] = 1
        cases["stale hash"] = tampered
        for name, efficient in cases.items():
            with self.subTest(name):
                chosen, _ = choose(efficient)
                self.assertIs(chosen, CURRENT)

    def test_no_efficiency_run_without_a_receipt_lot_or_support(self):
        chosen, prepared = choose(None, proposal={"kind": "reallocate"})
        self.assertIs(chosen, CURRENT)
        self.assertNotIn("efficiency", prepared.calls)
        prepared = FakePrepared(CURRENT, None)
        prepared.supports_receipt_efficiency = False
        self.assertIs(simulate_operator_receipt(prepared, TARGET, PROPOSAL, SHIP_BY), CURRENT)
        self.assertNotIn("efficiency", prepared.calls)

    def test_simulator_refuses_mixed_strategies(self):
        from tests.test_editable_receipt import NATIVE_SNAPSHOT
        prepared = PreparedRecovery(NATIVE_SNAPSHOT, priority_sku="PART001", protected_order_ids=None)
        with self.assertRaisesRegex(ValueError, "single receipt lot"):
            prepared.simulate(order_id="B", proposal=PROPOSAL, alternate_coverage=True, receipt_efficiency=True)
        with self.assertRaisesRegex(ValueError, "single receipt lot"):
            prepared.simulate(order_id="B", proposal={"kind": "reallocate"}, receipt_efficiency=True)


class ReplayCompatibilityTests(unittest.TestCase):
    def test_older_selections_replay_exactly_and_tampering_fails(self):
        from tests.test_operator_tie_replay import _case
        snapshot, service = _case()
        inputs = {"quantity": 3, "arrival": "2026-12-11", "expiry": "2027-01-10"}
        receipt = service.rehearse("B", inputs)
        self.assertNotIn("legacy_operator_plan", verify_receipt(receipt, snapshot))

        def newer(prepared, order_id, proposal, ship_by):
            result = simulate_operator_receipt(prepared, order_id, proposal, ship_by)
            return {**result, "reason": "a later rule chose another plan"}

        # A receipt from the 1bd6906 selection still replays exactly when the current rule differs.
        with mock.patch("scripts.verify_recovery_receipt.simulate_operator_receipt", newer):
            replay = verify_receipt(receipt, snapshot)
        self.assertTrue(replay["legacy_operator_plan"])

        forged = deepcopy(receipt)
        simulation = forged["scenario"]["simulation"]
        simulation["after"]["remaining_at_risk"] -= 1
        simulation["simulation_sha256"] = json_sha256({k: v for k, v in simulation.items() if k != "simulation_sha256"})
        with self.assertRaises(ValueError):
            verify_receipt(forged, snapshot)


def _dated(data):
    return {row["id"]: row["ship_by"] for row in data["original"]["orders"]}


def _cumulative_ok(chosen, base, ship_by):
    dates = {o: date.fromisoformat(ship_by[o]) for o in set(chosen) | set(base)}
    return all(sum(dates[o] <= d for o in chosen) >= sum(dates[o] <= d for o in base) for d in set(dates.values()))


@unittest.skipUnless(ROUND is not None and all((ROUND / name).is_file() for name in ("21.json", "20.json", "frontier6.json")),
                     "set IS50_EFFICIENCY_DATA to the captured efficiency inputs")
class CapturedEfficiencyTests(unittest.TestCase):
    """Snapshot c8b3f84a, PART001 receipt on 11/12 with a hypothetical 13/01 expiry."""

    def run_case(self, data, units):
        proposal = deepcopy(data["proposal"])
        proposal["lot"]["quantity"] = units
        prepared = PreparedRecovery(data["original"], priority_sku="PART001", protected_order_ids=None)
        ship_by = _dated(data)
        selected = tie_break_operator_receipt(prepared, data["target"], proposal, ship_by)
        chosen = simulate_operator_receipt(prepared, data["target"], proposal, ship_by)
        self.assertEqual(chosen, simulate_operator_receipt(prepared, data["target"], proposal, ship_by), "deterministic")
        return selected, chosen, ship_by

    def test_six_units_select_the_witness_in_both_policies(self):
        frontier = json.loads((ROUND / "frontier6.json").read_text())
        for name, rule, total, risk, before in (("21.json", 21, 101, 116402, 116432), ("20.json", 20, 106, 116319, 116349)):
            with self.subTest(name):
                data = json.loads((ROUND / name).read_text())
                self.assertEqual(data["target"], SECOND)
                selected, chosen, _ = self.run_case(data, 6)
                self.assertEqual(selected["after"]["remaining_at_risk"], before)
                self.assertEqual(chosen["after"], {"complete_orders": total, "remaining_at_risk": risk, "target_complete": True})
                witness = next(r for r in frontier if r["rule"] == rule and r["risk"] == risk)
                self.assertEqual(chosen["recovered_order_ids"], sorted(witness["orders"]))
                self.assertEqual(chosen["covered_by_same_input_fefo_only"], sorted(witness["lost"]))
                self.assertEqual(chosen["violations"], [])
                self.assertNotIn("allocation_strategy", chosen)

    def test_three_units_keep_the_current_choice(self):
        for name, risk in (("21.json", 116441), ("20.json", 116358)):
            with self.subTest(name):
                data = json.loads((ROUND / name).read_text())
                selected, chosen, _ = self.run_case(data, 3)
                self.assertEqual(chosen, selected)
                self.assertEqual(chosen["after"]["remaining_at_risk"], risk)
                self.assertIn(FEFO19, chosen["recovered_order_ids"])

    @unittest.skipUnless(TIE is not None and all((TIE / name).is_file() for name in ("21.json", "20.json")),
                         "set IS50_TIE_DATA to the captured comparison inputs")
    def test_other_quantities_and_baskets_never_switch_without_strict_gain(self):
        sources = [json.loads((ROUND / n).read_text()) for n in ("21.json", "20.json")]
        sources += [json.loads((TIE / n).read_text()) for n in ("21.json", "20.json")]
        switched = []
        for data in sources:
            for units in range(1, 9):
                selected, chosen, ship_by = self.run_case(data, units)
                if chosen is selected or chosen == selected:
                    continue
                switched.append((data["target"][:8], data["original"]["min_shelf_life_days"], units))
                self.assertEqual(chosen["after"]["complete_orders"], selected["after"]["complete_orders"])
                self.assertLess(chosen["after"]["remaining_at_risk"], selected["after"]["remaining_at_risk"])
                self.assertLessEqual(set(chosen["covered_by_same_input_fefo_only"]),
                                     set(selected["covered_by_same_input_fefo_only"]))
                self.assertTrue(_cumulative_ok(chosen["recovered_order_ids"], selected["recovered_order_ids"], ship_by))
                self.assertEqual(chosen["violations"], [])
        self.assertIn((SECOND[:8], 21, 6), switched)
        self.assertIn((SECOND[:8], 20, 6), switched)
        for data in sources[2:]:
            _, chosen, _ = self.run_case(data, 3)
            self.assertIn(FEFO19, chosen["recovered_order_ids"], "5dd8951b keeps its 19/12 partner")


if __name__ == "__main__":
    unittest.main()
