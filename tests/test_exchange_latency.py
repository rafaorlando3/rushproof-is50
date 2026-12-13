"""Exchange latency: the screened search must return exactly what the full-simulation search returned."""

from copy import deepcopy
import json
import os
from pathlib import Path
import unittest
from unittest import mock

from rushproof import operator_receipt as op
from rushproof.recovery import PreparedRecovery

DATA = Path(os.environ["IS50_LATENCY_DATA"]) if os.environ.get("IS50_LATENCY_DATA") else None
HAVE = DATA is not None and all((DATA / name).is_file() for name in ("21.json", "20.json", "before-sample.json"))


def reference_exchange(prepared, order_id, proposal, ship_by, selected):
    """The 2bc57e8 search, kept verbatim as the oracle: one full simulation per candidate."""
    if (not op._intact(selected, order_id) or not isinstance(ship_by, dict)
            or proposal.get("kind") != "confirmed_receipt" or not isinstance(proposal.get("lot"), dict)
            or getattr(prepared, "supports_receipt_exchange", False) is not True):
        return selected
    supply, demand = prepared.exchange_capacity(proposal)
    kept = set(selected["recovered_order_ids"]) - {order_id}
    lost = set(selected["covered_by_same_input_fefo_only"])
    best, simulated = None, 0
    for removed, added in op.exchange_candidates(selected, order_id, ship_by, supply, demand):
        if simulated >= op.EXCHANGE_LIMIT:
            break
        simulated += 1
        extras = frozenset((kept - set(removed)) | set(added))
        trial = prepared.simulate(order_id=order_id, proposal=proposal, exchange_order_ids=extras)
        if (
            not op._intact(trial, order_id)
            or any(trial.get(key) != selected.get(key) for key in op._SAME_CONTEXT)
            or trial["after"]["complete_orders"] != selected["after"]["complete_orders"]
            or set(trial["recovered_order_ids"]) != extras | {order_id}
            or not set(trial["covered_by_same_input_fefo_only"]) < lost
            or not op._never_fewer_by_date(set(trial["recovered_order_ids"]), set(selected["recovered_order_ids"]), ship_by)
            or trial["after"]["remaining_at_risk"] >= selected["after"]["remaining_at_risk"]
        ):
            continue
        key = (len(trial["covered_by_same_input_fefo_only"]), trial["after"]["remaining_at_risk"], added, removed)
        if best is None or key < best[0]:
            best = (key, trial)
    return selected if best is None else best[1]


class WithoutScreen:
    """Same prepared recovery, but without the screen: forces the full-simulation fallback."""
    supports_receipt_exchange = True

    def __init__(self, prepared):
        self._prepared = prepared

    def simulate(self, **kwargs):
        return self._prepared.simulate(**kwargs)

    def exchange_capacity(self, proposal):
        return self._prepared.exchange_capacity(proposal)


def load(rule):
    data = json.loads((DATA / f"{rule}.json").read_text())
    snapshot = data["original"]
    prepared = PreparedRecovery(snapshot, priority_sku="PART001", protected_order_ids=None)
    return data, prepared, {row["id"]: row["ship_by"] for row in snapshot["orders"]}


def proposal_for(data, target, sku, quantity, arrival, expiry):
    proposal = deepcopy(data["proposal"])
    if target != data["target"]:
        proposal["evidence_ref"] = f"hypothetical:{target}:operator_receipt"
    proposal["lot"].update(id=f"hypothetical:{target}:operator_receipt", sku=sku, quantity=quantity,
                           available_on=arrival, expires_on=expiry)
    return proposal


def count_exchange_simulations(prepared):
    calls = []
    original = prepared.simulate

    def counted(**kwargs):
        if kwargs.get("exchange_order_ids") is not None:
            calls.append(kwargs["exchange_order_ids"])
        return original(**kwargs)

    return calls, mock.patch.object(prepared, "simulate", side_effect=counted)


class IsolatedScreenTests(unittest.TestCase):
    def setUp(self):
        self.snapshot = {
            "as_of": "2026-12-11", "min_shelf_life_days": 21, "risk_through": "2027-01-05",
            "orders": [{"id": oid, "ship_by": "2026-12-13", "demand": {"tea": 1}}
                       for oid in ("first", "second", "third")],
            "lots": [{"id": "reserved", "sku": "tea", "quantity": 1,
                      "available_on": "2026-12-11", "expires_on": "2027-01-05"}],
        }
        self.proposal = {
            "kind": "confirmed_receipt", "evidence_ref": "synthetic",
            "lot": {"id": "new", "sku": "tea", "quantity": 3,
                    "available_on": "2026-12-12", "expires_on": "2027-01-05"},
        }

    def test_only_full_protection_can_use_the_screen(self):
        partial = PreparedRecovery(self.snapshot, protected_order_ids=())
        self.assertIsNone(partial.exchange_screen("second", self.proposal))

    def test_exact_cutoff_and_residual_risk_are_request_local(self):
        prepared = PreparedRecovery(self.snapshot, protected_order_ids=None)
        eligible = prepared.exchange_screen("second", self.proposal)
        cutoff = deepcopy(self.proposal)
        cutoff["lot"]["expires_on"] = "2027-01-03"
        expired = prepared.exchange_screen("second", cutoff)
        extras = frozenset({"third"})
        self.assertEqual(expired(extras), (frozenset(), 1, 3))
        self.assertEqual(eligible(extras), (frozenset({"second", "third"}), 3, 1))
        full = prepared.simulate(order_id="second", proposal=self.proposal, exchange_order_ids=extras)
        self.assertEqual(full["violations"], [])
        self.assertEqual(full["after"]["remaining_at_risk"], 1)
        self.assertEqual(full["after"]["complete_orders"], 3)


@unittest.skipUnless(HAVE, "captured latencia-2216/qa inputs are not available (set IS50_LATENCY_DATA)")
class ScreenedExchangeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cases = {rule: load(rule) for rule in (21, 20)}
        cls.sample = json.loads((DATA / "before-sample.json").read_text())

    def test_frozen_exchange_results_and_frontier_guards(self):
        """Keep the frozen exchange contract and check every subsequent refinement."""
        checked = full_hash = 0
        for row in self.sample:
            data, prepared, ship_by = self.cases[row["d"]]
            if row["t"] not in prepared._orders:
                continue
            proposal = proposal_for(data, row["t"], row["sku"], row["n"], row["arrival"], row["expiry"])
            if row["n"] == 0:
                proposal = {"kind": "reallocate"}
            with self.subTest(rule=row["d"], target=row["t"][:8], n=row["n"], expiry=row["expiry"]):
                efficient = op.efficiency_operator_receipt(prepared, row["t"], proposal, ship_by)
                result = op.exchange_operator_receipt(prepared, row["t"], proposal, ship_by, efficient)
                self.assertEqual(result["result_plan_sha256"], row["plan"])
                self.assertEqual(result["after"], row["after"])
                self.assertEqual(result["recovered_order_ids"], row["ids"])
                self.assertEqual(result["covered_by_same_input_fefo_only"], row["lost"])
                if row["t"] == data["target"] and row["n"]:
                    self.assertEqual(result["simulation_sha256"], row["sha"])
                    full_hash += 1
                final = op.simulate_operator_receipt(prepared, row["t"], proposal, ship_by)
                if final != result:
                    self.assertEqual(final, op.simulate_operator_receipt(prepared, row["t"], proposal, ship_by))
                    self.assertTrue(op._intact(final, row["t"]))
                    for key in op._SAME_CONTEXT:
                        self.assertEqual(final[key], result[key])
                    self.assertEqual(final["after"]["complete_orders"], row["after"]["complete_orders"])
                    self.assertLess(final["after"]["remaining_at_risk"], row["after"]["remaining_at_risk"])
                    self.assertLess(set(final["covered_by_same_input_fefo_only"]), set(row["lost"]))
                    self.assertTrue(op._never_fewer_by_date(set(final["recovered_order_ids"]), set(row["ids"]), ship_by))
                checked += 1
        self.assertGreaterEqual(checked, 100)
        self.assertGreaterEqual(full_hash, 20)

    def test_same_choice_as_the_full_simulation_search(self):
        for rule in (21, 20):
            data, prepared, ship_by = self.cases[rule]
            for quantity in (3, 6, 57, 58, 59, 64, 74, 117):
                for expiry in ("2027-01-10", "2027-01-11", "2027-01-13"):
                    proposal = proposal_for(data, data["target"], "PART001", quantity, "2026-12-11", expiry)
                    selected = op.efficiency_operator_receipt(prepared, data["target"], proposal, ship_by)
                    with self.subTest(rule=rule, quantity=quantity, expiry=expiry):
                        expected = reference_exchange(prepared, data["target"], proposal, ship_by, selected)
                        fast = op.exchange_operator_receipt(prepared, data["target"], proposal, ship_by, selected)
                        slow = op.exchange_operator_receipt(WithoutScreen(prepared), data["target"], proposal, ship_by, selected)
                        self.assertEqual(fast, expected)
                        self.assertEqual(slow, expected)

    def test_partial_protection_keeps_the_full_search(self):
        data, base, ship_by = self.cases[21]
        partial = PreparedRecovery(data["original"], priority_sku="PART001",
                                   protected_order_ids=base.protected_order_ids[:-1])
        proposal = proposal_for(data, data["target"], "PART001", 58, "2026-12-11", "2027-01-11")
        self.assertIsNone(partial.exchange_screen(data["target"], proposal))
        initial = op.efficiency_operator_receipt(partial, data["target"], proposal, ship_by)
        expected = reference_exchange(partial, data["target"], proposal, ship_by, initial)
        self.assertEqual(len(expected["covered_by_same_input_fefo_only"]), 1)
        self.assertEqual(op.exchange_operator_receipt(partial, data["target"], proposal, ship_by, initial), expected)

    def test_central_case_needs_one_full_exchange_simulation(self):
        expected = {21: (123, 116130, 1), 20: (131, 116018, 0)}
        for rule, (total, risk, full_runs) in expected.items():
            data, prepared, ship_by = self.cases[rule]
            proposal = proposal_for(data, data["target"], "PART001", 58, "2026-12-11", "2027-01-11")
            calls, patch = count_exchange_simulations(prepared)
            with patch:
                result = op.simulate_operator_receipt(prepared, data["target"], proposal, ship_by)
            self.assertEqual((result["after"]["complete_orders"], result["after"]["remaining_at_risk"]), (total, risk))
            self.assertEqual(len(calls), full_runs, "only the winner is simulated in full")
            self.assertEqual(result["violations"], [])

    def test_a_screen_that_disagrees_with_the_full_simulation_raises(self):
        data, prepared, ship_by = self.cases[21]
        proposal = proposal_for(data, data["target"], "PART001", 58, "2026-12-11", "2027-01-11")
        original = prepared.exchange_screen

        def lying(order_id, proposal_):
            evaluate = original(order_id, proposal_)
            return lambda extras: (lambda a, c, r: (a, c, r - 1))(*evaluate(extras))

        with mock.patch.object(prepared, "exchange_screen", side_effect=lying), \
                self.assertRaisesRegex(RuntimeError, "screen disagreed"):
            op.simulate_operator_receipt(prepared, data["target"], proposal, ship_by)

    def test_screen_is_per_request_and_validates_the_set(self):
        data, prepared, ship_by = self.cases[21]
        target = data["target"]
        p58 = proposal_for(data, target, "PART001", 58, "2026-12-11", "2027-01-11")
        p117 = proposal_for(data, target, "PART001", 117, "2026-12-11", "2027-01-11")
        first = op.simulate_operator_receipt(prepared, target, p58, ship_by)
        op.simulate_operator_receipt(prepared, target, p117, ship_by)
        self.assertEqual(op.simulate_operator_receipt(prepared, target, p58, ship_by), first)
        fresh = load(21)[1]
        self.assertEqual(op.simulate_operator_receipt(fresh, target, p58, ship_by), first)
        evaluate = prepared.exchange_screen(target, p58)
        for bad in ({"x"}, frozenset({target}), frozenset({first["protected_order_ids"][0]})):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "exact order set"):
                evaluate(bad)


if __name__ == "__main__":
    unittest.main()
