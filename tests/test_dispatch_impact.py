#!/usr/bin/env python3
"""IS50-DISPATCH-IMPACT-A · tests for build_dispatch_impact.

Imports the pure function. Does not implement a fake.
"""
from __future__ import annotations

import unittest

from rushproof.dispatch_impact import build_dispatch_impact, valid_dispatch_impact


def _snap(orders: list[dict] | None = None) -> dict:
    if orders is None:
        orders = [
            {"id": "ORD-ALT-1", "ship_by": "2026-12-22", "demand": {"PART001": 1}},
            {"id": "ORD-ALT-2", "ship_by": "2026-12-20", "demand": {"PART001": 1}},
            {"id": "ORD-FEFO-1", "ship_by": "2026-12-17", "demand": {"PART001": 1}},
            {"id": "ORD-FEFO-2", "ship_by": "2026-12-19", "demand": {"PART001": 1}},
            {"id": "ORD-TARGET", "ship_by": "2026-12-27", "demand": {"PART001": 1}},
            {"id": "PROT-1", "ship_by": "2026-12-15", "demand": {"PART001": 1}},
        ]
    return {"as_of": "2026-12-11", "orders": orders}


def _sim(
    *,
    status: str = "recoverable",
    alt: list[str] | None = None,
    fefo: list[str] | None = None,
    protected: list[str] | None = None,
    displaced: list[str] | None = None,
    violations: list[str] | None = None,
    complete: int = 4,
    fefo_complete: int = 3,
    target: bool = True,
    fefo_target: bool = False,
) -> dict:
    return {
        "mode": "simulation",
        "status": status,
        "order_id": "ORD-TARGET",
        "after": {"complete_orders": complete, "target_complete": target},
        "same_input_fefo": {"complete_orders": fefo_complete, "target_complete": fefo_target},
        "covered_by_candidate_only": alt if alt is not None else ["ORD-ALT-1", "ORD-TARGET", "ORD-ALT-2"],
        "covered_by_same_input_fefo_only": fefo if fefo is not None else ["ORD-FEFO-1", "ORD-FEFO-2"],
        "protected_order_ids": protected if protected is not None else ["PROT-1"],
        "displaced_order_ids": displaced if displaced is not None else [],
        "violations": violations if violations is not None else [],
    }


class TestBuildDispatchImpact(unittest.TestCase):
    def test_ordering_by_date_then_id(self) -> None:
        result = build_dispatch_impact(_snap(), _sim())
        self.assertIsNotNone(result)
        self.assertEqual(result["scenario_id"], "coverage_repair")
        alt_ids = [x["order_id"] for x in result["alternative_only"]]
        self.assertEqual(alt_ids, ["ORD-ALT-2", "ORD-ALT-1", "ORD-TARGET"])
        fefo_ids = [x["order_id"] for x in result["fefo_only"]]
        self.assertEqual(fefo_ids, ["ORD-FEFO-1", "ORD-FEFO-2"])
        self.assertEqual(result["protected_count"], 1)
        for row in result["alternative_only"] + result["fefo_only"]:
            self.assertIn("ship_by", row)

    def test_empty_group_explicit(self) -> None:
        result = build_dispatch_impact(_snap(), _sim(fefo=[], fefo_complete=1))
        self.assertIsNotNone(result)
        self.assertEqual(result["fefo_only"], [])
        self.assertEqual(len(result["alternative_only"]), 3)

    def test_delta_divergence_rejected(self) -> None:
        # after complete does not reflect the exclusive sets
        result = build_dispatch_impact(_snap(), _sim(complete=99))
        self.assertIsNone(result)

    def test_invalid_date_rejected(self) -> None:
        snap = _snap()
        snap["orders"][0]["ship_by"] = "2026-02-31"
        self.assertIsNone(build_dispatch_impact(snap, _sim()))

    def test_reserved_ids_outside_groups(self) -> None:
        result = build_dispatch_impact(_snap(), _sim(
            alt=["ORD-TARGET", "ORD-ALT-2", "PROT-1"],
        ))
        self.assertIsNone(result)

    def test_duplicates_or_overlap_rejected(self) -> None:
        for affected in (
            ["ORD-TARGET", "ORD-ALT-2", "ORD-ALT-2"],
            ["ORD-TARGET", "ORD-ALT-2", "ORD-FEFO-1"],
        ):
            with self.subTest(affected=affected):
                self.assertIsNone(build_dispatch_impact(_snap(), _sim(alt=affected)))

    def test_unknown_order_rejected(self) -> None:
        result = build_dispatch_impact(_snap(), _sim(alt=["ORD-TARGET", "ORD-ALT-2", "ORD-UNKNOWN"]))
        self.assertIsNone(result)

    def test_non_recoverable_rejected(self) -> None:
        result = build_dispatch_impact(_snap(), _sim(status="blocked"))
        self.assertIsNone(result)

    def test_target_membership_matches_both_plans(self) -> None:
        shared_basket = _sim(alt=["ORD-ALT-1", "ORD-ALT-2"], complete=4,
                             fefo_complete=4, fefo_target=True)
        self.assertIsNotNone(build_dispatch_impact(_snap(), shared_basket))
        shared_basket["same_input_fefo"]["target_complete"] = False
        self.assertIsNone(build_dispatch_impact(_snap(), shared_basket))
        self.assertIsNone(build_dispatch_impact(_snap(), _sim(fefo_target=True)))

    def test_editable_projection_rejects_duplicate_or_unordered_rows(self) -> None:
        simulation = _sim()
        impact = build_dispatch_impact(_snap(), simulation, scenario_id="operator_receipt")
        self.assertTrue(valid_dispatch_impact(impact, simulation, scenario_id="operator_receipt"))
        first, last = impact["fefo_only"]
        for bad in ([last, first], [first, first], [{**first, "ship_by": "2026-02-29"}, last]):
            with self.subTest(rows=bad):
                self.assertFalse(valid_dispatch_impact(
                    {**impact, "fefo_only": bad}, simulation, scenario_id="operator_receipt",
                ))
        self.assertFalse(valid_dispatch_impact(
            {**impact, "protected_count": True}, simulation, scenario_id="operator_receipt",
        ))

    def test_violation_or_displacement_rejected(self) -> None:
        self.assertIsNone(build_dispatch_impact(_snap(), _sim(violations=["partial"])))
        self.assertIsNone(build_dispatch_impact(_snap(), _sim(displaced=["PROT-1"])))


if __name__ == "__main__":
    unittest.main()
