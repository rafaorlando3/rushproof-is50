"""Independent enumeration oracle and contract tests for rushproof.daily_fefo.compare (IS50-PROTECAO-0503).

Stdlib only. Does not implement compare; imports rushproof.daily_fefo.compare lazily so
syntax and the independent enumeration oracle can be verified in isolation before integration.
"""

from __future__ import annotations

from copy import deepcopy
from datetime import date
import importlib
import itertools
import unittest


EXPECTED_OUTPUT_KEYS = {"chronological", "optimized", "changed_before", "changed_after"}
EXPECTED_PICK_ROW_KEYS = {"id", "picks"}


def _load_daily_fefo():
    return importlib.import_module("rushproof.daily_fefo")


def _order(
    oid: str,
    ship: str,
    qty: int,
    previous: dict[str, int] | None = None,
    locked: bool = False,
) -> dict:
    return {
        "id": oid,
        "ship": ship,
        "qty": qty,
        "previous": {} if previous is None else dict(previous),
        "locked": locked,
    }


def _lot(lid: str, available: str, expiry: str, qty: int) -> dict:
    return {
        "id": lid,
        "available": available,
        "expiry": expiry,
        "qty": qty,
    }


def _is_eligible(ship_iso: str, available_iso: str, expiry_iso: str, policy: str) -> bool:
    ship_d = date.fromisoformat(ship_iso)
    avail_d = date.fromisoformat(available_iso)
    exp_d = date.fromisoformat(expiry_iso)
    if avail_d > ship_d:
        return False
    delta = (exp_d - ship_d).days
    if policy == "strict":
        return delta > 21
    if policy == "inclusive":
        return delta >= 21
    raise ValueError(f"unsupported policy: {policy!r}")


def _unit_displacement_cost(previous: dict[str, int], picks: dict[str, int]) -> int:
    if not previous:
        return 0
    return sum(max(0, prev_qty - picks.get(lot_id, 0)) for lot_id, prev_qty in previous.items())


def _simulate_day_sequence(
    day_orders: list[dict],
    perm_indices: tuple[int, ...],
    remaining_lots: list[dict],
    ship_day: str,
    policy: str,
) -> tuple[list[dict], dict[int, int], int, list[dict]]:
    """Simulate one day's contiguous FEFO allocation.

    Returns (rows_in_processing_order, cost_by_day_idx, split_count_all_orders, next_lots).
    """
    lots_copy = [dict(lot) for lot in remaining_lots]
    eligible = [
        lot
        for lot in lots_copy
        if lot["qty"] > 0 and _is_eligible(ship_day, lot["available"], lot["expiry"], policy)
    ]
    eligible.sort(key=lambda lot: (lot["expiry"], lot["id"]))

    rows: list[dict] = []
    cost_by_idx: dict[int, int] = {}
    splits = 0
    lot_idx = 0

    for idx in perm_indices:
        order = day_orders[idx]
        need = order["qty"]
        picks: dict[str, int] = {}
        while need > 0:
            if lot_idx >= len(eligible):
                raise ValueError("insufficient eligible stock")
            cur = eligible[lot_idx]
            take = min(need, cur["qty"])
            picks[cur["id"]] = picks.get(cur["id"], 0) + take
            cur["qty"] -= take
            need -= take
            if cur["qty"] == 0:
                lot_idx += 1
        if len(picks) > 1:
            splits += 1
        cost_by_idx[idx] = _unit_displacement_cost(order["previous"], picks)
        rows.append({"id": order["id"], "picks": picks})

    return rows, cost_by_idx, splits, lots_copy


def _enumerate_compare_oracle(
    orders: list[dict],
    lots: list[dict],
    policy: str,
    *,
    protect: bool,
) -> dict:
    """Independent brute-force enumeration oracle for rushproof.daily_fefo.compare."""
    grouped: list[tuple[str, list[dict]]] = []
    for order in orders:
        if not grouped or grouped[-1][0] != order["ship"]:
            grouped.append((order["ship"], [order]))
        else:
            grouped[-1][1].append(order)

    chronological_rows: list[dict] = []
    optimized_rows: list[dict] = []
    changed_before_set: set[str] = set()
    changed_after_set: set[str] = set()

    rem_chron = [dict(lot) for lot in lots]
    rem_opt = [dict(lot) for lot in lots]

    for ship_day, day_orders in grouped:
        n = len(day_orders)
        identity = tuple(range(n))
        c_rows, base_costs, _, rem_chron = _simulate_day_sequence(
            day_orders, identity, rem_chron, ship_day, policy
        )
        chronological_rows.extend(c_rows)
        for i, order in enumerate(day_orders):
            if order["previous"] and base_costs[i] > 0:
                changed_before_set.add(order["id"])

        best_key: tuple[int, int, int, tuple[int, ...]] | None = None
        best_result: tuple[list[dict], dict[int, int], list[dict]] | None = None
        for perm in itertools.permutations(range(n)):
            o_rows, o_costs, o_splits, next_rem = _simulate_day_sequence(
                day_orders, perm, rem_opt, ship_day, policy
            )
            if protect and any(
                day_orders[i]["previous"] and o_costs[i] > base_costs[i] for i in range(n)
            ):
                continue
            changed_count = sum(1 for i in range(n) if day_orders[i]["previous"] and o_costs[i] > 0)
            total_unit_cost = sum(o_costs[i] for i in range(n))
            key = (changed_count, total_unit_cost, o_splits, perm)
            if best_key is None or key < best_key:
                best_key = key
                best_result = (o_rows, o_costs, next_rem)

        assert best_result is not None
        optimized_rows.extend(best_result[0])
        for i, order in enumerate(day_orders):
            if order["previous"] and best_result[1][i] > 0:
                changed_after_set.add(order["id"])
        rem_opt = best_result[2]

    changed_before = [o["id"] for o in orders if o["id"] in changed_before_set]
    changed_after = [o["id"] for o in orders if o["id"] in changed_after_set]
    return {
        "chronological": chronological_rows,
        "optimized": optimized_rows,
        "changed_before": changed_before,
        "changed_after": changed_after,
    }


def _assert_output_shape_and_isolation(
    tc: unittest.TestCase,
    result: dict,
    orders: list[dict],
) -> None:
    tc.assertIs(type(result), dict)
    tc.assertEqual(set(result.keys()), EXPECTED_OUTPUT_KEYS)
    for list_key in ("chronological", "optimized"):
        rows = result[list_key]
        tc.assertIs(type(rows), list)
        tc.assertEqual(len(rows), len(orders))
        for row in rows:
            tc.assertIs(type(row), dict)
            tc.assertEqual(set(row.keys()), EXPECTED_PICK_ROW_KEYS)
            tc.assertIs(type(row["id"]), str)
            tc.assertIs(type(row["picks"]), dict)
            tc.assertGreater(len(row["picks"]), 0)
            for lid, qty in row["picks"].items():
                tc.assertIs(type(lid), str)
                tc.assertIs(type(qty), int)
                tc.assertGreater(qty, 0)
    for id_key in ("changed_before", "changed_after"):
        ids = result[id_key]
        tc.assertIs(type(ids), list)
        for oid in ids:
            tc.assertIs(type(oid), str)

    all_dicts = (
        [r["picks"] for r in result["chronological"]]
        + [r["picks"] for r in result["optimized"]]
        + [o["previous"] for o in orders]
    )
    tc.assertEqual(len({id(d) for d in all_dicts}), len(all_dicts), "shared mutable picks dict")


def _counterexample_scenarios() -> list[tuple[str, str, list[dict], list[dict]]]:
    return [
        (
            "protection_costs_one_extra_order_zero_to_two_worsening",
            "strict",
            [
                _lot("L0", "2026-12-11", "2027-01-05", 2),
                _lot("L1", "2026-12-11", "2027-01-20", 4),
            ],
            [
                _order("O0", "2026-12-14", 1, previous={"L1": 1}),
                _order("O1", "2026-12-14", 1, previous={"L1": 1}),
                _order("O2", "2026-12-14", 2, previous={"L1": 2}),
            ],
        ),
        (
            "protection_costs_one_extra_order_one_to_two_worsening",
            "strict",
            [
                _lot("L0", "2026-12-11", "2027-01-05", 2),
                _lot("L1", "2026-12-11", "2027-01-20", 4),
            ],
            [
                _order("O0", "2026-12-14", 1, previous={"L1": 1}),
                _order("O1", "2026-12-14", 2, previous={"L1": 2}),
                _order("O2", "2026-12-14", 1, previous={"L1": 1}),
            ],
        ),
        (
            "zero_originals_eliminates_avoidable_split_with_index_tie_break",
            "strict",
            [
                _lot("L1", "2026-12-11", "2027-01-10", 2),
                _lot("L2", "2026-12-11", "2027-01-15", 2),
            ],
            [
                _order("N-ZETA", "2026-12-14", 1, previous={}),
                _order("N-MID", "2026-12-14", 2, previous={}),
                _order("N-ALPHA", "2026-12-14", 1, previous={}),
            ],
        ),
        (
            "unit_cost_breaks_tie_in_changed_originals",
            "strict",
            [
                _lot("L0", "2026-12-11", "2027-01-05", 1),
                _lot("L1", "2026-12-11", "2027-01-10", 2),
                _lot("L2", "2026-12-11", "2027-01-15", 2),
            ],
            [
                _order("O0", "2026-12-14", 2, previous={"L2": 2}),
                _order("O1", "2026-12-14", 2, previous={"L1": 2}),
                _order("N2", "2026-12-14", 1, previous={}),
            ],
        ),
        (
            "split_on_new_order_breaks_tie_after_cost_tie",
            "inclusive",
            [
                _lot("L1", "2026-12-11", "2027-01-04", 2),
                _lot("L2", "2026-12-11", "2027-01-10", 2),
                _lot("L3", "2026-12-11", "2027-01-15", 2),
            ],
            [
                _order("O0", "2026-12-14", 1, previous={"L1": 1}),
                _order("N-BIG", "2026-12-14", 2, previous={}),
                _order("O1", "2026-12-14", 1, previous={"L1": 1}),
                _order("N-TAIL", "2026-12-14", 2, previous={}),
            ],
        ),
        (
            "multi_day_carryover_with_new_arrival_and_input_order_changed_after",
            "strict",
            [
                _lot("L0", "2026-12-15", "2027-01-07", 2),
                _lot("L1", "2026-12-11", "2027-01-10", 3),
                _lot("L2", "2026-12-11", "2027-01-20", 4),
            ],
            [
                _order("D1-N", "2026-12-14", 1, previous={}),
                _order("D1-O1", "2026-12-14", 2, previous={"L1": 2}),
                _order("D2-O0", "2026-12-15", 1, previous={"L2": 1}),
                _order("D2-O1", "2026-12-15", 1, previous={"L2": 1}),
                _order("D2-O2", "2026-12-15", 2, previous={"L2": 2}),
            ],
        ),
    ]


class TestCompareOracleSelfCheck(unittest.TestCase):
    """Validates the independent enumeration oracle in isolation (no compare import)."""

    def test_oracle_protection_costs_one_extra_order_both_worsening_modes(self) -> None:
        scenarios = dict((name, (policy, lots, orders)) for name, policy, lots, orders in _counterexample_scenarios())

        # Mode A: O2 worsens 0 -> 2 under protect=False (1 changed) vs blocked under protect=True (2 changed).
        policy, lots, orders = scenarios["protection_costs_one_extra_order_zero_to_two_worsening"]
        res_unprot = _enumerate_compare_oracle(orders, lots, policy, protect=False)
        res_prot = _enumerate_compare_oracle(orders, lots, policy, protect=True)
        self.assertEqual(res_unprot["changed_before"], ["O0", "O1"])
        self.assertEqual(res_unprot["changed_after"], ["O2"])
        self.assertEqual([r["id"] for r in res_unprot["optimized"]], ["O2", "O0", "O1"])
        self.assertEqual(res_prot["changed_after"], ["O0", "O1"])
        self.assertEqual([r["id"] for r in res_prot["optimized"]], ["O0", "O1", "O2"])

        # Mode B: O1 worsens 1 -> 2 under protect=False (1 changed) vs blocked under protect=True (2 changed).
        policy_b, lots_b, orders_b = scenarios["protection_costs_one_extra_order_one_to_two_worsening"]
        res_unprot_b = _enumerate_compare_oracle(orders_b, lots_b, policy_b, protect=False)
        res_prot_b = _enumerate_compare_oracle(orders_b, lots_b, policy_b, protect=True)
        self.assertEqual(res_unprot_b["changed_before"], ["O0", "O1"])
        self.assertEqual(res_unprot_b["changed_after"], ["O1"])
        self.assertEqual([r["id"] for r in res_unprot_b["optimized"]], ["O1", "O0", "O2"])
        self.assertEqual(res_prot_b["changed_after"], ["O0", "O1"])
        self.assertEqual([r["id"] for r in res_prot_b["optimized"]], ["O0", "O1", "O2"])

    def test_oracle_zero_originals_still_eliminates_split_and_breaks_ties_by_index(self) -> None:
        scenarios = dict((name, (policy, lots, orders)) for name, policy, lots, orders in _counterexample_scenarios())
        policy, lots, orders = scenarios["zero_originals_eliminates_avoidable_split_with_index_tie_break"]
        for protect in (False, True):
            res = _enumerate_compare_oracle(orders, lots, policy, protect=protect)
            self.assertEqual(res["changed_before"], [])
            self.assertEqual(res["changed_after"], [])
            # Chronological [0,1,2] splits N-MID across L1 and L2.
            # Optimal 0-split perms: [0,2,1] and [1,0,2] and [1,2,0] and [2,0,1];
            # lexicographically smallest index sequence is [0,2,1] -> N-ZETA, N-ALPHA, N-MID.
            self.assertEqual([r["id"] for r in res["optimized"]], ["N-ZETA", "N-ALPHA", "N-MID"])
            self.assertTrue(all(len(r["picks"]) == 1 for r in res["optimized"]))

    def test_oracle_exact_integer_scaling_invariance_at_10_pow_170(self) -> None:
        scenarios = dict((name, (policy, lots, orders)) for name, policy, lots, orders in _counterexample_scenarios())
        policy, base_lots, base_orders = scenarios["protection_costs_one_extra_order_one_to_two_worsening"]
        scale = 10**170
        scaled_lots = [{**lot, "qty": lot["qty"] * scale} for lot in base_lots]
        scaled_orders = [
            {
                **o,
                "qty": o["qty"] * scale,
                "previous": {lid: qty * scale for lid, qty in o["previous"].items()},
            }
            for o in base_orders
        ]
        res_false = _enumerate_compare_oracle(scaled_orders, scaled_lots, policy, protect=False)
        res_true = _enumerate_compare_oracle(scaled_orders, scaled_lots, policy, protect=True)
        self.assertEqual(res_false["changed_after"], ["O1"])
        self.assertEqual([r["id"] for r in res_false["optimized"]], ["O1", "O0", "O2"])
        self.assertEqual(res_true["changed_after"], ["O0", "O1"])
        self.assertEqual([r["id"] for r in res_true["optimized"]], ["O0", "O1", "O2"])


class TestDailyProtectionContract(unittest.TestCase):
    """Independent contract tests for rushproof.daily_fefo.compare and optimize preservation."""

    def test_matches_enumeration_oracle_for_protect_false_and_true(self) -> None:
        mod = _load_daily_fefo()
        compare = mod.compare
        for label, policy, lots, orders in _counterexample_scenarios():
            for protect in (False, True):
                with self.subTest(scenario=label, protect=protect):
                    orders_snap = deepcopy(orders)
                    lots_snap = deepcopy(lots)
                    got = compare(orders, lots, policy, protect=protect)
                    want = _enumerate_compare_oracle(orders_snap, lots_snap, policy, protect=protect)
                    _assert_output_shape_and_isolation(self, got, orders_snap)
                    self.assertEqual(got, want)
                    self.assertEqual(orders, orders_snap, "compare mutated orders")
                    self.assertEqual(lots, lots_snap, "compare mutated lots")

    def test_optimize_behavior_unchanged_versus_compare_split_optimization(self) -> None:
        mod = _load_daily_fefo()
        # With zero originals and an avoidable split, optimize keeps input order [0, 1, 2],
        # while compare reorders to [0, 2, 1] to eliminate the split.
        lots = [
            _lot("L1", "2026-12-11", "2027-01-10", 2),
            _lot("L2", "2026-12-11", "2027-01-15", 2),
        ]
        orders = [
            _order("N-ZETA", "2026-12-14", 1, previous={}),
            _order("N-MID", "2026-12-14", 2, previous={}),
            _order("N-ALPHA", "2026-12-14", 1, previous={}),
        ]
        opt_res = mod.optimize(orders, lots, "strict")
        self.assertEqual([r["id"] for r in opt_res["optimized"]], ["N-ZETA", "N-MID", "N-ALPHA"])

        cmp_prot = mod.compare(orders, lots, "strict", protect=True)
        cmp_free = mod.compare(orders, lots, "strict", protect=False)
        self.assertEqual([r["id"] for r in cmp_prot["optimized"]], ["N-ZETA", "N-ALPHA", "N-MID"])
        self.assertEqual([r["id"] for r in cmp_free["optimized"]], ["N-ZETA", "N-ALPHA", "N-MID"])

    def test_protect_flag_must_be_strict_keyword_bool(self) -> None:
        mod = _load_daily_fefo()
        compare = mod.compare
        lots = [_lot("L1", "2026-12-11", "2027-01-10", 2)]
        orders = [_order("O1", "2026-12-14", 1, previous={"L1": 1})]

        with self.assertRaises(TypeError):
            compare(orders, lots, "strict")  # missing required keyword-only protect
        with self.assertRaises(TypeError):
            compare(orders, lots, "strict", True)  # positional protect must be rejected

        for bad_protect in (1, 0, None, "true", "false", [], 1.0):
            with self.subTest(protect=bad_protect):
                with self.assertRaises(ValueError):
                    compare(orders, lots, "strict", protect=bad_protect)  # type: ignore[arg-type]

    def test_expiry_boundary_strict_gt21_vs_inclusive_ge21(self) -> None:
        mod = _load_daily_fefo()
        compare = mod.compare
        lots = [
            _lot("L20", "2026-12-11", "2027-01-03", 5),
            _lot("L21", "2026-12-11", "2027-01-04", 2),
            _lot("L22", "2026-12-11", "2027-01-05", 2),
        ]
        orders = [_order("N1", "2026-12-14", 2, previous={})]
        for protect in (False, True):
            with self.subTest(protect=protect):
                res_inc = compare(orders, lots, "inclusive", protect=protect)
                self.assertEqual(res_inc["optimized"], [{"id": "N1", "picks": {"L21": 2}}])
                res_str = compare(orders, lots, "strict", protect=protect)
                self.assertEqual(res_str["optimized"], [{"id": "N1", "picks": {"L22": 2}}])

                prev_21 = [_order("O1", "2026-12-14", 2, previous={"L21": 2})]
                self.assertEqual(compare(prev_21, lots, "inclusive", protect=protect)["changed_after"], [])
                with self.assertRaises(ValueError):
                    compare(prev_21, lots, "strict", protect=protect)

    def test_locked_capacity_dates_day_limit_and_billion_units(self) -> None:
        mod = _load_daily_fefo()
        compare = mod.compare

        # Locked=True rejected for both protect settings.
        lots = [_lot("L1", "2026-12-11", "2027-01-10", 5)]
        for protect in (False, True):
            with self.assertRaises(ValueError):
                compare([_order("O1", "2026-12-14", 1, previous={"L1": 1}, locked=True)], lots, "strict", protect=protect)
            with self.assertRaises(ValueError):
                compare([_order("O1", "2026-12-14", 1)], [_lot("L1", "2027-01-15", "2027-01-10", 3)], "strict", protect=protect)
            with self.assertRaises(ValueError):
                compare([_order("O1", "2026-12-14", 6)], lots, "strict", protect=protect)
            with self.assertRaises(ValueError):
                compare(
                    [_order("O1", "2026-12-15", 1), _order("O2", "2026-12-14", 1)],
                    lots,
                    "strict",
                    protect=protect,
                )

        # 12 orders allowed, 13 rejected.
        lots_12 = [
            _lot("L0", "2026-12-11", "2027-01-05", 1),
            _lot("L1", "2026-12-11", "2027-01-15", 11),
        ]
        orders_12 = [_order("N0", "2026-12-14", 1, previous={})] + [
            _order(f"O{i:02d}", "2026-12-14", 1, previous={"L1": 1}) for i in range(1, 12)
        ]
        for protect in (False, True):
            res_12 = compare(orders_12, lots_12, "strict", protect=protect)
            _assert_output_shape_and_isolation(self, res_12, orders_12)
            self.assertEqual(res_12["changed_after"], [])

        orders_13 = [_order(f"O{i:02d}", "2026-12-14", 1, previous={}) for i in range(13)]
        lots_13 = [_lot("L1", "2026-12-11", "2027-01-15", 13)]
        for protect in (False, True):
            with self.assertRaises(ValueError):
                compare(orders_13, lots_13, "strict", protect=protect)

        # 10**9 scale without unit expansion (result assertions only, no wall-clock timer).
        g = 10**9
        lots_big = [
            _lot("L0", "2026-12-11", "2027-01-05", 2 * g),
            _lot("L1", "2026-12-11", "2027-01-20", 4 * g),
        ]
        orders_big = [
            _order("O0", "2026-12-14", g, previous={"L1": g}),
            _order("O1", "2026-12-14", g, previous={"L1": g}),
            _order("O2", "2026-12-14", 2 * g, previous={"L1": 2 * g}),
        ]
        res_big_false = compare(orders_big, lots_big, "strict", protect=False)
        res_big_true = compare(orders_big, lots_big, "strict", protect=True)
        _assert_output_shape_and_isolation(self, res_big_false, orders_big)
        _assert_output_shape_and_isolation(self, res_big_true, orders_big)
        self.assertEqual(res_big_false["changed_after"], ["O2"])
        self.assertEqual(res_big_false["optimized"][0]["picks"], {"L0": 2 * g})
        self.assertEqual(res_big_true["changed_after"], ["O0", "O1"])
        self.assertEqual(res_big_true["optimized"][2]["picks"], {"L1": 2 * g})

    def test_twelve_orders_without_zero_change_shortcut(self) -> None:
        mod = _load_daily_fefo()
        compare = mod.compare

        # 12 single-unit lots in ascending expiry and 12 reversed originals:
        # chronological changes all 12 originals (no zero-change shortcut), optimal reverses to 0 changes.
        lots_rev = [
            _lot(f"L{i:02d}", "2026-12-11", f"2027-01-{10 + i:02d}", 1)
            for i in range(12)
        ]
        orders_rev = [
            _order(f"O{i:02d}", "2026-12-14", 1, previous={f"L{11 - i:02d}": 1})
            for i in range(12)
        ]
        expected_ids_chron = [f"O{i:02d}" for i in range(12)]
        expected_ids_opt = [f"O{11 - i:02d}" for i in range(12)]

        for protect in (False, True):
            with self.subTest(case="reversed_12", protect=protect):
                res = compare(orders_rev, lots_rev, "strict", protect=protect)
                _assert_output_shape_and_isolation(self, res, orders_rev)
                self.assertEqual(res["changed_before"], expected_ids_chron)
                self.assertEqual(res["changed_after"], [])
                self.assertEqual([r["id"] for r in res["optimized"]], expected_ids_opt)
                for idx, row in enumerate(res["optimized"]):
                    self.assertEqual(row["picks"], {f"L{idx:02d}": 1})

        # 12 reversed originals shifted by an earlier forced lot L00 (13 lots L00..L12, orders want L12..L01):
        # in chronological order, O06 already receives L06 (12 - 6 = 6), so 11 originals change before
        # (all except O06); optimal still has 1 unavoidable change (O00 on L00) while preserving O06 on L06
        # in [0, 11, 10, ..., 1], which is lexicographically smallest among all 1-change orders.
        lots_shift = [
            _lot(f"L{i:02d}", "2026-12-11", f"2027-01-{10 + i:02d}", 1)
            for i in range(13)
        ]
        orders_shift = [
            _order(f"O{i:02d}", "2026-12-14", 1, previous={f"L{12 - i:02d}": 1})
            for i in range(12)
        ]
        expected_shift_before = [f"O{i:02d}" for i in range(12) if i != 6]
        expected_shift_opt = ["O00"] + [f"O{11 - i:02d}" for i in range(11)]
        for protect in (False, True):
            with self.subTest(case="shifted_12_nonzero_opt", protect=protect):
                res = compare(orders_shift, lots_shift, "strict", protect=protect)
                _assert_output_shape_and_isolation(self, res, orders_shift)
                self.assertEqual(res["changed_before"], expected_shift_before)
                self.assertEqual(res["changed_after"], ["O00"])
                self.assertEqual([r["id"] for r in res["optimized"]], expected_shift_opt)

    def test_protect_scaling_by_10_pow_170_preserves_exact_integer_comparison(self) -> None:
        mod = _load_daily_fefo()
        compare = mod.compare
        scenarios = dict((name, (policy, lots, orders)) for name, policy, lots, orders in _counterexample_scenarios())
        policy, base_lots, base_orders = scenarios["protection_costs_one_extra_order_one_to_two_worsening"]

        # Pure mathematical scaling property (not a physical volume): detects int/float mixing in DP/costs.
        scale = 10**170
        scaled_lots = [{**lot, "qty": lot["qty"] * scale} for lot in base_lots]
        scaled_orders = [
            {
                **o,
                "qty": o["qty"] * scale,
                "previous": {lid: qty * scale for lid, qty in o["previous"].items()},
            }
            for o in base_orders
        ]

        for protect in (False, True):
            with self.subTest(protect=protect):
                want = _enumerate_compare_oracle(scaled_orders, scaled_lots, policy, protect=protect)
                got = compare(scaled_orders, scaled_lots, policy, protect=protect)
                _assert_output_shape_and_isolation(self, got, scaled_orders)
                self.assertEqual(got, want)
        self.assertEqual(
            compare(scaled_orders, scaled_lots, policy, protect=True)["changed_after"],
            ["O0", "O1"],
        )
        self.assertEqual(
            compare(scaled_orders, scaled_lots, policy, protect=False)["changed_after"],
            ["O1"],
        )


if __name__ == "__main__":
    unittest.main()
