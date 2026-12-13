"""Exact one- or two-order swaps after the individual receipt selection: only when strictly better."""

from copy import deepcopy
import json
import os
from pathlib import Path
import unittest
from unittest import mock

from rushproof import operator_receipt as op
from rushproof.recovery import PreparedRecovery
from rushproof.triage import json_sha256
from scripts.verify_recovery_receipt import verify_receipt
from tests.test_operator_tie import PROPOSAL, TARGET, sim

DATA = Path(os.environ["IS50_EXCHANGE_DATA"]) if os.environ.get("IS50_EXCHANGE_DATA") else None
A1, A2, A3 = "a1000000-0000-4000-8000-000000000001", "a2000000-0000-4000-8000-000000000002", "a3000000-0000-4000-8000-000000000003"
F1, F2 = "f1000000-0000-4000-8000-000000000001", "f2000000-0000-4000-8000-000000000002"
SHIP = {TARGET: "2026-12-17", A1: "2026-12-20", A2: "2026-12-21", A3: "2026-12-18", F1: "2026-12-18", F2: "2026-12-19"}
SELECTED = sim([TARGET, A1, A2], [F1, F2], 100)


def swap(extras, fefo_only, risk, **override):
    return sim([TARGET, *extras], fefo_only, risk, **override)


class FakeExchange:
    supports_receipt_exchange = True

    def __init__(self, results, supply=None, demand=None):
        self.results, self.calls = results, []
        self.supply = {"PART001": 1000} if supply is None else supply
        self.demand = demand

    def exchange_capacity(self, proposal):
        demand = self.demand or {i: {"PART001": 1} for i in (TARGET, A1, A2, A3, F1, F2)}
        return self.supply, demand

    def simulate(self, *, order_id, proposal, exchange_order_ids=None, **_):
        self.calls.append(exchange_order_ids)
        return self.results.get(exchange_order_ids, sim([TARGET], [], 1, status="blocked"))


def run(results, selected=SELECTED, ship_by=SHIP, proposal=PROPOSAL, **fake):
    prepared = FakeExchange(results, **fake)
    return op.exchange_operator_receipt(prepared, TARGET, proposal, ship_by, selected), prepared


class ExchangeRuleTests(unittest.TestCase):
    def test_prefers_fewer_fefo_losses_then_lower_risk(self):
        one = swap([A2, F1], [F2], 98)          # A1 out, F1 in
        two = swap([F1, F2], [], 99)          # A1, A2 out, F1, F2 in
        chosen, _ = run({frozenset({A2, F1}): one, frozenset({F1, F2}): two})
        self.assertIs(chosen, two, "both FEFO promises back outrank a slightly larger risk cut")
        cheaper = swap([A2, F1], [F2], 90)
        chosen, _ = run({frozenset({A2, F1}): cheaper, frozenset({A1, F1}): swap([A1, F1], [F2], 95)})
        self.assertIs(chosen, cheaper)

    def test_keeps_the_selection_otherwise(self):
        key = frozenset({A2, F1})
        cases = {
            "equal risk": swap([A2, F1], [F2], 100),
            "more risk": swap([A2, F1], [F2], 101),
            "allocator missed an order": swap([A2], [F1, F2], 90, total=97),
            "plan is not the intended set": swap([A2, A3], [F2], 90),
            "losses not a proper subset": swap([A2, F1], [F1, F2], 90),
            "other reference": swap([A2, F1], [F2], 90, reference_plan_sha256="e" * 64),
            "violations": swap([A2, F1], [F2], 90, violations=["x"]),
        }
        stale = deepcopy(swap([A2, F1], [F2], 90))
        stale["after"]["remaining_at_risk"] = 1
        cases["stale hash"] = stale
        for name, trial in cases.items():
            with self.subTest(name):
                self.assertIs(run({key: trial})[0], SELECTED)

    def test_date_prefilter_skips_swaps_that_move_promises_later(self):
        late = {**SHIP, F1: "2026-12-22", F2: "2026-12-23"}
        chosen, prepared = run({frozenset({A2, F1}): swap([A2, F1], [F2], 1)}, ship_by=late)
        self.assertIs(chosen, SELECTED)
        self.assertEqual(prepared.calls, [], "no simulation when every swap would move a promise later")

    def test_capacity_prefilter_skips_swaps_that_cannot_fit(self):
        demand = {TARGET: {"PART001": 2}, A1: {"PART001": 1}, A2: {"PART001": 1}, A3: {"PART001": 1},
                  F1: {"PART001": 5}, F2: {"PART001": 5}}
        chosen, prepared = run({}, supply={"PART001": 4}, demand=demand)
        self.assertIs(chosen, SELECTED)
        self.assertEqual(prepared.calls, [], "FEFO orders needing 5 units cannot replace 1-unit orders in 4 units")

    def test_only_a_confirmed_receipt_lot_is_exchanged(self):
        chosen, prepared = run({}, proposal={"kind": "reallocate"})
        self.assertIs(chosen, SELECTED)
        self.assertEqual(prepared.calls, [])

    def test_cost_is_bounded_lazily_and_deterministic(self):
        plan = [f"b{i:07d}-0000-4000-8000-000000000000" for i in range(12)]
        fefo = [f"c{i:07d}-0000-4000-8000-000000000000" for i in range(12)]
        ship = {TARGET: "2026-12-17", **{i: "2026-12-22" for i in plan}, **{i: "2026-12-18" for i in fefo}}
        demand = {i: {"PART001": 1} for i in (TARGET, *plan, *fefo)}
        selected = sim([TARGET, *plan], fefo, 100)
        scanned = op.exchange_candidates(selected, TARGET, ship, {"PART001": 1000}, demand)
        self.assertFalse(isinstance(scanned, (list, tuple)), "candidates are generated lazily")
        self.assertLessEqual(sum(1 for _ in scanned), op.EXCHANGE_SCAN_LIMIT, "raw combinations are capped")
        first = run({}, selected=selected, ship_by=ship, demand=demand)[1].calls
        second = run({}, selected=selected, ship_by=ship, demand=demand)[1].calls
        self.assertEqual(len(first), op.EXCHANGE_LIMIT)
        self.assertEqual(first, second)
        self.assertTrue(all(len(extras) == 12 for extras in first), "two-for-two swaps are tried first")

    def test_needs_support_dates_and_a_sound_selection(self):
        prepared = FakeExchange({})
        prepared.supports_receipt_exchange = False
        self.assertIs(op.exchange_operator_receipt(prepared, TARGET, PROPOSAL, SHIP, SELECTED), SELECTED)
        self.assertEqual(prepared.calls, [])
        self.assertIs(run({}, ship_by={k: v for k, v in SHIP.items() if k != F2})[0], SELECTED)
        blocked = sim([TARGET], [], 1, status="blocked")
        chosen, prepared = run({}, selected=blocked)
        self.assertIs(chosen, blocked)
        self.assertEqual(prepared.calls, [])

    def test_simulator_validates_the_exact_set(self):
        from tests.test_editable_receipt import NATIVE_SNAPSHOT
        prepared = PreparedRecovery(NATIVE_SNAPSHOT, priority_sku="PART001", protected_order_ids=None)
        for bad in ({"exchange_order_ids": {"A"}}, {"exchange_order_ids": frozenset(), "alternate_coverage": True},
                    {"exchange_order_ids": frozenset(), "receipt_efficiency": True}):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "exact order set"):
                prepared.simulate(order_id="B", proposal=PROPOSAL, **bad)
        with self.assertRaisesRegex(ValueError, "unreserved orders other than the target"):
            prepared.simulate(order_id="B", proposal={"kind": "reallocate"}, exchange_order_ids=frozenset({"B"}))


class ExchangeReplayTests(unittest.TestCase):
    def test_every_generation_replays_exactly_and_forgeries_fail(self):
        from tests.test_operator_tie_replay import _case
        snapshot, service = _case()
        inputs = {"quantity": 3, "arrival": "2026-12-11", "expiry": "2027-01-10"}
        receipt = service.rehearse("B", inputs)
        self.assertNotIn("legacy_operator_plan", verify_receipt(receipt, snapshot))

        def later(prepared, order_id, proposal, ship_by):
            return {**op.simulate_operator_receipt(prepared, order_id, proposal, ship_by), "reason": "later rule"}

        with mock.patch("scripts.verify_recovery_receipt.simulate_operator_receipt", later):
            self.assertTrue(verify_receipt(receipt, snapshot)["legacy_operator_plan"], "996a28c-era receipt")
        forged = deepcopy(receipt)
        simulation = forged["scenario"]["simulation"]
        simulation["after"]["remaining_at_risk"] -= 1
        simulation["simulation_sha256"] = json_sha256({k: v for k, v in simulation.items() if k != "simulation_sha256"})
        with self.assertRaises(ValueError):
            verify_receipt(forged, snapshot)


@unittest.skipUnless(DATA is not None and (DATA / "21.json").is_file() and (DATA / "20.json").is_file(),
                     "captured troca-2201/qa inputs are not available (set IS50_EXCHANGE_DATA)")
class CapturedExchangeTests(unittest.TestCase):
    """Snapshot c8b3f84a, PART001 receipt on 11/12; quantity and expiry are hypotheses."""

    def run_case(self, name, quantity, expiry):
        data = json.loads((DATA / name).read_text())
        proposal = deepcopy(data["proposal"])
        proposal["lot"].update(quantity=quantity, expires_on=expiry)
        prepared = PreparedRecovery(data["original"], priority_sku="PART001", protected_order_ids=None)
        ship_by = {row["id"]: row["ship_by"] for row in data["original"]["orders"]}
        selected = op.efficiency_operator_receipt(prepared, data["target"], proposal, ship_by)
        calls = []
        original = prepared.simulate

        def counted(**kwargs):
            calls.append(kwargs.get("exchange_order_ids"))
            return original(**kwargs)

        with mock.patch.object(prepared, "simulate", side_effect=counted):
            chosen = op.exchange_operator_receipt(prepared, data["target"], proposal, ship_by, selected)
        self.assertEqual(chosen, op.exchange_operator_receipt(
            prepared, data["target"], proposal, ship_by, selected), "deterministic exchange")
        final = op.simulate_operator_receipt(prepared, data["target"], proposal, ship_by)
        self.assertEqual(final, op.simulate_operator_receipt(
            prepared, data["target"], proposal, ship_by), "deterministic final plan")
        if final != chosen:
            self.assertTrue(op._intact(final, data["target"]))
            self.assertEqual(final["after"]["complete_orders"], chosen["after"]["complete_orders"])
            self.assertLess(final["after"]["remaining_at_risk"], chosen["after"]["remaining_at_risk"])
            self.assertLess(set(final["covered_by_same_input_fefo_only"]), set(chosen["covered_by_same_input_fefo_only"]))
            self.assertTrue(op._never_fewer_by_date(
                set(final["recovered_order_ids"]), set(chosen["recovered_order_ids"]), ship_by))
        self.assertLessEqual(len(calls), op.EXCHANGE_LIMIT)
        return selected, final, ship_by

    def test_strict_58_restores_two_fefo_promises_with_less_risk(self):
        selected, chosen, ship_by = self.run_case("21.json", 58, "2027-01-11")
        self.assertEqual((selected["after"]["complete_orders"], selected["after"]["remaining_at_risk"]), (123, 116132))
        self.assertEqual(chosen["after"], {"complete_orders": 123, "remaining_at_risk": 116130, "target_complete": True})
        self.assertEqual([i[:8] for i in chosen["covered_by_same_input_fefo_only"]], ["b6e91426"])
        out = sorted(i[:8] for i in set(selected["recovered_order_ids"]) - set(chosen["recovered_order_ids"]))
        back = sorted(i[:8] for i in set(chosen["recovered_order_ids"]) - set(selected["recovered_order_ids"]))
        self.assertEqual((out, back), (["57d6d227", "c9929157"], ["c0e8da11", "fc94b526"]))
        verified = DATA / "exchange-witnesses.json"
        if verified.is_file():
            safe = {r["sha"] for r in json.loads(verified.read_text()) if r["d"] == 21 and r["safe"] and not r["current"]}
            self.assertIn(chosen["result_plan_sha256"], safe, "same allocation hash as the certified swap")
        self.assertTrue(op._never_fewer_by_date(set(chosen["recovered_order_ids"]), set(selected["recovered_order_ids"]), ship_by))
        self.assertEqual(chosen["violations"], [])
        self.assertNotIn("allocation_strategy", chosen)

    def test_inclusive_58_keeps_the_selection(self):
        selected, chosen, _ = self.run_case("20.json", 58, "2027-01-11")
        self.assertEqual(chosen, selected)
        self.assertEqual((chosen["after"]["complete_orders"], chosen["after"]["remaining_at_risk"]), (131, 116018))

    def test_other_sizes_only_change_with_the_guarantees(self):
        for name in ("21.json", "20.json"):
            for quantity in (3, 6, 117):
                for expiry in ("2027-01-11", "2027-01-13"):
                    with self.subTest(name=name, quantity=quantity, expiry=expiry):
                        selected, chosen, ship_by = self.run_case(name, quantity, expiry)
                        if chosen == selected:
                            continue
                        self.assertEqual(chosen["after"]["complete_orders"], selected["after"]["complete_orders"])
                        self.assertLess(chosen["after"]["remaining_at_risk"], selected["after"]["remaining_at_risk"])
                        self.assertLess(set(chosen["covered_by_same_input_fefo_only"]),
                                        set(selected["covered_by_same_input_fefo_only"]))
                        self.assertTrue(op._never_fewer_by_date(set(chosen["recovered_order_ids"]),
                                                                set(selected["recovered_order_ids"]), ship_by))


if __name__ == "__main__":
    unittest.main()
