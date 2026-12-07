"""Claude-owned tests for rushproof.recovery_verify (IS50-RECOVERY-A).

Plans are written by hand so the tests do not depend on the recovery
simulator. Run: python3 -m unittest tests.test_recovery_verify -v
"""

import copy
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from rushproof import baseline, oracle  # noqa: E402
from rushproof.recovery_verify import verify  # noqa: E402

SNAPSHOT = {
    "as_of": "2026-12-11",
    "risk_through": "2027-01-31",
    "min_shelf_life_days": 21,
    "orders": [
        {"id": "A", "ship_by": "2026-12-11", "demand": {"P": 1, "X": 2}},
        {"id": "B", "ship_by": "2026-12-12", "demand": {"P": 1}},
        {"id": "C", "ship_by": "2026-12-12", "demand": {"X": 2}},
    ],
    "lots": [
        {"id": "P1", "sku": "P", "quantity": 1, "available_on": "2026-12-01", "expires_on": "2028-01-14"},
        {"id": "X1", "sku": "X", "quantity": 2, "available_on": "2026-12-01", "expires_on": "2027-03-01"},
        {"id": "X2", "sku": "X", "quantity": 4, "available_on": "2026-12-01", "expires_on": "2027-04-01"},
        {"id": "XE", "sku": "X", "quantity": 9, "available_on": "2026-12-01", "expires_on": "2027-01-01"},
    ],
}
REFERENCE = [
    {"order_id": "A", "lot_id": "P1", "quantity": 1},
    {"order_id": "A", "lot_id": "X1", "quantity": 2},
    {"order_id": "C", "lot_id": "X2", "quantity": 2},
]


def line(o, l, q):
    return {"order_id": o, "lot_id": l, "quantity": q}


class PassingCases(unittest.TestCase):
    def test_reference_equals_fefo_baseline(self):
        self.assertEqual(baseline.allocate(SNAPSHOT), REFERENCE)

    def test_identical_candidate_passes(self):
        self.assertEqual(verify(SNAPSHOT, REFERENCE, copy.deepcopy(REFERENCE), ["A", "C"]), [])

    def test_unprotected_order_may_move_or_drop(self):
        candidate = [line("B", "P1", 1), line("C", "X1", 2)]
        self.assertEqual(verify(SNAPSHOT, REFERENCE, candidate, []), [])

    def test_line_order_and_split_do_not_matter_for_same_units(self):
        candidate = list(reversed(REFERENCE))
        self.assertEqual(verify(SNAPSHOT, REFERENCE, candidate, ("A",)), [])

    def test_inputs_not_mutated(self):
        snap, ref = copy.deepcopy(SNAPSHOT), copy.deepcopy(REFERENCE)
        verify(snap, ref, ref, ["A"])
        self.assertEqual((snap, ref), (SNAPSHOT, REFERENCE))


class ProtectionViolations(unittest.TestCase):
    def test_protected_dropped(self):
        candidate = [line("B", "P1", 1), line("C", "X2", 2)]
        out = verify(SNAPSHOT, REFERENCE, candidate, ["A"])
        self.assertEqual(out, ["protected order A was dropped by the candidate"])

    def test_protected_moved_to_equivalent_lot(self):
        candidate = [line("A", "P1", 1), line("A", "X2", 2), line("C", "X1", 2)]
        out = verify(SNAPSHOT, REFERENCE, candidate, ["A"])
        self.assertEqual(len(out), 2)
        self.assertTrue(all(v.startswith("protected order A: lot X") for v in out))

    def test_protected_split_across_lots(self):
        candidate = [line("A", "P1", 1), line("A", "X1", 1), line("A", "X2", 1), line("C", "X2", 2)]
        out = verify(SNAPSHOT, REFERENCE, candidate, ["A"])
        self.assertIn("protected order A: lot X1 has 1 units, reference has 2", out)


class OracleViolations(unittest.TestCase):
    def assert_candidate_rejected(self, candidate):
        out = verify(SNAPSHOT, REFERENCE, candidate, [])
        self.assertTrue(out and all(v.startswith("candidate: ") for v in out), out)

    def test_partial_basket(self):
        self.assert_candidate_rejected([line("A", "P1", 1)])

    def test_lot_oversubscribed(self):
        self.assert_candidate_rejected([line("A", "P1", 1), line("A", "X1", 2), line("C", "X1", 2)])

    def test_expired_for_cutoff(self):  # XE expires on or before every cutoff (A: 2027-01-01)
        self.assert_candidate_rejected([line("C", "XE", 2)])

    def test_lot_eligibility_at_boundaries_survives_renaming(self):
        snapshot = copy.deepcopy(SNAPSHOT)
        lots = {lot["id"]: lot for lot in snapshot["lots"]}
        # C ships on Dec 12 with 21 days of minimum shelf life. The cutoff is exclusive.
        lots["X1"].update(available_on="2026-12-12", expires_on="2027-01-03")
        lots["X2"].update(available_on="2026-12-13", expires_on="2027-01-03", quantity=2)
        lots["XE"].update(expires_on="2027-01-02", quantity=2)

        for mapping in ({}, {"X1": "Z9", "X2": "Z8", "XE": "Z7"}):
            with self.subTest(mapping=mapping):
                renamed = copy.deepcopy(snapshot)
                for lot in renamed["lots"]:
                    lot["id"] = mapping.get(lot["id"], lot["id"])
                for lot_id, expected_valid in (("X1", True), ("X2", False), ("XE", False)):
                    plan = [line("C", mapping.get(lot_id, lot_id), 2)]
                    self.assertEqual(not verify(renamed, [], plan, []), expected_valid, lot_id)

    def test_wrong_sku_and_unknown_ids(self):
        self.assert_candidate_rejected([line("B", "X2", 1)])
        self.assert_candidate_rejected([line("Z", "X2", 1)])
        self.assert_candidate_rejected([line("C", "NOPE", 2)])

    def test_bad_quantity_and_duplicate_line(self):
        self.assert_candidate_rejected([line("C", "X2", True)])
        self.assert_candidate_rejected([line("C", "X2", 1), line("C", "X2", 1)])

    def test_invalid_reference_is_reported(self):
        out = verify(SNAPSHOT, [line("A", "P1", 1)], REFERENCE, [])
        self.assertTrue(any(v.startswith("reference: ") for v in out))


class MissingPremises(unittest.TestCase):
    def test_snapshot_missing_or_invalid(self):
        for snap in (None, {}, dict(SNAPSHOT, min_shelf_life_days=-1)):
            with self.subTest(snap=snap):
                out = verify(snap, REFERENCE, REFERENCE, [])
                self.assertEqual(len(out), 1)
                self.assertTrue(out[0].startswith("premise: snapshot"))

    def test_plans_missing(self):
        self.assertIn("premise: reference plan is missing or not a list", verify(SNAPSHOT, None, REFERENCE, []))
        self.assertIn("premise: candidate plan is missing or not a list", verify(SNAPSHOT, REFERENCE, {}, []))

    def test_protected_ids_malformed(self):
        self.assertIn("premise: protected_order_ids must be a list of order IDs",
                      verify(SNAPSHOT, REFERENCE, REFERENCE, "A"))
        self.assertTrue(any("non-empty strings" in v for v in verify(SNAPSHOT, REFERENCE, REFERENCE, ["", 3])))
        self.assertTrue(any("repeated" in v for v in verify(SNAPSHOT, REFERENCE, REFERENCE, ["A", "A"])))

    def test_protected_not_in_snapshot_or_reference(self):
        self.assertEqual(verify(SNAPSHOT, REFERENCE, REFERENCE, ["Z"]),
                         ["premise: protected order Z is not in the snapshot"])
        self.assertEqual(verify(SNAPSHOT, REFERENCE, REFERENCE, ["B"]),
                         ["premise: protected order B is not allocated in the reference plan"])


class SharedModel(unittest.TestCase):
    """verify parses the snapshot once; results match check_plan exactly."""

    PLAN_FIXTURES = (
        [],
        REFERENCE,
        [line("A", "P1", 1)],                                         # partial basket
        [line("A", "P1", 1), line("A", "X1", 2), line("C", "X1", 2)],  # lot oversubscribed
        [line("C", "XE", 2), line("B", "X2", 1), line("Z", "X2", 1)],  # expiry, wrong SKU, unknown
        [line("C", "X2", True), line("C", "X2", 1), line("C", "X2", 1), "junk"],
        {"not": "a list"},
    )

    def count_models(self, call):
        built = []
        original = oracle._Model.__init__

        def counting(model, snapshot):
            built.append(snapshot)
            original(model, snapshot)

        with patch.object(oracle._Model, "__init__", counting):
            result = call()
        return result, len(built)

    def test_checker_matches_check_plan_line_for_line(self):
        check = oracle.checker_for_snapshot(SNAPSHOT)
        for plan in self.PLAN_FIXTURES:
            with self.subTest(plan=plan):
                self.assertEqual(check(plan), oracle.check_plan(SNAPSHOT, plan))

    def test_checker_raises_like_check_plan_on_bad_snapshot(self):
        for snap in (None, {}, dict(SNAPSHOT, min_shelf_life_days=-1), dict(SNAPSHOT, as_of="nope")):
            with self.subTest(snap=snap):
                with self.assertRaises((TypeError, ValueError, KeyError)) as direct:
                    oracle.check_plan(snap, [])
                with self.assertRaises(type(direct.exception)):
                    oracle.checker_for_snapshot(snap)

    def test_verify_builds_one_model_per_call(self):
        out, models = self.count_models(lambda: verify(SNAPSHOT, REFERENCE, REFERENCE, ["A", "C"]))
        self.assertEqual((out, models), ([], 1))
        bad = [line("A", "P1", 1), line("A", "X1", 2), line("C", "X1", 2)]
        out, models = self.count_models(lambda: verify(SNAPSHOT, [line("A", "P1", 1)], bad, ["A"]))
        self.assertEqual(models, 1)
        self.assertTrue(out)

    def test_violation_order_is_unchanged(self):
        reference, candidate = [line("A", "P1", 1)], [line("C", "XE", 2), line("C", "X1", 3)]
        expected = (["premise: protected IDs repeated: ['A']"]
                    + [f"reference: {v}" for v in oracle.check_plan(SNAPSHOT, reference)]
                    + [f"candidate: {v}" for v in oracle.check_plan(SNAPSHOT, candidate)]
                    + ["protected order A was dropped by the candidate"])
        self.assertEqual(verify(SNAPSHOT, reference, candidate, ["A", "A"]), expected)

    def test_no_state_shared_between_calls(self):
        other = copy.deepcopy(SNAPSHOT)
        other["lots"][0]["quantity"] = 2  # P1 can now serve A and B
        plan = [line("A", "P1", 1), line("A", "X1", 2), line("B", "P1", 1)]
        self.assertTrue(verify(SNAPSHOT, REFERENCE, plan, []))
        self.assertEqual(verify(other, REFERENCE, plan, []), [])
        self.assertTrue(verify(SNAPSHOT, REFERENCE, plan, []))

    def test_score_plan_still_refuses_infeasible_plans(self):
        self.assertEqual(oracle.score_plan(SNAPSHOT, REFERENCE)[0], 2)
        with self.assertRaises(ValueError):
            oracle.score_plan(SNAPSHOT, [line("A", "P1", 1)])


if __name__ == "__main__":
    unittest.main()
