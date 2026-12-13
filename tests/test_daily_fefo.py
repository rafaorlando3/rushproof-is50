"""Independent contract and brute-force oracle tests for rushproof.daily_fefo (IS50-ONDAS-0448).

Stdlib only. Never implements rushproof.daily_fefo; imports it lazily in contract tests
so syntax and the independent small-scenario enumeration oracle can be verified in isolation.
"""

from __future__ import annotations

from copy import deepcopy
from datetime import date
import importlib
import itertools
import time
import unittest


EXPECTED_OUTPUT_KEYS = {"chronological", "optimized", "changed_before", "changed_after"}
EXPECTED_PICK_ROW_KEYS = {"id", "picks"}


def _load_optimize():
    mod = importlib.import_module("rushproof.daily_fefo")
    return mod.optimize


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


def _simulate_day_sequence(
    day_orders: list[dict],
    perm_indices: tuple[int, ...],
    remaining_lots: list[dict],
    ship_day: str,
    policy: str,
) -> tuple[list[dict], set[str], list[dict]]:
    """Simulate one day's contiguous FEFO allocation for a given intra-day permutation."""
    lots_copy = [dict(lot) for lot in remaining_lots]
    eligible = [
        lot
        for lot in lots_copy
        if lot["qty"] > 0 and _is_eligible(ship_day, lot["available"], lot["expiry"], policy)
    ]
    eligible.sort(key=lambda lot: (lot["expiry"], lot["id"]))

    rows: list[dict] = []
    changed_ids: set[str] = set()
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
        if order["previous"] and picks != order["previous"]:
            changed_ids.add(order["id"])
        rows.append({"id": order["id"], "picks": picks})

    return rows, changed_ids, lots_copy


def _enumerate_oracle(orders: list[dict], lots: list[dict], policy: str) -> dict:
    """Independent brute-force enumeration oracle for small synthetic scenarios."""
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
        c_rows, c_changed, rem_chron = _simulate_day_sequence(day_orders, identity, rem_chron, ship_day, policy)
        chronological_rows.extend(c_rows)
        changed_before_set.update(c_changed)

        best_key: tuple[int, tuple[int, ...]] | None = None
        best_result: tuple[list[dict], set[str], list[dict]] | None = None
        for perm in itertools.permutations(range(n)):
            o_rows, o_changed, next_rem = _simulate_day_sequence(day_orders, perm, rem_opt, ship_day, policy)
            key = (len(o_changed), perm)
            if best_key is None or key < best_key:
                best_key = key
                best_result = (o_rows, o_changed, next_rem)
        assert best_result is not None
        optimized_rows.extend(best_result[0])
        changed_after_set.update(best_result[1])
        rem_opt = best_result[2]

    changed_before = [o["id"] for o in orders if o["id"] in changed_before_set]
    changed_after = [o["id"] for o in orders if o["id"] in changed_after_set]
    return {
        "chronological": chronological_rows,
        "optimized": optimized_rows,
        "changed_before": changed_before,
        "changed_after": changed_after,
    }


def _assert_output_shape(tc: unittest.TestCase, result: dict, expected_count: int) -> None:
    tc.assertIs(type(result), dict)
    tc.assertEqual(set(result.keys()), EXPECTED_OUTPUT_KEYS)
    for list_key in ("chronological", "optimized"):
        rows = result[list_key]
        tc.assertIs(type(rows), list)
        tc.assertEqual(len(rows), expected_count)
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


class TestReferenceOracleSelfCheck(unittest.TestCase):
    """Validates the independent brute-force oracle in isolation (no daily_fefo import)."""

    def test_oracle_reduces_changed_originals_and_preserves_input_order_in_changed_after(self) -> None:
        # New order N1 arrives first chronologically and shifts O1/O2 off their previous lots.
        # Moving N1 after O1/O2 preserves both O1 and O2 on their exact previous lots.
        lots = [
            _lot("L1", "2026-12-11", "2027-01-10", 2),
            _lot("L2", "2026-12-11", "2027-01-12", 2),
        ]
        orders = [
            _order("N1", "2026-12-14", 1, previous={}),
            _order("O1", "2026-12-14", 2, previous={"L1": 2}),
            _order("O2", "2026-12-14", 1, previous={"L2": 1}),
        ]
        res = _enumerate_oracle(orders, lots, "strict")
        self.assertEqual(res["changed_before"], ["O1"])
        self.assertEqual(res["changed_after"], [])
        self.assertEqual([r["id"] for r in res["optimized"]], ["O1", "N1", "O2"])

    def test_oracle_tie_breaks_by_lexicographic_input_index_sequence(self) -> None:
        # L1, L2, L3 expire in ascending order with qty 1 each.
        # O0 wants L3; N-ZETA (idx 1) and N-ALPHA (idx 2) are new orders with reverse-alphabetical IDs.
        # Optimal permutations (0 changed originals): [1, 2, 0] and [2, 1, 0].
        # Tie-break must choose lexicographically smallest index sequence [1, 2, 0], not alphabetical ID.
        lots = [
            _lot("L1", "2026-12-11", "2027-01-10", 1),
            _lot("L2", "2026-12-11", "2027-01-11", 1),
            _lot("L3", "2026-12-11", "2027-01-12", 1),
        ]
        orders = [
            _order("O0", "2026-12-14", 1, previous={"L3": 1}),
            _order("N-ZETA", "2026-12-14", 1, previous={}),
            _order("N-ALPHA", "2026-12-14", 1, previous={}),
        ]
        res = _enumerate_oracle(orders, lots, "strict")
        self.assertEqual(res["changed_before"], ["O0"])
        self.assertEqual(res["changed_after"], [])
        self.assertEqual([r["id"] for r in res["optimized"]], ["N-ZETA", "N-ALPHA", "O0"])


class TestDailyFefoContract(unittest.TestCase):
    """Independent contract tests for rushproof.daily_fefo.optimize."""

    def test_matches_bruteforce_enumeration_across_synthetic_scenarios(self) -> None:
        optimize = _load_optimize()
        scenarios = [
            (
                "single_day_new_order_displaces_originals",
                "strict",
                [
                    _lot("L1", "2026-12-11", "2027-01-10", 2),
                    _lot("L2", "2026-12-11", "2027-01-12", 2),
                ],
                [
                    _order("N1", "2026-12-14", 1, previous={}),
                    _order("O1", "2026-12-14", 2, previous={"L1": 2}),
                    _order("O2", "2026-12-14", 1, previous={"L2": 1}),
                ],
            ),
            (
                "cross_lot_split_and_same_expiry_id_tie",
                "inclusive",
                [
                    _lot("LOT-A", "2026-12-11", "2027-01-10", 2),
                    _lot("LOT-B", "2026-12-11", "2027-01-10", 3),
                    _lot("LOT-C", "2026-12-11", "2027-01-15", 2),
                ],
                [
                    _order("N1", "2026-12-14", 2, previous={}),
                    _order("O1", "2026-12-14", 3, previous={"LOT-A": 2, "LOT-B": 1}),
                    _order("O2", "2026-12-14", 2, previous={"LOT-B": 2}),
                ],
            ),
            (
                "multi_day_carryover_with_new_arrival_and_input_order_changed_after",
                "strict",
                [
                    _lot("L1", "2026-12-11", "2027-01-10", 3),
                    _lot("L2", "2026-12-11", "2027-01-20", 4),
                    _lot("L0", "2026-12-15", "2027-01-09", 2),
                ],
                [
                    _order("D1-N", "2026-12-14", 1, previous={}),
                    _order("D1-O1", "2026-12-14", 2, previous={"L1": 2}),
                    _order("D2-O1", "2026-12-15", 1, previous={"L2": 1}),
                    _order("D2-O2", "2026-12-15", 2, previous={"L0": 2}),
                    _order("D2-O3", "2026-12-15", 2, previous={"L1": 1, "L2": 1}),
                ],
            ),
            (
                "all_new_orders_preserve_input_order",
                "strict",
                [_lot("L1", "2026-12-11", "2027-01-10", 5)],
                [
                    _order("N1", "2026-12-14", 2, previous={}),
                    _order("N2", "2026-12-14", 1, previous={}),
                    _order("N3", "2026-12-14", 2, previous={}),
                ],
            ),
        ]

        for label, policy, lots, orders in scenarios:
            with self.subTest(scenario=label):
                orders_snap = deepcopy(orders)
                lots_snap = deepcopy(lots)
                got = optimize(orders, lots, policy)
                want = _enumerate_oracle(orders_snap, lots_snap, policy)
                _assert_output_shape(self, got, len(orders_snap))
                self.assertEqual(got, want)
                self.assertEqual(orders, orders_snap, "optimize mutated orders")
                self.assertEqual(lots, lots_snap, "optimize mutated lots")

    def test_expiry_boundary_strict_gt21_vs_inclusive_ge21(self) -> None:
        optimize = _load_optimize()
        # Ship 2026-12-14:
        #   2027-01-03 => 20 days (ineligible in both)
        #   2027-01-04 => 21 days (eligible ONLY in inclusive)
        #   2027-01-05 => 22 days (eligible in both)
        lots = [
            _lot("L20", "2026-12-11", "2027-01-03", 5),
            _lot("L21", "2026-12-11", "2027-01-04", 2),
            _lot("L22", "2026-12-11", "2027-01-05", 2),
        ]
        orders = [_order("N1", "2026-12-14", 2, previous={})]

        res_inc = optimize(orders, lots, "inclusive")
        self.assertEqual(res_inc["chronological"], [{"id": "N1", "picks": {"L21": 2}}])
        self.assertEqual(res_inc["optimized"], [{"id": "N1", "picks": {"L21": 2}}])

        res_str = optimize(orders, lots, "strict")
        self.assertEqual(res_str["chronological"], [{"id": "N1", "picks": {"L22": 2}}])
        self.assertEqual(res_str["optimized"], [{"id": "N1", "picks": {"L22": 2}}])

        # Previous referencing the 21-day lot is valid in inclusive, rejected in strict.
        orders_prev_21 = [_order("O1", "2026-12-14", 2, previous={"L21": 2})]
        res_prev_inc = optimize(orders_prev_21, lots, "inclusive")
        self.assertEqual(res_prev_inc["changed_after"], [])
        with self.assertRaises(ValueError):
            optimize(orders_prev_21, lots, "strict")

    def test_multi_day_lot_expires_between_day1_and_day2(self) -> None:
        optimize = _load_optimize()
        # L1 expires 2027-01-05: 22 days on 2026-12-14 (strict ok), 21 days on 2026-12-15 (strict ineligible, inclusive ok).
        lots = [
            _lot("L1", "2026-12-11", "2027-01-05", 4),
            _lot("L2", "2026-12-11", "2027-01-20", 4),
        ]
        orders = [
            _order("D1", "2026-12-14", 2, previous={"L1": 2}),
            _order("D2", "2026-12-15", 2, previous={}),
        ]
        res_strict = optimize(orders, lots, "strict")
        self.assertEqual(res_strict["optimized"][0]["picks"], {"L1": 2})
        self.assertEqual(res_strict["optimized"][1]["picks"], {"L2": 2})

        res_inc = optimize(orders, lots, "inclusive")
        self.assertEqual(res_inc["optimized"][0]["picks"], {"L1": 2})
        self.assertEqual(res_inc["optimized"][1]["picks"], {"L1": 2})

    def test_tie_breaks_by_lexicographic_input_index_sequence(self) -> None:
        optimize = _load_optimize()
        # Reverse-alphabetical IDs on the two new orders disambiguate index-order tie-breaking
        # ([1, 2, 0] -> N-ZETA, N-ALPHA, O0) from alphabetical ID sorting ([2, 1, 0]).
        lots = [
            _lot("L1", "2026-12-11", "2027-01-10", 1),
            _lot("L2", "2026-12-11", "2027-01-11", 1),
            _lot("L3", "2026-12-11", "2027-01-12", 1),
        ]
        orders = [
            _order("O0", "2026-12-14", 1, previous={"L3": 1}),
            _order("N-ZETA", "2026-12-14", 1, previous={}),
            _order("N-ALPHA", "2026-12-14", 1, previous={}),
        ]
        got = optimize(orders, lots, "strict")
        want = _enumerate_oracle(orders, lots, "strict")
        self.assertEqual(got, want)
        self.assertEqual(got["changed_before"], ["O0"])
        self.assertEqual(got["changed_after"], [])
        self.assertEqual([r["id"] for r in got["optimized"]], ["N-ZETA", "N-ALPHA", "O0"])

        # When input order already ties for optimal, keep input order [0, 1].
        lots2 = [_lot("L1", "2026-12-11", "2027-01-10", 2)]
        orders2 = [
            _order("Z-FIRST", "2026-12-14", 1, previous={"L1": 1}),
            _order("A-SECOND", "2026-12-14", 1, previous={"L1": 1}),
        ]
        got2 = optimize(orders2, lots2, "strict")
        self.assertEqual([r["id"] for r in got2["optimized"]], ["Z-FIRST", "A-SECOND"])

    def test_output_picks_share_no_mutable_references(self) -> None:
        optimize = _load_optimize()
        lots = [
            _lot("L1", "2026-12-11", "2027-01-10", 2),
            _lot("L2", "2026-12-11", "2027-01-15", 2),
        ]
        orders = [
            _order("O1", "2026-12-14", 2, previous={"L1": 2}),
            _order("O2", "2026-12-14", 2, previous={"L2": 2}),
        ]
        res = optimize(orders, lots, "strict")
        _assert_output_shape(self, res, 2)

        chron_picks = [row["picks"] for row in res["chronological"]]
        opt_picks = [row["picks"] for row in res["optimized"]]
        prev_dicts = [o["previous"] for o in orders]

        all_dicts = chron_picks + opt_picks + prev_dicts
        self.assertEqual(len({id(d) for d in all_dicts}), len(all_dicts))

        chron_picks[0]["L1"] = 999
        chron_picks[0]["INJECTED"] = 1
        self.assertEqual(opt_picks[0], {"L1": 2})
        self.assertEqual(orders[0]["previous"], {"L1": 2})

    def test_locked_true_rejected_for_safety(self) -> None:
        optimize = _load_optimize()
        lots = [_lot("L1", "2026-12-11", "2027-01-10", 5)]
        for label, orders in (
            ("locked_original", [_order("O1", "2026-12-14", 1, previous={"L1": 1}, locked=True)]),
            ("locked_new", [_order("N1", "2026-12-14", 1, previous={}, locked=True)]),
            (
                "locked_second_order",
                [
                    _order("O1", "2026-12-14", 1, previous={"L1": 1}, locked=False),
                    _order("O2", "2026-12-14", 1, previous={"L1": 1}, locked=True),
                ],
            ),
        ):
            with self.subTest(case=label):
                with self.assertRaises(ValueError):
                    optimize(orders, lots, "strict")

    def test_day_limit_allows_12_and_rejects_13(self) -> None:
        optimize = _load_optimize()
        # 12 orders on one day: 1 new order first + 11 originals on L1 (10 units) and L2 (2 units).
        lots_12 = [
            _lot("L1", "2026-12-11", "2027-01-10", 10),
            _lot("L2", "2026-12-11", "2027-01-15", 2),
        ]
        orders_12 = [_order("N0", "2026-12-14", 1, previous={})]
        for i in range(1, 11):
            orders_12.append(_order(f"O{i:02d}", "2026-12-14", 1, previous={"L1": 1}))
        orders_12.append(_order("O11", "2026-12-14", 1, previous={"L2": 1}))

        res_12 = optimize(orders_12, lots_12, "strict")
        _assert_output_shape(self, res_12, 12)
        self.assertEqual(res_12["changed_before"], ["O10"])
        self.assertEqual(res_12["changed_after"], [])

        # 24 orders split 12 + 12 across two days must also succeed.
        lots_24 = [_lot("L1", "2026-12-11", "2027-01-20", 24)]
        orders_24 = [
            _order(f"D1-{i:02d}", "2026-12-14", 1, previous={"L1": 1}) for i in range(12)
        ] + [
            _order(f"D2-{i:02d}", "2026-12-15", 1, previous={"L1": 1}) for i in range(12)
        ]
        res_24 = optimize(orders_24, lots_24, "strict")
        _assert_output_shape(self, res_24, 24)
        self.assertEqual(res_24["changed_after"], [])

        # 13 orders on a single day must fail closed with ValueError.
        lots_13 = [_lot("L1", "2026-12-11", "2027-01-20", 13)]
        orders_13 = [_order(f"O{i:02d}", "2026-12-14", 1, previous={}) for i in range(13)]
        with self.assertRaises(ValueError):
            optimize(orders_13, lots_13, "strict")

    def test_billion_unit_quantities_without_unit_expansion(self) -> None:
        optimize = _load_optimize()
        g = 10**9
        lots = [
            _lot("L1", "2026-12-11", "2027-01-10", 2 * g),
            _lot("L2", "2026-12-11", "2027-01-15", 3 * g),
        ]
        orders = [
            _order("N1", "2026-12-14", g, previous={}),
            _order("O1", "2026-12-14", 2 * g, previous={"L1": 2 * g}),
            _order("O2", "2026-12-14", 2 * g, previous={"L2": 2 * g}),
        ]
        t0 = time.monotonic()
        res = optimize(orders, lots, "strict")
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 2.0, f"billion-unit call took {elapsed:.2f}s (possible unit expansion)")
        _assert_output_shape(self, res, 3)
        self.assertEqual(res["changed_before"], ["O1"])
        self.assertEqual(res["changed_after"], [])
        self.assertEqual([r["id"] for r in res["optimized"]], ["O1", "N1", "O2"])
        self.assertEqual(res["optimized"][0]["picks"], {"L1": 2 * g})
        self.assertEqual(res["optimized"][1]["picks"], {"L2": g})
        self.assertEqual(res["optimized"][2]["picks"], {"L2": 2 * g})

    def test_invalid_inputs_capacity_dates_previous_and_types_raise_value_error(self) -> None:
        optimize = _load_optimize()
        valid_lots = [_lot("L1", "2026-12-11", "2027-01-10", 3)]
        valid_orders = [_order("O1", "2026-12-14", 1, previous={"L1": 1})]

        bad_cases: list[tuple[str, object, object, object]] = [
            ("empty_orders", [], valid_lots, "strict"),
            ("empty_lots", valid_orders, [], "strict"),
            ("orders_not_list", tuple(valid_orders), valid_lots, "strict"),
            ("lots_not_list", valid_orders, tuple(valid_lots), "strict"),
            ("invalid_policy_name", valid_orders, valid_lots, "relaxed"),
            ("invalid_policy_case", valid_orders, valid_lots, "STRICT"),
            ("invalid_policy_none", valid_orders, valid_lots, None),
            (
                "order_extra_field",
                [{**valid_orders[0], "extra": 1}],
                valid_lots,
                "strict",
            ),
            (
                "order_missing_field",
                [{k: v for k, v in valid_orders[0].items() if k != "locked"}],
                valid_lots,
                "strict",
            ),
            (
                "lot_extra_field",
                valid_orders,
                [{**valid_lots[0], "sku": "PART001"}],
                "strict",
            ),
            (
                "lot_missing_field",
                valid_orders,
                [{k: v for k, v in valid_lots[0].items() if k != "available"}],
                "strict",
            ),
            ("order_id_empty", [_order("", "2026-12-14", 1)], valid_lots, "strict"),
            ("order_id_whitespace", [_order(" O1", "2026-12-14", 1)], valid_lots, "strict"),
            ("lot_id_whitespace", valid_orders, [_lot("L1 ", "2026-12-11", "2027-01-10", 3)], "strict"),
            (
                "duplicate_order_id",
                [_order("O1", "2026-12-14", 1), _order("O1", "2026-12-15", 1)],
                valid_lots,
                "strict",
            ),
            (
                "duplicate_lot_id",
                [_order("O1", "2026-12-14", 1)],
                [
                    _lot("L1", "2026-12-11", "2027-01-10", 2),
                    _lot("L1", "2026-12-11", "2027-01-12", 2),
                ],
                "strict",
            ),
            (
                "non_monotonic_ship_dates",
                [_order("O1", "2026-12-15", 1), _order("O2", "2026-12-14", 1)],
                valid_lots,
                "strict",
            ),
            ("bad_ship_date", [_order("O1", "2026-02-30", 1)], valid_lots, "strict"),
            ("bad_ship_format", [_order("O1", "14/12/2026", 1)], valid_lots, "strict"),
            ("bad_available_date", valid_orders, [_lot("L1", "2026-13-01", "2027-01-10", 3)], "strict"),
            ("bad_expiry_date", valid_orders, [_lot("L1", "2026-12-11", "2027-01-10 12:00:00", 3)], "strict"),
            (
                "lot_expiry_before_available",
                [_order("O1", "2026-12-14", 1)],
                [
                    _lot("L1", "2026-12-11", "2027-01-10", 3),
                    _lot("L-BAD", "2027-01-15", "2027-01-10", 3),
                ],
                "strict",
            ),
            ("order_qty_zero", [_order("O1", "2026-12-14", 0)], valid_lots, "strict"),
            ("order_qty_negative", [_order("O1", "2026-12-14", -1)], valid_lots, "strict"),
            ("order_qty_bool", [_order("O1", "2026-12-14", True)], valid_lots, "strict"),
            ("order_qty_float", [_order("O1", "2026-12-14", 1.0)], valid_lots, "strict"),
            ("lot_qty_zero", [_order("O1", "2026-12-14", 1)], [_lot("L1", "2026-12-11", "2027-01-10", 0)], "strict"),
            ("lot_qty_bool", [_order("O1", "2026-12-14", 1)], [_lot("L1", "2026-12-11", "2027-01-10", True)], "strict"),
            ("lot_qty_float", [_order("O1", "2026-12-14", 1)], [_lot("L1", "2026-12-11", "2027-01-10", 3.0)], "strict"),
            ("locked_non_bool_int", [_order("O1", "2026-12-14", 1, locked=0)], valid_lots, "strict"),  # type: ignore[arg-type]
            (
                "previous_qty_bool",
                [_order("O1", "2026-12-14", 1, previous={"L1": True})],
                valid_lots,
                "strict",
            ),
            (
                "previous_qty_zero",
                [_order("O1", "2026-12-14", 1, previous={"L1": 0})],
                valid_lots,
                "strict",
            ),
            (
                "previous_sum_mismatch",
                [_order("O1", "2026-12-14", 2, previous={"L1": 1})],
                valid_lots,
                "strict",
            ),
            (
                "previous_unknown_lot",
                [_order("O1", "2026-12-14", 1, previous={"NO-SUCH-LOT": 1})],
                valid_lots,
                "strict",
            ),
            (
                "previous_unavailable_on_ship_day",
                [_order("O1", "2026-12-14", 1, previous={"L2": 1})],
                [
                    _lot("L1", "2026-12-11", "2027-01-10", 3),
                    _lot("L2", "2026-12-15", "2027-01-10", 3),
                ],
                "strict",
            ),
            (
                "previous_aggregate_exceeds_lot_qty",
                [
                    _order("O1", "2026-12-14", 2, previous={"L1": 2}),
                    _order("O2", "2026-12-14", 2, previous={"L1": 2}),
                ],
                [
                    _lot("L1", "2026-12-11", "2027-01-10", 3),
                    _lot("L2", "2026-12-11", "2027-01-15", 5),
                ],
                "strict",
            ),
            (
                "previous_aggregate_exceeds_single_unit_lot_L2",
                [
                    _order("O0", "2026-12-14", 1, previous={"L3": 1}),
                    _order("O1", "2026-12-14", 1, previous={"L2": 1}),
                    _order("O2", "2026-12-14", 1, previous={"L2": 1}),
                ],
                [
                    _lot("L1", "2026-12-11", "2027-01-10", 1),
                    _lot("L2", "2026-12-11", "2027-01-11", 1),
                    _lot("L3", "2026-12-11", "2027-01-12", 1),
                ],
                "strict",
            ),
            (
                "insufficient_eligible_stock_day1",
                [_order("O1", "2026-12-14", 4)],
                valid_lots,
                "strict",
            ),
            (
                "insufficient_eligible_stock_day2_after_carryover",
                [_order("O1", "2026-12-14", 2), _order("O2", "2026-12-15", 2)],
                valid_lots,
                "strict",
            ),
        ]

        for label, orders, lots, policy in bad_cases:
            with self.subTest(case=label):
                with self.assertRaises(ValueError):
                    optimize(orders, lots, policy)


if __name__ == "__main__":
    unittest.main()
