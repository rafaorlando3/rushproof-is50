#!/usr/bin/env python3
"""IS50-DISPATCH-CONSTRAINT-A · tests for find_dispatch_constraint.

Imports the pure function. Does not implement a fake.
"""
from __future__ import annotations

from datetime import date, timedelta
from random import Random
import unittest

from rushproof.dispatch_constraint import find_dispatch_constraint, valid_dispatch_constraint
from rushproof.oracle import optimal_score


AS_OF = "2026-12-11"
MIN_SHELF = 21


def _residual(
    orders: list[dict] | None = None,
    lots: list[dict] | None = None,
) -> dict:
    if orders is None:
        orders = [
            {"id": "ORD-TARGET", "ship_by": "2026-12-22", "demand": {"PART004": 10}},
            {"id": "ORD-FEFO-A", "ship_by": "2026-12-18", "demand": {"PART004": 10}},
            {"id": "ORD-FEFO-B", "ship_by": "2026-12-20", "demand": {"PART004": 8}},
        ]
    if lots is None:
        lots = [
            {
                "id": "LOT-1",
                "sku": "PART004",
                "quantity": 16,
                "available_on": "2026-12-01",
                "expires_on": "2027-02-01",
            },
            {
                "id": "LOT-2",
                "sku": "PART004",
                "quantity": 10,
                "available_on": "2026-12-01",
                "expires_on": "2027-02-01",
            },
        ]
    return {
        "as_of": AS_OF,
        "risk_through": "2027-02-15",
        "orders": orders,
        "lots": lots,
        "min_shelf_life_days": MIN_SHELF,
    }


class TestFindDispatchConstraint(unittest.TestCase):
    def test_28_vs_26(self) -> None:
        # demand 10+10+8 = 28, capacity 16+10 = 26
        result = find_dispatch_constraint(
            _residual(),
            ["ORD-TARGET", "ORD-FEFO-A", "ORD-FEFO-B"],
        )
        self.assertIsNotNone(result)
        self.assertEqual(result["scenario_id"], "coverage_repair")
        self.assertEqual(result["sku"], "PART004")
        self.assertEqual(result["demand_units"], 28)
        self.assertEqual(result["capacity_upper_bound"], 26)
        self.assertEqual(result["cohort_order_count"], 3)
        self.assertEqual(result["ship_by_through"], "2026-12-22")

    def test_editable_capacity_proof_requires_integer_counts_and_a_canonical_cutoff(self):
        proof = {
            **find_dispatch_constraint(_residual(), ["ORD-TARGET", "ORD-FEFO-A", "ORD-FEFO-B"]),
            "scenario_id": "operator_receipt",
        }
        scope = {"scenario_id": "operator_receipt", "as_of": AS_OF, "ship_by": "2026-12-22"}
        self.assertTrue(valid_dispatch_constraint(proof, **scope))
        for invalid in (
            {"capacity_upper_bound": True}, {"demand_units": 26}, {"cohort_order_count": 0},
            {"sku": " PART004"}, {"ship_by_through": "20261222"}, {"ship_by_through": "2026-12-23"},
        ):
            with self.subTest(invalid=invalid):
                self.assertFalse(valid_dispatch_constraint({**proof, **invalid}, **scope))

    def test_shared_lot_counted_once(self) -> None:
        # single lot of 26 serving multiple dates; must not be double-counted
        residual = _residual(
            lots=[
                {
                    "id": "LOT-SHARED",
                    "sku": "PART004",
                    "quantity": 26,
                    "available_on": "2026-12-01",
                    "expires_on": "2027-02-01",
                }
            ]
        )
        result = find_dispatch_constraint(
            residual, ["ORD-TARGET", "ORD-FEFO-A", "ORD-FEFO-B"]
        )
        self.assertIsNotNone(result)
        self.assertEqual(result["capacity_upper_bound"], 26)
        self.assertEqual(result["demand_units"], 28)

    def test_later_lot_excluded(self) -> None:
        residual = _residual(
            lots=[
                {
                    "id": "LOT-LATE",
                    "sku": "PART004",
                    "quantity": 100,
                    "available_on": "2026-12-25",  # after all ship_by
                    "expires_on": "2027-03-01",
                }
            ]
        )
        result = find_dispatch_constraint(
            residual, ["ORD-TARGET", "ORD-FEFO-A", "ORD-FEFO-B"]
        )
        self.assertIsNotNone(result)
        self.assertEqual(result["capacity_upper_bound"], 0)
        self.assertEqual(result["demand_units"], 28)

    def test_expiry_exactly_on_cut(self) -> None:
        # expires_on == ship_by + min_shelf_life_days → not eligible (strict >)
        ship = "2026-12-18"
        cut = "2027-01-08"  # 18 Dec + 21 days
        residual = _residual(
            orders=[{"id": "ORD-T", "ship_by": ship, "demand": {"PART004": 5}}],
            lots=[
                {
                    "id": "LOT-CUT",
                    "sku": "PART004",
                    "quantity": 10,
                    "available_on": "2026-12-01",
                    "expires_on": cut,
                }
            ],
        )
        result = find_dispatch_constraint(residual, ["ORD-T"])
        self.assertIsNotNone(result)
        self.assertEqual(result["capacity_upper_bound"], 0)

    def test_no_witness_returns_none(self) -> None:
        # capacity >= demand → no deficit → None
        residual = _residual(
            lots=[
                {
                    "id": "LOT-BIG",
                    "sku": "PART004",
                    "quantity": 100,
                    "available_on": "2026-12-01",
                    "expires_on": "2027-02-01",
                }
            ]
        )
        result = find_dispatch_constraint(
            residual, ["ORD-TARGET", "ORD-FEFO-A", "ORD-FEFO-B"]
        )
        self.assertIsNone(result)

    def test_invalid_input_returns_none(self) -> None:
        self.assertIsNone(find_dispatch_constraint({}, []))
        self.assertIsNone(find_dispatch_constraint(None, ["ORD-T"]))
        self.assertIsNone(
            find_dispatch_constraint(_residual(), ["ORD-UNKNOWN"])
        )

    def test_adjacent_deadlines_allow_different_lots(self) -> None:
        residual = _residual(
            orders=[
                {"id": "EARLY", "ship_by": "2026-12-18", "demand": {"A": 1}},
                {"id": "LATE", "ship_by": "2026-12-20", "demand": {"A": 1}},
            ],
            lots=[
                {"id": "FIRST", "sku": "A", "quantity": 1,
                 "available_on": "2026-12-18", "expires_on": "2027-01-09"},
                {"id": "SECOND", "sku": "A", "quantity": 1,
                 "available_on": "2026-12-20", "expires_on": "2027-01-11"},
            ],
        )
        self.assertIsNone(find_dispatch_constraint(residual, ["EARLY", "LATE"]))
        residual["orders"][0]["demand"]["A"] = 2
        proof = find_dispatch_constraint(residual, ["EARLY", "LATE"])
        self.assertEqual((proof["ship_by_through"], proof["capacity_upper_bound"]), ("2026-12-18", 1))

    def test_shortage_certificate_never_rejects_a_feasible_small_cohort(self) -> None:
        rng = Random(7794)
        start = date.fromisoformat(AS_OF)
        ingredients = ("A", "B")

        def day(offset):
            return (start + timedelta(days=offset)).isoformat()

        feasible = certified = 0
        for case in range(1000):
            orders = [
                {"id": f"O{index}", "ship_by": day(rng.randrange(6)),
                 "demand": {sku: rng.randint(1, 3) for sku in rng.sample(ingredients, rng.randint(1, 2))}}
                for index in range(rng.randint(1, 4))
            ]
            lots = [
                {"id": f"L{index}", "sku": rng.choice(ingredients), "quantity": rng.randint(1, 5),
                 "available_on": day(rng.randrange(6)), "expires_on": day(rng.randrange(10))}
                for index in range(rng.randrange(7))
            ]
            residual = _residual(orders, lots)
            residual["min_shelf_life_days"] = rng.randrange(4)
            selected = rng.sample(orders, rng.randint(1, len(orders)))
            proof = find_dispatch_constraint(residual, [order["id"] for order in selected])
            exact, _ = optimal_score({**residual, "orders": selected}, max_orders=4)
            feasible += exact == len(selected)
            certified += proof is not None
            if proof is not None:
                self.assertLess(exact, len(selected), (case, proof))
        self.assertGreater(feasible, 0)
        self.assertGreater(certified, 0)

    def test_invalid_lots_are_not_treated_as_absent_inventory(self) -> None:
        for field, invalid in (("quantity", True), ("expires_on", "2027-W04-1"), ("id", "LOT-2")):
            with self.subTest(field=field):
                residual = _residual()
                residual["lots"][0][field] = invalid
                self.assertIsNone(find_dispatch_constraint(
                    residual, ["ORD-TARGET", "ORD-FEFO-A", "ORD-FEFO-B"]
                ))

    def test_nonrequired_orders_do_not_add_demand(self) -> None:
        residual = _residual()
        residual["orders"].append(
            {"id": "UNRELATED", "ship_by": "2027-01-22", "demand": {"PART004": 50}}
        )
        self.assertIsNone(find_dispatch_constraint(residual, ["ORD-TARGET", "ORD-FEFO-A"]))

    def test_deterministic_deficit_then_date_then_sku(self) -> None:
        residual = _residual(
            orders=[
                {"id": "EARLY", "ship_by": "2026-12-18", "demand": {"B": 3, "A": 3}},
                {"id": "LATE", "ship_by": "2026-12-20", "demand": {"C": 3}},
            ],
            lots=[],
        )
        self.assertEqual(find_dispatch_constraint(residual, ["EARLY", "LATE"])["sku"], "A")
        residual["orders"][1]["demand"]["C"] = 4
        self.assertEqual(find_dispatch_constraint(residual, ["EARLY", "LATE"])["sku"], "C")


if __name__ == "__main__":
    unittest.main()
