"""Claude-owned tests: FEFO baseline, exact oracle and invariants (IS50-PROVA-R1).

Run from the project root:  python3 -m unittest tests.test_claude -v
Standard library only.
"""

import copy
import os
import random
import sys
import unittest
from datetime import date, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from rushproof import baseline, oracle  # noqa: E402


def snap(orders, lots, as_of="2026-12-01", risk_through="2026-12-05", msl=0):
    return {
        "as_of": as_of,
        "risk_through": risk_through,
        "min_shelf_life_days": msl,
        "orders": [{"id": i, "ship_by": s, "demand": d} for i, s, d in orders],
        "lots": [
            {"id": i, "sku": k, "quantity": q, "available_on": a, "expires_on": e}
            for i, k, q, a, e in lots
        ],
    }


def lines(plan):
    return [(l["order_id"], l["lot_id"], l["quantity"]) for l in plan]


def better_or_equal(a, b):
    """Lexicographic: more complete orders, then fewer units at risk."""
    return (a[0], -a[1]) >= (b[0], -b[1])


# Fixture: atomic basket trap.  Deadline-first greedy gives the scarce X and Y
# to the early two-SKU basket A; the optimum serves B and C instead.
BASKET_TRAP = snap(
    orders=[
        ("A", "2026-12-02", {"X": 5, "Y": 5}),
        ("B", "2026-12-03", {"X": 5}),
        ("C", "2026-12-03", {"Y": 5}),
    ],
    lots=[
        ("LX", "X", 5, "2026-11-20", "2026-12-30"),
        ("LY", "Y", 5, "2026-11-20", "2026-12-30"),
    ],
)

# Fixture: same order count, different waste.  Baseline ships A (non-risk X);
# serving B instead consumes the at-risk Y lot.
WASTE_TIE = snap(
    orders=[
        ("A", "2026-12-01", {"X": 5}),
        ("B", "2026-12-02", {"X": 5, "Y": 5}),
    ],
    lots=[
        ("N", "X", 5, "2026-11-20", "2026-12-20"),
        ("R", "Y", 5, "2026-11-20", "2026-12-04"),
    ],
)


class BaselineTests(unittest.TestCase):
    def test_fefo_with_lot_id_tiebreak_and_split(self):
        s = snap(
            orders=[("O1", "2026-12-02", {"X": 7})],
            lots=[
                ("L3", "X", 4, "2026-11-01", "2026-12-10"),
                ("L2", "X", 4, "2026-11-01", "2026-12-10"),
                ("L1", "X", 9, "2026-11-01", "2026-12-20"),
            ],
        )
        self.assertEqual(lines(baseline.allocate(s)), [("O1", "L2", 4), ("O1", "L3", 3)])

    def test_deadline_then_id_order(self):
        s = snap(
            orders=[
                ("B", "2026-12-03", {"X": 3}),
                ("Z", "2026-12-02", {"X": 3}),
                ("A", "2026-12-03", {"X": 3}),
            ],
            lots=[("L", "X", 6, "2026-11-01", "2026-12-20")],
        )
        self.assertEqual(lines(baseline.allocate(s)), [("Z", "L", 3), ("A", "L", 3)])

    def test_rejected_order_releases_tentative_allocations(self):
        s = snap(
            orders=[
                ("A", "2026-12-02", {"X": 5, "Y": 1}),  # Y missing -> rejected
                ("B", "2026-12-03", {"X": 5}),
            ],
            lots=[("LX", "X", 5, "2026-11-01", "2026-12-20")],
        )
        self.assertEqual(lines(baseline.allocate(s)), [("B", "LX", 5)])

    def test_eligibility_boundaries(self):
        # available_on == ship_by is eligible; expires_on == ship_by + msl is not.
        s = snap(
            orders=[("O", "2026-12-10", {"X": 2})],
            lots=[
                ("EDGE", "X", 2, "2026-11-01", "2026-12-13"),  # == 10 + 3 -> ineligible
                ("FUT", "X", 2, "2026-12-10", "2026-12-14"),  # confirmed future lot, ok
                ("LATE", "X", 2, "2026-12-11", "2026-12-30"),  # not yet available
            ],
            msl=3,
        )
        self.assertEqual(lines(baseline.allocate(s)), [("O", "FUT", 2)])

    def test_basket_trap_is_greedy_suboptimal(self):
        plan = baseline.allocate(BASKET_TRAP)
        self.assertEqual(lines(plan), [("A", "LX", 5), ("A", "LY", 5)])
        self.assertEqual(oracle.score_plan(BASKET_TRAP, plan), (1, 0))

    def test_deterministic_under_input_shuffle_and_no_mutation(self):
        rng = random.Random(7)
        for _ in range(50):
            s = random_snapshot(rng)
            frozen = copy.deepcopy(s)
            expected = baseline.allocate(s)
            self.assertEqual(s, frozen)
            shuffled = copy.deepcopy(s)
            rng.shuffle(shuffled["orders"])
            rng.shuffle(shuffled["lots"])
            self.assertEqual(baseline.allocate(shuffled), expected)

    def test_rejects_contract_violations(self):
        bad = [
            snap([("A", "2026-12-02", {"X": 1}), ("A", "2026-12-02", {"X": 1})], []),
            snap([("A", "2026-11-30", {"X": 1})], []),
            snap([("A", "2026-12-02", {"X": 0})], []),
            snap([("A", "2026-12-02", {})], []),
            snap([], [("L", "X", True, "2026-11-01", "2026-12-20")]),
            snap([], [("L", "X", 1, None, "2026-12-20")]),
            snap([], [], msl=-1),
        ]
        for s in bad:
            with self.subTest(s=s):
                with self.assertRaises(ValueError):
                    baseline.allocate(s)
                with self.assertRaises(ValueError):
                    oracle.optimal_score(s)


class OracleTests(unittest.TestCase):
    def test_basket_trap_optimum(self):
        self.assertEqual(oracle.optimal_score(BASKET_TRAP), (2, 0))
        self.assertEqual(oracle.exhaustive_score(BASKET_TRAP), (2, 0))
        plan = oracle.optimal_plan(BASKET_TRAP)
        self.assertEqual(lines(plan), [("B", "LX", 5), ("C", "LY", 5)])

    def test_waste_tie_prefers_consuming_at_risk_lot(self):
        self.assertEqual(oracle.score_plan(WASTE_TIE, baseline.allocate(WASTE_TIE)), (1, 5))
        self.assertEqual(oracle.optimal_score(WASTE_TIE), (1, 0))
        self.assertEqual(oracle.exhaustive_score(WASTE_TIE), (1, 0))
        self.assertEqual(oracle.score_plan(WASTE_TIE, oracle.optimal_plan(WASTE_TIE)), (1, 0))

    def test_lot_choice_matters_not_only_order_choice(self):
        # Both orders can always ship; the oracle must route the at-risk lot
        # to the order that can still use it (B cannot: R expires before B).
        s = snap(
            orders=[
                ("A", "2026-12-01", {"X": 4}),
                ("B", "2026-12-04", {"X": 4}),
            ],
            lots=[
                ("R", "X", 4, "2026-11-01", "2026-12-03"),  # at risk, A only
                ("S", "X", 4, "2026-11-01", "2026-12-02"),  # at risk, A only, earlier
                ("N", "X", 4, "2026-11-01", "2026-12-30"),
            ],
        )
        self.assertEqual(oracle.optimal_score(s), (2, 4))
        self.assertEqual(oracle.exhaustive_score(s), (2, 4))

    def test_risk_window_is_inclusive_and_counts_idle_lots(self):
        s = snap(
            orders=[],
            lots=[
                ("ASOF", "X", 1, "2026-11-01", "2026-12-01"),
                ("END", "X", 2, "2026-11-01", "2026-12-05"),
                ("AFTER", "X", 4, "2026-11-01", "2026-12-06"),
                ("BEFORE", "X", 8, "2026-11-01", "2026-11-30"),
                ("IDLE", "Q", 16, "2026-11-01", "2026-12-03"),
            ],
        )
        self.assertEqual(oracle.optimal_score(s), (0, 19))
        self.assertEqual(oracle.score_plan(s, []), (0, 19))

    def test_check_plan_detects_violations(self):
        s = snap(
            orders=[
                ("A", "2026-12-02", {"X": 3, "Y": 2}),
                ("B", "2026-12-08", {"X": 2}),
            ],
            lots=[
                ("LX", "X", 3, "2026-11-01", "2026-12-20"),
                ("LY", "Y", 2, "2026-11-01", "2026-12-20"),
                ("OLD", "X", 9, "2026-11-01", "2026-12-07"),
            ],
        )
        ok = [
            {"order_id": "A", "lot_id": "LX", "quantity": 3},
            {"order_id": "A", "lot_id": "LY", "quantity": 2},
        ]
        self.assertEqual(oracle.check_plan(s, ok), [])
        cases = {
            "partial": ok[:1],
            "over_lot": ok + [{"order_id": "B", "lot_id": "LX", "quantity": 2}],
            "ineligible": [{"order_id": "B", "lot_id": "OLD", "quantity": 2}],
            "wrong_sku": [{"order_id": "B", "lot_id": "LY", "quantity": 2}],
            "over_delivery": [
                {"order_id": "A", "lot_id": "LX", "quantity": 3},
                {"order_id": "A", "lot_id": "LY", "quantity": 2},
                {"order_id": "A", "lot_id": "OLD", "quantity": 1},
            ],
            "unknown_order": [{"order_id": "Z", "lot_id": "LX", "quantity": 1}],
            "unknown_lot": [{"order_id": "B", "lot_id": "ZZ", "quantity": 2}],
            "zero_qty": [{"order_id": "B", "lot_id": "LX", "quantity": 0}],
            "bool_qty": [{"order_id": "B", "lot_id": "LX", "quantity": True}],
            "duplicate": [
                {"order_id": "B", "lot_id": "LX", "quantity": 1},
                {"order_id": "B", "lot_id": "LX", "quantity": 1},
            ],
            "extra_field": [{"order_id": "B", "lot_id": "LX", "quantity": 2, "x": 1}],
        }
        for name, plan in cases.items():
            with self.subTest(name):
                self.assertNotEqual(oracle.check_plan(s, plan), [])
                with self.assertRaises(ValueError):
                    oracle.score_plan(s, plan)

    def test_max_orders_guard(self):
        s = snap([(f"O{i:02d}", "2026-12-02", {"X": 1}) for i in range(5)], [])
        with self.assertRaises(ValueError):
            oracle.optimal_score(s, max_orders=4)
        self.assertEqual(oracle.optimal_score(s, max_orders=5), (0, 0))


def random_snapshot(rng, n_orders=None, n_lots=None, max_units=3):
    # Defaults keep exhaustive_score well under its leaf cap (worst case
    # roughly (1 + C(6,3))^4 ~ 2e5 leaves).
    as_of = date(2026, 12, 1)
    skus = ["X", "Y", "Z"][: rng.randint(1, 3)]
    n_orders = rng.randint(0, 4) if n_orders is None else n_orders
    n_lots = rng.randint(0, 4) if n_lots is None else n_lots
    orders = []
    for i in range(n_orders):
        chosen = rng.sample(skus, rng.randint(1, len(skus)))
        orders.append((
            f"O{i}",
            (as_of + timedelta(days=rng.randint(0, 6))).isoformat(),
            {k: rng.randint(1, max_units) for k in chosen},
        ))
    lots = []
    for i in range(n_lots):
        avail = as_of + timedelta(days=rng.randint(-5, 5))
        lots.append((
            f"L{i}",
            rng.choice(skus),
            rng.randint(1, max_units + 2),
            avail.isoformat(),
            (as_of + timedelta(days=rng.randint(-1, 12))).isoformat(),
        ))
    return snap(
        orders,
        lots,
        risk_through=(as_of + timedelta(days=rng.randint(0, 6))).isoformat(),
        msl=rng.randint(0, 2),
    )


class CrossValidationTests(unittest.TestCase):
    """Flow engine vs exhaustive engine; baseline bounded by the optimum."""

    def test_random_fixtures(self):
        rng = random.Random(20261129)
        strict_gaps = 0
        for trial in range(400):
            s = random_snapshot(rng)
            with self.subTest(trial=trial):
                opt = oracle.optimal_score(s)
                self.assertEqual(opt, oracle.exhaustive_score(s))

                witness = oracle.optimal_plan(s)
                self.assertEqual(oracle.check_plan(s, witness), [])
                self.assertEqual(oracle.score_plan(s, witness), opt)

                base = baseline.allocate(s)
                self.assertEqual(oracle.check_plan(s, base), [])
                base_score = oracle.score_plan(s, base)
                self.assertTrue(better_or_equal(opt, base_score), (opt, base_score))
                strict_gaps += base_score != opt
        # The fixtures must actually exercise cases where FEFO is not optimal.
        self.assertGreater(strict_gaps, 0)

    def test_medium_cohort_runs(self):
        rng = random.Random(50)
        s = random_snapshot(rng, n_orders=12, n_lots=10, max_units=6)
        opt = oracle.optimal_score(s)
        self.assertEqual(oracle.score_plan(s, oracle.optimal_plan(s)), opt)
        self.assertTrue(better_or_equal(opt, oracle.score_plan(s, baseline.allocate(s))))


if __name__ == "__main__":
    unittest.main()
