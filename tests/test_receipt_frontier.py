"""Frontier refinement of the individual receipt: more FEFO promises at the same total, or no change."""

from copy import deepcopy
import json
import os
from pathlib import Path
import unittest
from unittest import mock

from rushproof import operator_receipt as op
from rushproof import receipt_frontier as rf
from rushproof.recovery import PreparedRecovery
from tests.test_operator_tie import PROPOSAL, TARGET, sim

DATA = Path(os.environ["IS50_FRONTIER_DATA"]) if os.environ.get("IS50_FRONTIER_DATA") else None
OTHER = Path(os.environ["IS50_LATENCY_DATA"]) if os.environ.get("IS50_LATENCY_DATA") else None
HAVE = DATA is not None and all((DATA / f"{c}-{r}.json").is_file() for c in ("50e1fd5c", "02a33955") for r in (21, 20))


def load(path):
    data = json.loads(Path(path).read_text())
    snapshot = data["original"]
    prepared = PreparedRecovery(snapshot, priority_sku="PART001", protected_order_ids=None)
    return data, prepared, {row["id"]: row["ship_by"] for row in snapshot["orders"]}


def previous(prepared, target, proposal, ship_by):
    selected = op.efficiency_operator_receipt(prepared, target, proposal, ship_by)
    return op.exchange_operator_receipt(prepared, target, proposal, ship_by, selected)


class FakeFrontier:
    supports_receipt_frontier = True

    def __init__(self):
        self.calls = []

    def frontier_inputs(self, order_id, proposal):
        self.calls.append("inputs")
        return None

    def simulate(self, **kwargs):
        self.calls.append(kwargs)
        raise AssertionError("no simulation expected")


class FrontierRuleTests(unittest.TestCase):
    def test_no_work_without_lost_promises_receipt_lot_support_or_sound_selection(self):
        selected = sim([TARGET], [], 100)
        self.assertEqual(rf.frontier_proposals({"lots": []}, selected, TARGET, {}), [], "nothing FEFO-only to restore")
        self.assertEqual(rf.frontier_proposals(None, sim([TARGET], ["x"], 100), TARGET, {}), [], "partial protection")
        fake = FakeFrontier()
        for proposal in ({"kind": "reallocate"}, {"kind": "confirmed_receipt"}):
            self.assertIs(op.frontier_operator_receipt(fake, TARGET, proposal, {}, selected), selected)
        blocked = sim([TARGET], ["x"], 100, status="blocked")
        self.assertIs(op.frontier_operator_receipt(fake, TARGET, PROPOSAL, {}, blocked), blocked)
        self.assertEqual(fake.calls, [])
        fake.supports_receipt_frontier = False
        pending = sim([TARGET], ["x"], 100)
        self.assertIs(op.frontier_operator_receipt(fake, TARGET, PROPOSAL, {}, pending), pending)
        self.assertEqual(fake.calls, [], "without support nothing is asked")
        fake.supports_receipt_frontier = True
        self.assertIs(op.frontier_operator_receipt(fake, TARGET, PROPOSAL, {}, pending), pending)
        self.assertEqual(fake.calls, ["inputs"], "no inputs means no proposal and no simulation")

    def test_partial_protection_has_no_frontier_inputs(self):
        from tests.test_editable_receipt import NATIVE_SNAPSHOT
        prepared = PreparedRecovery(NATIVE_SNAPSHOT, priority_sku="PART001", protected_order_ids=())
        if prepared._protected != prepared._covered:
            self.assertIsNone(prepared.frontier_inputs("B", PROPOSAL))


@unittest.skipUnless(HAVE, "captured fronteira-2246/qa inputs are not available (set IS50_FRONTIER_DATA)")
class CapturedFrontierTests(unittest.TestCase):
    EXPECTED = {
        "50e1fd5c-21": (128, 116085, 1, ["fc94b526"], ["e2b16fbc"]),
        "02a33955-21": (133, 116058, 4, ["343face1", "8da4a9f0", "9ad1f6cd", "d26ab285"],
                        ["2fdbe2bf", "5437a7fa", "5ae9c67c", "b1ba6ed9"]),
        "02a33955-20": (140, 115967, 4, ["343face1", "9ad1f6cd", "cf31c678", "d26ab285", "f1a46627"],
                        ["2fdbe2bf", "5ae9c67c", "609c449b", "76255adb", "b1ba6ed9"]),
    }

    def case(self, name):
        data, prepared, ship_by = load(DATA / f"{name}.json")
        proposal = data["simulation"]["proposal"]
        return data["target"], prepared, proposal, ship_by, previous(prepared, data["target"], proposal, ship_by)

    def test_four_cases(self):
        for name, (total, risk, restored, added, removed) in self.EXPECTED.items():
            with self.subTest(name):
                target, prepared, proposal, ship_by, before = self.case(name)
                after = op.simulate_operator_receipt(prepared, target, proposal, ship_by)
                self.assertEqual(after["after"], {"complete_orders": total, "remaining_at_risk": risk, "target_complete": True})
                fefo = (set(before["recovered_order_ids"]) - set(before["covered_by_candidate_only"])) | set(before["covered_by_same_input_fefo_only"])
                self.assertEqual(len(set(after["recovered_order_ids"]) & fefo)
                                 - len(set(before["recovered_order_ids"]) & fefo), restored)
                self.assertEqual(sorted(i[:8] for i in set(after["recovered_order_ids"]) - set(before["recovered_order_ids"])), added)
                self.assertEqual(sorted(i[:8] for i in set(before["recovered_order_ids"]) - set(after["recovered_order_ids"])), removed)
                self.assertLess(set(after["covered_by_same_input_fefo_only"]), set(before["covered_by_same_input_fefo_only"]))
                self.assertTrue(op._never_fewer_by_date(set(after["recovered_order_ids"]), set(before["recovered_order_ids"]), ship_by))
                replay = prepared.simulate(order_id=target, proposal=proposal,
                                           exchange_order_ids=frozenset(set(after["recovered_order_ids"]) - {target}))
                self.assertEqual(replay, after, "the winner is the native exact-set simulation")
                self.assertEqual(op.simulate_operator_receipt(prepared, target, proposal, ship_by), after, "deterministic")
        target, prepared, proposal, ship_by, before = self.case("50e1fd5c-20")
        self.assertEqual(op.simulate_operator_receipt(prepared, target, proposal, ship_by), before, "inclusive guided keeps its plan")

    def test_a_failing_guard_keeps_the_previous_plan(self):
        target, prepared, proposal, ship_by, before = self.case("02a33955-21")
        original = prepared.simulate

        def worse(**kwargs):
            result = original(**kwargs)
            if kwargs.get("exchange_order_ids") is not None and len(kwargs["exchange_order_ids"]) > 30:
                result = deepcopy(result)
                result["after"]["remaining_at_risk"] += 1000
            return result

        with mock.patch.object(prepared, "simulate", side_effect=worse):
            chosen = op.frontier_operator_receipt(prepared, target, proposal, ship_by, before)
        self.assertIs(chosen, before)

    def test_bounds_fall_back_to_the_previous_plan(self):
        target, prepared, proposal, ship_by, before = self.case("02a33955-21")
        for name in ("FRONTIER_STATE_LIMIT", "FRONTIER_WORK_LIMIT", "FRONTIER_POOL_LIMIT", "FRONTIER_INPUT_LIMIT"):
            with self.subTest(name), mock.patch.object(rf, name, 1):
                self.assertIs(op.frontier_operator_receipt(prepared, target, proposal, ship_by, before), before)
        with mock.patch.object(rf, "FRONTIER_MAX_SKUS", 1):
            self.assertIs(op.frontier_operator_receipt(prepared, target, proposal, ship_by, before), before)

    @unittest.skipUnless(OTHER is not None and (OTHER / "21.json").is_file(), "latencia-2216/qa inputs are not available")
    def test_other_basket_is_unchanged(self):
        for rule in (21, 20):
            data, prepared, ship_by = load(OTHER / f"{rule}.json")
            proposal = deepcopy(data["proposal"])
            proposal["lot"].update(quantity=58, expires_on="2027-01-11")
            before = previous(prepared, data["target"], proposal, ship_by)
            self.assertEqual(op.simulate_operator_receipt(prepared, data["target"], proposal, ship_by), before)


if __name__ == "__main__":
    unittest.main()
