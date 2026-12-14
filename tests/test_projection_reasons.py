"""Black-box contract tests for rushproof.projection_reasons.explain (IS50-DISPUTA-0749).

Pure Python stdlib unittest. Validates simulation envelope, three-balance attribution
(A=eligible, B=after_protection, C=after_joint), precedence rules, mixed baskets,
available stage, ordering, strict/inclusive shelf-life boundary, invalid-allocation
rejection, and non-mutation of inputs.
"""

from __future__ import annotations

import copy
import unittest


def _snapshot(orders, lots, *, as_of="2026-12-11", risk_through="2027-01-31", min_shelf_life_days=21):
    return {
        "as_of": as_of,
        "risk_through": risk_through,
        "min_shelf_life_days": min_shelf_life_days,
        "orders": orders,
        "lots": lots,
    }


def _lot(lot_id, sku, quantity, available_on, expires_on):
    return {
        "id": lot_id,
        "sku": sku,
        "quantity": quantity,
        "available_on": available_on,
        "expires_on": expires_on,
    }


def _order(order_id, ship_by, demand):
    return {
        "id": order_id,
        "ship_by": ship_by,
        "demand": demand,
    }


def _line(order_id, lot_id, quantity):
    return {
        "order_id": order_id,
        "lot_id": lot_id,
        "quantity": quantity,
    }


class ProjectionReasonsContractTests(unittest.TestCase):
    def _explain(self, snapshot, extra, protected, additional):
        from rushproof import projection_reasons

        return projection_reasons.explain(snapshot, extra, protected, additional)

    def test_envelope_and_empty_rows_when_all_orders_filled(self):
        snap = _snapshot(
            orders=[
                _order("ORD-1", "2026-12-15", {"SKU-A": 2}),
                _order("ORD-2", "2026-12-16", {"SKU-A": 3}),
            ],
            lots=[_lot("LOT-S1", "SKU-A", 2, "2026-12-11", "2027-02-01")],
        )
        extra = [_lot("LOT-E1", "SKU-A", 3, "2026-12-14", "2027-02-12")]
        protected = [_line("ORD-1", "LOT-S1", 2)]
        additional = [_line("ORD-2", "LOT-E1", 3)]

        out = self._explain(snap, extra, protected, additional)
        self.assertEqual(out["mode"], "simulation")
        self.assertIs(out["release_allowed"], False)
        self.assertEqual(out["rows"], [])

    def test_single_piece_competition_between_two_initially_feasible_orders(self):
        """Two orders both feasible alone on 1 unit; joint allocation fills the first and blocks the second."""
        snap = _snapshot(
            orders=[
                _order("ORD-WIN", "2026-12-20", {"SKU-X": 1}),
                _order("ORD-LOSE", "2026-12-20", {"SKU-X": 1}),
            ],
            lots=[],
        )
        extra = [_lot("LOT-E1", "SKU-X", 1, "2026-12-15", "2027-02-13")]
        protected = []
        additional = [_line("ORD-WIN", "LOT-E1", 1)]

        out = self._explain(snap, extra, protected, additional)
        self.assertEqual(out["mode"], "simulation")
        self.assertIs(out["release_allowed"], False)
        self.assertEqual(len(out["rows"]), 1)

        row = out["rows"][0]
        self.assertEqual(row["order_id"], "ORD-LOSE")
        self.assertEqual(row["ship_by"], "2026-12-20")
        self.assertEqual(row["stage"], "competition")
        self.assertEqual(
            row["parts"],
            [
                {
                    "sku": "SKU-X",
                    "required": 1,
                    "eligible": 1,
                    "after_protection": 1,
                    "after_joint": 0,
                    "late": 0,
                    "expired": 0,
                    "reason": "competition",
                }
            ],
        )

    def test_supply_shortage_separates_late_and_expired_with_late_precedence(self):
        """A lot that is both late and expired is counted under late, never double-counted under expired."""
        ship_by = "2026-12-20"
        snap = _snapshot(
            orders=[_order("ORD-SHORT", ship_by, {"SKU-L": 5})],
            lots=[
                _lot("LOT-ELIG", "SKU-L", 2, "2026-12-11", "2027-01-11"),  # 22d > 21 -> eligible
                _lot("LOT-EXP", "SKU-L", 7, "2026-12-11", "2027-01-10"),   # 21d <= 21 -> expired
            ],
            min_shelf_life_days=21,
        )
        extra = [
            _lot("LOT-LATE", "SKU-L", 5, "2026-12-21", "2027-02-19"),       # late only
            _lot("LOT-BOTH", "SKU-L", 11, "2026-12-21", "2026-12-25"),      # late AND expired -> late wins
        ]

        out = self._explain(snap, extra, [], [])
        self.assertEqual(len(out["rows"]), 1)
        row = out["rows"][0]
        self.assertEqual(row["order_id"], "ORD-SHORT")
        self.assertEqual(row["stage"], "supply")
        self.assertEqual(
            row["parts"],
            [
                {
                    "sku": "SKU-L",
                    "required": 5,
                    "eligible": 2,
                    "after_protection": 2,
                    "after_joint": 2,
                    "late": 16,
                    "expired": 7,
                    "reason": "supply",
                }
            ],
        )

    def test_shelf_life_boundary_strict_gt21_vs_inclusive_ge21(self):
        """Exact 21-day remaining shelf life is expired under min_shelf_life_days=21 and eligible under 20."""
        # 2027-01-25 + 21 days = 2027-02-15
        orders = [_order("ORD-BOUND", "2027-01-25", {"SKU-B": 1})]
        extra = [_lot("LOT-E21", "SKU-B", 1, "2026-12-17", "2027-02-15")]

        strict_snap = _snapshot(orders=orders, lots=[], min_shelf_life_days=21)
        strict_out = self._explain(strict_snap, extra, [], [])
        self.assertEqual(strict_out["rows"][0]["stage"], "supply")
        self.assertEqual(strict_out["rows"][0]["parts"][0]["eligible"], 0)
        self.assertEqual(strict_out["rows"][0]["parts"][0]["expired"], 1)
        self.assertEqual(strict_out["rows"][0]["parts"][0]["late"], 0)

        inclusive_snap = _snapshot(orders=orders, lots=[], min_shelf_life_days=20)
        inclusive_out = self._explain(inclusive_snap, extra, [], [])
        self.assertEqual(inclusive_out["rows"][0]["stage"], "available")
        self.assertEqual(inclusive_out["rows"][0]["parts"], [])

    def test_protected_stage_when_stock_reservation_depletes_supply(self):
        snap = _snapshot(
            orders=[
                _order("ORD-PROT", "2026-12-15", {"SKU-P": 3}),
                _order("ORD-AFTER", "2026-12-18", {"SKU-P": 2}),
            ],
            lots=[_lot("LOT-S1", "SKU-P", 3, "2026-12-11", "2027-02-01")],
        )
        protected = [_line("ORD-PROT", "LOT-S1", 3)]

        out = self._explain(snap, [], protected, [])
        self.assertEqual(len(out["rows"]), 1)
        row = out["rows"][0]
        self.assertEqual(row["order_id"], "ORD-AFTER")
        self.assertEqual(row["stage"], "protected")
        self.assertEqual(
            row["parts"],
            [
                {
                    "sku": "SKU-P",
                    "required": 2,
                    "eligible": 3,
                    "after_protection": 0,
                    "after_joint": 0,
                    "late": 0,
                    "expired": 0,
                    "reason": "protected",
                }
            ],
        )

    def test_mixed_basket_keeps_all_failing_parts_and_respects_stage_precedence(self):
        """A mixed basket retains every SKU where C < required (sorted by sku) and picks stage supply > protected > competition."""
        snap = _snapshot(
            orders=[
                _order("ORD-P", "2026-12-14", {"SKU-2-PROT": 2}),
                _order("ORD-J", "2026-12-15", {"SKU-3-COMP": 2}),
                _order(
                    "ORD-MIX-ALL",
                    "2026-12-20",
                    {
                        "SKU-4-SUP": 3,
                        "SKU-2-PROT": 1,
                        "SKU-3-COMP": 1,
                        "SKU-1-OK": 1,
                    },
                ),
                _order(
                    "ORD-MIX-PC",
                    "2026-12-21",
                    {
                        "SKU-2-PROT": 1,
                        "SKU-3-COMP": 1,
                    },
                ),
            ],
            lots=[
                _lot("LOT-S-OK", "SKU-1-OK", 5, "2026-12-11", "2027-02-10"),
                _lot("LOT-S-PROT", "SKU-2-PROT", 2, "2026-12-11", "2027-02-10"),
                _lot("LOT-S-SUP", "SKU-4-SUP", 1, "2026-12-11", "2027-02-10"),
            ],
        )
        extra = [_lot("LOT-E-COMP", "SKU-3-COMP", 2, "2026-12-12", "2027-02-10")]
        protected = [_line("ORD-P", "LOT-S-PROT", 2)]
        additional = [_line("ORD-J", "LOT-E-COMP", 2)]

        out = self._explain(snap, extra, protected, additional)
        self.assertEqual([r["order_id"] for r in out["rows"]], ["ORD-MIX-ALL", "ORD-MIX-PC"])

        mix_all = out["rows"][0]
        self.assertEqual(mix_all["stage"], "supply")
        self.assertEqual(
            [p["sku"] for p in mix_all["parts"]],
            ["SKU-2-PROT", "SKU-3-COMP", "SKU-4-SUP"],
        )
        self.assertEqual(
            {p["sku"]: p["reason"] for p in mix_all["parts"]},
            {
                "SKU-2-PROT": "protected",
                "SKU-3-COMP": "competition",
                "SKU-4-SUP": "supply",
            },
        )
        # Verify exact A, B, C balances for every failing part (SKU-1-OK omitted because C >= required).
        by_sku = {p["sku"]: p for p in mix_all["parts"]}
        self.assertEqual((by_sku["SKU-2-PROT"]["eligible"], by_sku["SKU-2-PROT"]["after_protection"], by_sku["SKU-2-PROT"]["after_joint"]), (2, 0, 0))
        self.assertEqual((by_sku["SKU-3-COMP"]["eligible"], by_sku["SKU-3-COMP"]["after_protection"], by_sku["SKU-3-COMP"]["after_joint"]), (2, 2, 0))
        self.assertEqual((by_sku["SKU-4-SUP"]["eligible"], by_sku["SKU-4-SUP"]["after_protection"], by_sku["SKU-4-SUP"]["after_joint"]), (1, 1, 1))

        mix_pc = out["rows"][1]
        self.assertEqual(mix_pc["stage"], "protected")
        self.assertEqual([p["sku"] for p in mix_pc["parts"]], ["SKU-2-PROT", "SKU-3-COMP"])
        self.assertEqual(
            {p["sku"]: p["reason"] for p in mix_pc["parts"]},
            {"SKU-2-PROT": "protected", "SKU-3-COMP": "competition"},
        )

    def test_available_stage_when_unfilled_order_has_sufficient_after_joint_supply(self):
        snap = _snapshot(
            orders=[_order("ORD-AVAIL", "2026-12-18", {"SKU-A": 2, "SKU-B": 1})],
            lots=[_lot("LOT-S1", "SKU-A", 2, "2026-12-11", "2027-02-01")],
        )
        extra = [_lot("LOT-E1", "SKU-B", 4, "2026-12-12", "2027-02-10")]

        out = self._explain(snap, extra, [], [])
        self.assertEqual(
            out["rows"],
            [
                {
                    "order_id": "ORD-AVAIL",
                    "ship_by": "2026-12-18",
                    "stage": "available",
                    "parts": [],
                }
            ],
        )

    def test_rows_sorted_by_ship_by_then_order_id(self):
        snap = _snapshot(
            orders=[
                _order("ORD-Z", "2026-12-20", {"SKU-A": 1}),
                _order("ORD-A", "2026-12-20", {"SKU-A": 1}),
                _order("ORD-EARLY", "2026-12-15", {"SKU-A": 1}),
            ],
            lots=[],
        )
        out = self._explain(snap, [], [], [])
        self.assertEqual(
            [(r["ship_by"], r["order_id"]) for r in out["rows"]],
            [
                ("2026-12-15", "ORD-EARLY"),
                ("2026-12-20", "ORD-A"),
                ("2026-12-20", "ORD-Z"),
            ],
        )

    def test_invalid_allocations_are_rejected(self):
        base_snap = _snapshot(
            orders=[
                _order("ORD-1", "2026-12-15", {"SKU-A": 2}),
                _order("ORD-2", "2026-12-16", {"SKU-A": 2}),
            ],
            lots=[
                _lot("LOT-S1", "SKU-A", 2, "2026-12-11", "2027-02-01"),
                _lot("LOT-LATE", "SKU-A", 2, "2026-12-20", "2027-02-20"),
                _lot("LOT-EXP", "SKU-A", 2, "2026-12-11", "2027-01-05"),  # 21d on 12-15 -> expired
                _lot("LOT-WRONG-SKU", "SKU-B", 2, "2026-12-11", "2027-02-01"),
            ],
        )
        extra = [_lot("LOT-E1", "SKU-A", 2, "2026-12-14", "2027-02-12")]

        cases = [
            ("protected_uses_extra_lot", base_snap, extra, [_line("ORD-1", "LOT-E1", 2)], []),
            (
                "additional_overlaps_protected_order",
                base_snap,
                extra,
                [_line("ORD-1", "LOT-S1", 2)],
                [_line("ORD-1", "LOT-E1", 2)],
            ),
            (
                "over_allocation_of_stock_lot",
                base_snap,
                extra,
                [_line("ORD-1", "LOT-S1", 2)],
                [_line("ORD-2", "LOT-S1", 2)],
            ),
            ("partial_incomplete_order_allocation", base_snap, extra, [_line("ORD-1", "LOT-S1", 1)], []),
            ("late_lot_allocated", base_snap, extra, [_line("ORD-1", "LOT-LATE", 2)], []),
            ("expired_lot_allocated", base_snap, extra, [_line("ORD-1", "LOT-EXP", 2)], []),
            ("wrong_sku_lot_allocated", base_snap, extra, [_line("ORD-1", "LOT-WRONG-SKU", 2)], []),
            ("unknown_order_id", base_snap, extra, [_line("ORD-MISSING", "LOT-S1", 2)], []),
            ("unknown_lot_id", base_snap, extra, [_line("ORD-1", "LOT-MISSING", 2)], []),
            (
                "duplicate_lot_id_between_stock_and_extra",
                base_snap,
                [_lot("LOT-S1", "SKU-A", 2, "2026-12-14", "2027-02-12")],
                [],
                [],
            ),
        ]

        for label, snap, ex, prot, add in cases:
            with self.subTest(case=label):
                with self.assertRaises(ValueError):
                    self._explain(snap, ex, prot, add)

    def test_malformed_input_is_rejected_consistently(self):
        for extra, lines in (([], [{}]), ([], [None]), ([{}], []), ([{"id": []}], [])):
            with self.subTest(extra=extra, lines=lines):
                with self.assertRaises(ValueError):
                    self._explain(_snapshot([], []), extra, [], lines)

    def test_inputs_are_not_mutated(self):
        snap = _snapshot(
            orders=[
                _order("ORD-1", "2026-12-15", {"SKU-A": 2}),
                _order("ORD-2", "2026-12-16", {"SKU-A": 2}),
                _order("ORD-3", "2026-12-17", {"SKU-A": 2}),
            ],
            lots=[_lot("LOT-S1", "SKU-A", 2, "2026-12-11", "2027-02-01")],
        )
        extra = [_lot("LOT-E1", "SKU-A", 2, "2026-12-14", "2027-02-12")]
        protected = [_line("ORD-1", "LOT-S1", 2)]
        additional = [_line("ORD-2", "LOT-E1", 2)]

        snap_before = copy.deepcopy(snap)
        extra_before = copy.deepcopy(extra)
        protected_before = copy.deepcopy(protected)
        additional_before = copy.deepcopy(additional)

        self._explain(snap, extra, protected, additional)

        self.assertEqual(snap, snap_before)
        self.assertEqual(extra, extra_before)
        self.assertEqual(protected, protected_before)
        self.assertEqual(additional, additional_before)


if __name__ == "__main__":
    unittest.main()
