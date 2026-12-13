"""Independent enumeration oracle and snapshot tests for rushproof.daily_fefo.pin_arrival (IS50-RADAR-0518).

Stdlib only. Does not implement pin_arrival; imports rushproof.daily_fefo.pin_arrival lazily
so syntax and the independent enumeration oracle can be verified in isolation before integration.
Snapshot tests require IS50_DATASET and skip cleanly when unset.
"""

from __future__ import annotations

from copy import deepcopy
from datetime import date
import importlib
import itertools
import os
from pathlib import Path
import unittest

from tests.test_daily_fefo_snapshot import ARRIVAL_ID, build_case


EXPECTED_OUTPUT_KEYS = {"chronological", "optimized", "changed_before", "changed_after"}
EXPECTED_PICK_ROW_KEYS = {"id", "picks"}
EXPECTED_RECEIPT_KEYS = {
    "simulation",
    "policy",
    "arrival_id",
    "available",
    "expiry",
    "chronological",
    "protected",
    "pinned",
    "exposure",
}
EXPECTED_SUMMARY_KEYS = {"changed_orders", "rebound_units", "split_orders"}
EXPECTED_EXPOSURE_ROW_KEYS = {"id", "ship", "chronological", "protected", "pinned", "days_left"}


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
) -> tuple[list[dict], dict[int, int], dict[int, dict[str, int]], int, list[dict]]:
    lots_copy = [dict(lot) for lot in remaining_lots]
    eligible = [
        lot
        for lot in lots_copy
        if lot["qty"] > 0 and _is_eligible(ship_day, lot["available"], lot["expiry"], policy)
    ]
    eligible.sort(key=lambda lot: (lot["expiry"], lot["id"]))

    rows: list[dict] = []
    cost_by_idx: dict[int, int] = {}
    picks_by_idx: dict[int, dict[str, int]] = {}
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
        picks_by_idx[idx] = picks
        rows.append({"id": order["id"], "picks": picks})

    return rows, cost_by_idx, picks_by_idx, splits, lots_copy


def _enumerate_pin_arrival_oracle(
    orders: list[dict],
    lots: list[dict],
    policy: str,
    *,
    arrival_id: str,
) -> dict:
    """Independent brute-force enumeration oracle for rushproof.daily_fefo.pin_arrival."""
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
        c_rows, base_costs, base_picks, _, rem_chron = _simulate_day_sequence(
            day_orders, identity, rem_chron, ship_day, policy
        )
        chronological_rows.extend(c_rows)
        for i, order in enumerate(day_orders):
            if order["previous"] and base_costs[i] > 0:
                changed_before_set.add(order["id"])

        best_key: tuple[int, int, int, tuple[int, ...]] | None = None
        best_result: tuple[list[dict], dict[int, int], list[dict]] | None = None
        for perm in itertools.permutations(range(n)):
            o_rows, o_costs, o_picks, o_splits, next_rem = _simulate_day_sequence(
                day_orders, perm, rem_opt, ship_day, policy
            )
            if any(day_orders[i]["previous"] and o_costs[i] > base_costs[i] for i in range(n)):
                continue
            if any(
                o_picks[i].get(arrival_id, 0) != base_picks[i].get(arrival_id, 0)
                for i in range(n)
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
    all_dicts = (
        [r["picks"] for r in result["chronological"]]
        + [r["picks"] for r in result["optimized"]]
        + [o["previous"] for o in orders]
    )
    tc.assertEqual(len({id(d) for d in all_dicts}), len(all_dicts), "shared mutable picks dict")


def _arrival_by_order(rows: list[dict], arrival_id: str) -> dict[str, int]:
    return {row["id"]: row["picks"].get(arrival_id, 0) for row in rows}


def _synthetic_scenarios() -> list[tuple[str, str, str, list[dict], list[dict]]]:
    return [
        (
            "simple_protection_transfers_arrival_pin_blocks_transfer",
            "strict",
            "ARR",
            [
                _lot("ARR", "2026-12-14", "2027-01-05", 2),
                _lot("L1", "2026-12-11", "2027-01-20", 4),
            ],
            [
                _order("O0", "2026-12-14", 1, previous={"L1": 1}),
                _order("O1", "2026-12-14", 1, previous={"L1": 1}),
                _order("N2", "2026-12-14", 2, previous={}),
            ],
        ),
        (
            "pin_blocks_arrival_transfer_yet_still_improves_remaining_orders",
            "strict",
            "ARR",
            [
                _lot("ARR", "2026-12-14", "2027-01-05", 1),
                _lot("L1", "2026-12-11", "2027-01-10", 2),
                _lot("L2", "2026-12-11", "2027-01-20", 2),
            ],
            [
                _order("O0", "2026-12-14", 1, previous={"L2": 1}),
                _order("N1", "2026-12-14", 1, previous={}),
                _order("O2", "2026-12-14", 2, previous={"L1": 2}),
                _order("O3", "2026-12-14", 1, previous={"L2": 1}),
            ],
        ),
        (
            "new_order_keeps_chronological_arrival_while_eliminating_split_on_other_new_orders",
            "strict",
            "ARR",
            [
                _lot("ARR", "2026-12-14", "2027-01-05", 1),
                _lot("L1", "2026-12-11", "2027-01-10", 2),
                _lot("L2", "2026-12-11", "2027-01-15", 2),
            ],
            [
                _order("N-ARR", "2026-12-14", 1, previous={}),
                _order("N-ZETA", "2026-12-14", 1, previous={}),
                _order("N-MID", "2026-12-14", 2, previous={}),
                _order("N-ALPHA", "2026-12-14", 1, previous={}),
            ],
        ),
        (
            "multi_day_arrival_pinned_on_day2_with_carryover",
            "inclusive",
            "ARR",
            [
                _lot("ARR", "2026-12-15", "2027-01-05", 1),
                _lot("L1", "2026-12-11", "2027-01-10", 3),
                _lot("L2", "2026-12-11", "2027-01-20", 4),
            ],
            [
                _order("D1-N", "2026-12-14", 1, previous={}),
                _order("D1-O1", "2026-12-14", 2, previous={"L1": 2}),
                _order("D2-O0", "2026-12-15", 1, previous={"L2": 1}),
                _order("D2-N1", "2026-12-15", 1, previous={}),
                _order("D2-O2", "2026-12-15", 2, previous={"L2": 2}),
            ],
        ),
    ]


class TestPinArrivalOracleSelfCheck(unittest.TestCase):
    """Validates the independent enumeration oracle in isolation (no pin_arrival import)."""

    def test_oracle_blocks_arrival_transfer_and_allows_non_arrival_improvement(self) -> None:
        scenarios = {name: (policy, arr, lots, orders) for name, policy, arr, lots, orders in _synthetic_scenarios()}

        # Case 1: pin blocks transferring ARR from O0/O1 onto N2.
        policy, arr, lots, orders = scenarios["simple_protection_transfers_arrival_pin_blocks_transfer"]
        res = _enumerate_pin_arrival_oracle(orders, lots, policy, arrival_id=arr)
        self.assertEqual(res["changed_before"], ["O0", "O1"])
        self.assertEqual(res["changed_after"], ["O0", "O1"])
        self.assertEqual(_arrival_by_order(res["optimized"], arr), {"O0": 1, "O1": 1, "N2": 0})

        # Case 2: pin keeps O0 on ARR:1 and N1 on ARR:0, yet still fixes O2 (2 -> 1 changed).
        policy2, arr2, lots2, orders2 = scenarios["pin_blocks_arrival_transfer_yet_still_improves_remaining_orders"]
        res2 = _enumerate_pin_arrival_oracle(orders2, lots2, policy2, arrival_id=arr2)
        self.assertEqual(res2["changed_before"], ["O0", "O2"])
        self.assertEqual(res2["changed_after"], ["O0"])
        self.assertEqual([r["id"] for r in res2["optimized"]], ["O0", "O2", "N1", "O3"])
        self.assertEqual(_arrival_by_order(res2["optimized"], arr2), {"O0": 1, "N1": 0, "O2": 0, "O3": 0})

    def test_oracle_pins_new_order_arrival_and_eliminates_split(self) -> None:
        scenarios = {name: (policy, arr, lots, orders) for name, policy, arr, lots, orders in _synthetic_scenarios()}
        policy, arr, lots, orders = scenarios[
            "new_order_keeps_chronological_arrival_while_eliminating_split_on_other_new_orders"
        ]
        res = _enumerate_pin_arrival_oracle(orders, lots, policy, arrival_id=arr)
        self.assertEqual(_arrival_by_order(res["optimized"], arr), {"N-ARR": 1, "N-ZETA": 0, "N-MID": 0, "N-ALPHA": 0})
        self.assertEqual([r["id"] for r in res["optimized"]], ["N-ARR", "N-ZETA", "N-ALPHA", "N-MID"])
        self.assertTrue(all(len(r["picks"]) == 1 for r in res["optimized"]))


class TestPinArrivalContract(unittest.TestCase):
    """Independent synthetic contract tests for rushproof.daily_fefo.pin_arrival."""

    def test_matches_enumeration_oracle_and_contrasts_with_compare_protect_true(self) -> None:
        mod = _load_daily_fefo()
        pin_arrival = mod.pin_arrival

        for label, policy, arr, lots, orders in _synthetic_scenarios():
            with self.subTest(scenario=label):
                orders_snap = deepcopy(orders)
                lots_snap = deepcopy(lots)
                got = pin_arrival(orders, lots, policy, arrival_id=arr)
                want = _enumerate_pin_arrival_oracle(orders_snap, lots_snap, policy, arrival_id=arr)
                _assert_output_shape_and_isolation(self, got, orders_snap)
                self.assertEqual(got, want)
                self.assertEqual(orders, orders_snap, "pin_arrival mutated orders")
                self.assertEqual(lots, lots_snap, "pin_arrival mutated lots")
                self.assertEqual(
                    _arrival_by_order(got["optimized"], arr),
                    _arrival_by_order(got["chronological"], arr),
                )

        # Direct contrast: compare(..., protect=True) transfers ARR to N2 (0 changed),
        # whereas pin_arrival(..., arrival_id="ARR") blocks that transfer (2 changed).
        _, policy, arr, lots, orders = _synthetic_scenarios()[0]
        cmp_res = mod.compare(orders, lots, policy, protect=True)
        pin_res = pin_arrival(orders, lots, policy, arrival_id=arr)
        self.assertEqual(cmp_res["changed_after"], [])
        self.assertEqual(_arrival_by_order(cmp_res["optimized"], arr)["N2"], 2)
        self.assertEqual(pin_res["changed_after"], ["O0", "O1"])
        self.assertEqual(_arrival_by_order(pin_res["optimized"], arr)["N2"], 0)

    def test_arrival_id_validation_and_error_cases(self) -> None:
        mod = _load_daily_fefo()
        pin_arrival = mod.pin_arrival
        lots = [
            _lot("ARR", "2026-12-14", "2027-01-05", 1),
            _lot("L1", "2026-12-11", "2027-01-20", 3),
        ]
        orders = [
            _order("O0", "2026-12-14", 1, previous={"L1": 1}),
            _order("N1", "2026-12-14", 1, previous={}),
        ]

        # Keyword-only signature.
        with self.assertRaises(TypeError):
            pin_arrival(orders, lots, "strict")
        with self.assertRaises(TypeError):
            pin_arrival(orders, lots, "strict", "ARR")

        # Invalid arrival_id values.
        for bad_id in ("", "   ", " ARR", "ARR ", None, 123, True):
            with self.subTest(bad_id=bad_id):
                with self.assertRaises(ValueError):
                    pin_arrival(orders, lots, "strict", arrival_id=bad_id)  # type: ignore[arg-type]

        # arrival_id not in lots.
        with self.assertRaises(ValueError):
            pin_arrival(orders, lots, "strict", arrival_id="MISSING-LOT")

        # arrival_id present in previous.
        orders_prev_arr = [_order("O0", "2026-12-14", 1, previous={"ARR": 1})]
        with self.assertRaises(ValueError):
            pin_arrival(orders_prev_arr, lots, "strict", arrival_id="ARR")

        # arrival_id present in lots but unused in chronological (later expiry than L1).
        lots_unused = [
            _lot("L1", "2026-12-11", "2027-01-10", 3),
            _lot("ARR-LATE", "2026-12-14", "2027-02-01", 2),
        ]
        with self.assertRaises(ValueError):
            pin_arrival(orders, lots_unused, "strict", arrival_id="ARR-LATE")

        # Locked order rejected.
        with self.assertRaises(ValueError):
            pin_arrival(
                [_order("O0", "2026-12-14", 1, previous={"L1": 1}, locked=True)],
                lots,
                "strict",
                arrival_id="ARR",
            )

    def test_arrival_receipt_synthetic_exposure_and_counts(self) -> None:
        mod = _load_daily_fefo()
        arrival_receipt = mod.arrival_receipt

        # O0 and O1 get ARR in chronological; protect=True shifts ARR (2 units) onto N2;
        # O3 on L2 receives 0 of ARR in all three plans and must be excluded from exposure.
        lots = [
            _lot("ARR", "2026-12-14", "2027-01-05", 2),
            _lot("L1", "2026-12-11", "2027-01-20", 2),  # Fully used on day one. O3 keeps L2.
            _lot("L2", "2026-12-11", "2027-01-25", 1),
        ]
        orders = [
            _order("O0", "2026-12-14", 1, previous={"L1": 1}),
            _order("O1", "2026-12-14", 1, previous={"L1": 1}),
            _order("N2", "2026-12-14", 2, previous={}),
            _order("O3", "2026-12-15", 1, previous={"L2": 1}),
        ]
        frozen = deepcopy((orders, lots))

        rec = arrival_receipt(orders, lots, "strict", arrival_id="ARR")
        self.assertEqual((orders, lots), frozen, "arrival_receipt mutated inputs")
        self.assertIs(type(rec), dict)
        self.assertEqual(set(rec.keys()), EXPECTED_RECEIPT_KEYS)
        self.assertIs(type(rec["simulation"]), bool)
        self.assertTrue(rec["simulation"])
        self.assertEqual(rec["policy"], "strict")
        self.assertEqual(rec["arrival_id"], "ARR")
        self.assertEqual(rec["available"], "2026-12-14")
        self.assertEqual(rec["expiry"], "2027-01-05")

        for plan_key in ("chronological", "protected", "pinned"):
            summary = rec[plan_key]
            self.assertIs(type(summary), dict)
            self.assertEqual(set(summary.keys()), EXPECTED_SUMMARY_KEYS)
            for v in summary.values():
                self.assertIs(type(v), int)

        self.assertEqual(rec["chronological"], {"changed_orders": 2, "rebound_units": 2, "split_orders": 0})
        self.assertEqual(rec["protected"], {"changed_orders": 0, "rebound_units": 0, "split_orders": 0})
        self.assertEqual(rec["pinned"], {"changed_orders": 2, "rebound_units": 2, "split_orders": 0})

        expected_exposure = [
            {"id": "O0", "ship": "2026-12-14", "chronological": 1, "protected": 0, "pinned": 1, "days_left": 22},
            {"id": "O1", "ship": "2026-12-14", "chronological": 1, "protected": 0, "pinned": 1, "days_left": 22},
            {"id": "N2", "ship": "2026-12-14", "chronological": 0, "protected": 2, "pinned": 0, "days_left": 22},
        ]
        self.assertEqual(rec["exposure"], expected_exposure)
        for row in rec["exposure"]:
            self.assertEqual(set(row.keys()), EXPECTED_EXPOSURE_ROW_KEYS)
            for k in ("chronological", "protected", "pinned", "days_left"):
                self.assertIs(type(row[k]), int)

        # Validation mirrors pin_arrival.
        with self.assertRaises(TypeError):
            arrival_receipt(orders, lots, "strict")
        with self.assertRaises(ValueError):
            arrival_receipt(orders, lots, "strict", arrival_id="MISSING")


class TestPinArrivalOfficialSnapshot(unittest.TestCase):
    """Optional snapshot test using IS50_DATASET and tests.test_daily_fefo_snapshot.build_case."""

    @classmethod
    def setUpClass(cls) -> None:
        raw = os.environ.get("IS50_DATASET", "").strip()
        if not raw:
            raise unittest.SkipTest("IS50_DATASET is not set")
        ds = Path(raw)
        if not ds.is_dir():
            raise unittest.SkipTest(f"IS50_DATASET directory not found: {ds}")
        cls.dataset = ds

    def test_snapshot_strict_jan05_9_changed_19_units_and_exact_arrival_quantities(self) -> None:
        mod = _load_daily_fefo()
        case = build_case(self.dataset, "strict", "2027-01-05")
        frozen = deepcopy((case["rows"], case["lots"]))

        res = mod.pin_arrival(case["rows"], case["lots"], "strict", arrival_id=ARRIVAL_ID)
        self.assertEqual((case["rows"], case["lots"]), frozen, "pin_arrival mutated inputs")
        _assert_output_shape_and_isolation(self, res, case["rows"])

        rows_by_id = {r["id"]: r for r in case["rows"]}
        chron_picks = {r["id"]: r["picks"] for r in res["chronological"]}
        opt_picks = {r["id"]: r["picks"] for r in res["optimized"]}

        self.assertEqual(len(res["changed_before"]), 11)
        self.assertEqual(len(res["changed_after"]), 9)

        units_before = sum(
            _unit_displacement_cost(rows_by_id[oid]["previous"], chron_picks[oid])
            for oid in rows_by_id
            if rows_by_id[oid]["previous"]
        )
        units_after = sum(
            _unit_displacement_cost(rows_by_id[oid]["previous"], opt_picks[oid])
            for oid in rows_by_id
            if rows_by_id[oid]["previous"]
        )
        self.assertEqual(units_before, 23)
        self.assertEqual(units_after, 19)

        # No original order worsens its unit displacement cost vs chronological.
        for oid, row in rows_by_id.items():
            if row["previous"]:
                self.assertLessEqual(
                    _unit_displacement_cost(row["previous"], opt_picks[oid]),
                    _unit_displacement_cost(row["previous"], chron_picks[oid]),
                    f"original order {oid} worsened under pin_arrival",
                )

        # Every order (original and new) receives the exact chronological quantity of ARRIVAL_ID.
        self.assertEqual(
            _arrival_by_order(res["optimized"], ARRIVAL_ID),
            _arrival_by_order(res["chronological"], ARRIVAL_ID),
        )
        self.assertEqual(sum(_arrival_by_order(res["optimized"], ARRIVAL_ID).values()), 7)

    def test_snapshot_jan04_strict_refused_and_inclusive_accepted(self) -> None:
        mod = _load_daily_fefo()
        case_strict = build_case(self.dataset, "strict", "2027-01-04")
        with self.assertRaises(ValueError):
            mod.pin_arrival(case_strict["rows"], case_strict["lots"], "strict", arrival_id=ARRIVAL_ID)

        case_inc = build_case(self.dataset, "inclusive", "2027-01-04")
        res_inc = mod.pin_arrival(case_inc["rows"], case_inc["lots"], "inclusive", arrival_id=ARRIVAL_ID)
        _assert_output_shape_and_isolation(self, res_inc, case_inc["rows"])
        self.assertEqual(
            _arrival_by_order(res_inc["optimized"], ARRIVAL_ID),
            _arrival_by_order(res_inc["chronological"], ARRIVAL_ID),
        )
        self.assertEqual(sum(_arrival_by_order(res_inc["optimized"], ARRIVAL_ID).values()), 7)

    def test_snapshot_arrival_receipt_jan05_confirms_counts_and_f0e7e27c_divergence(self) -> None:
        mod = _load_daily_fefo()
        case = build_case(self.dataset, "strict", "2027-01-05")
        frozen = deepcopy((case["rows"], case["lots"]))

        rec = mod.arrival_receipt(case["rows"], case["lots"], "strict", arrival_id=ARRIVAL_ID)
        self.assertEqual((case["rows"], case["lots"]), frozen, "arrival_receipt mutated inputs")
        self.assertEqual(set(rec.keys()), EXPECTED_RECEIPT_KEYS)
        self.assertIs(type(rec["simulation"]), bool)
        self.assertTrue(rec["simulation"])
        self.assertEqual(rec["policy"], "strict")
        self.assertEqual(rec["arrival_id"], ARRIVAL_ID)
        self.assertEqual(rec["available"], "2026-12-14")
        self.assertEqual(rec["expiry"], "2027-01-05")

        self.assertEqual(rec["chronological"]["changed_orders"], 11)
        self.assertEqual(rec["chronological"]["rebound_units"], 23)
        self.assertEqual(rec["protected"]["changed_orders"], 7)
        self.assertEqual(rec["protected"]["rebound_units"], 15)
        self.assertEqual(rec["pinned"]["changed_orders"], 9)
        self.assertEqual(rec["pinned"]["rebound_units"], 19)

        # Cross-check against direct compare(..., protect=True) and pin_arrival calls.
        cmp_res = mod.compare(case["rows"], case["lots"], "strict", protect=True)
        pin_res = mod.pin_arrival(case["rows"], case["lots"], "strict", arrival_id=ARRIVAL_ID)
        chron_arr = _arrival_by_order(pin_res["chronological"], ARRIVAL_ID)
        prot_arr = _arrival_by_order(cmp_res["optimized"], ARRIVAL_ID)
        pin_arr = _arrival_by_order(pin_res["optimized"], ARRIVAL_ID)

        input_order_ids = [r["id"] for r in case["rows"]]
        exp_ids = [r["id"] for r in rec["exposure"]]
        self.assertEqual(exp_ids, [oid for oid in input_order_ids if oid in set(exp_ids)])
        self.assertEqual(sum(r["chronological"] for r in rec["exposure"]), 7)
        self.assertEqual(sum(r["protected"] for r in rec["exposure"]), 7)
        self.assertEqual(sum(r["pinned"] for r in rec["exposure"]), 7)

        for row in rec["exposure"]:
            self.assertEqual(set(row.keys()), EXPECTED_EXPOSURE_ROW_KEYS)
            self.assertGreater(row["chronological"] + row["protected"] + row["pinned"], 0)
            self.assertEqual(row["chronological"], chron_arr[row["id"]])
            self.assertEqual(row["protected"], prot_arr[row["id"]])
            self.assertEqual(row["pinned"], pin_arr[row["id"]])
            self.assertEqual(row["pinned"], row["chronological"])
            self.assertEqual(row["days_left"], (date(2027, 1, 5) - date.fromisoformat(row["ship"])).days)

        # Confirm the exact f0e7e27c divergence: 0 in chronological/pinned vs 4 in protected, 22 days left.
        f0_rows = [r for r in rec["exposure"] if r["id"].startswith("f0e7e27c")]
        self.assertEqual(len(f0_rows), 1, f"expected unique f0e7e27c exposure row, got {f0_rows!r}")
        self.assertEqual(f0_rows[0]["chronological"], 0)
        self.assertEqual(f0_rows[0]["protected"], 4)
        self.assertEqual(f0_rows[0]["pinned"], 0)
        self.assertEqual(f0_rows[0]["days_left"], 22)


if __name__ == "__main__":
    unittest.main()
