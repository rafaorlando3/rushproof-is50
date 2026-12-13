"""Portable unittest suite for rushproof.dispatch_balance.partition (IS50-FRACIONADA-1714).

Designed to be installed in tests/test_dispatch_balance.py. Standard library only.
Covers:
  - Split partial delivery + multiple open legs (trace & watch) + residual unassigned
  - Exact output schema, sorting (by line and open_legs by leg), accounting identity,
    non-mutation of inputs, and invariance under reversed input order
  - Multi-leg same shipment, complete lines retained, boundary dates (as_of)
  - All contract ValueError guards (duplicates, over-quantity, empty IDs, orphan leg,
    conflicting po/sku/supplier/warehouse, invalid quantities including bool, invalid dates,
    Delivered missing/future date, Shipped with delivery or missing ETA, unknown status,
    contradictory shipment header metadata)
  - Optional official CSV check when IS50_DATASET is set (via scripts.dispatch_reference.build_reference_rows).
"""
from __future__ import annotations

import copy
import os
import unittest

from rushproof.dispatch_balance import partition

WAREHOUSE = "LOC-WARE-001"
AS_OF = "2026-12-11"
EXPECTED_ROW_KEYS = frozenset(
    {"po", "line", "sku", "ordered", "received", "trace", "watch", "unassigned", "open_legs"}
)
EXPECTED_LEG_KEYS = frozenset({"leg", "shipment", "eta", "units", "action"})


def _order(
    line: str = "PO-1-10",
    po: str = "PO-1",
    supplier: str = "SUP-1",
    warehouse: str = WAREHOUSE,
    due: str = "2026-12-10 00:00:00",
    line_number: int = 10,
    sku: str = "PART004",
    units: int = 100,
) -> list:
    return [line, po, supplier, warehouse, due, line_number, sku, units]


def _leg(
    leg: str = "LEG-1",
    shipment: str = "SHP-1",
    po: str = "PO-1",
    line: str = "PO-1-10",
    sku: str = "PART004",
    units: int = 40,
    supplier: str = "SUP-1",
    status: str = "Delivered",
    warehouse: str = WAREHOUSE,
    eta: str | None = "2026-12-09 09:00:00",
    delivered_on: str | None = "2026-12-09 14:00:00",
) -> list:
    return [leg, shipment, po, line, sku, units, supplier, status, warehouse, eta, delivered_on]


class DispatchBalancePositiveTests(unittest.TestCase):
    """Positive contract tests for partition()."""

    def test_split_partial_delivery_two_open_shipments_and_unassigned(self) -> None:
        orders = [_order(line="PO-1-10", po="PO-1", sku="PART004", units=100)]
        legs = [
            _leg(leg="LEG-C", shipment="SHP-W", units=20, status="Shipped", eta="2026-12-11 09:00:00", delivered_on=None),
            _leg(leg="LEG-B", shipment="SHP-T", units=25, status="Shipped", eta="2026-12-10 09:00:00", delivered_on=None),
            _leg(leg="LEG-A", shipment="SHP-D", units=40, status="Delivered", eta="2026-12-09 09:00:00", delivered_on="2026-12-09 12:00:00"),
        ]
        orders_snap = copy.deepcopy(orders)
        legs_snap = copy.deepcopy(legs)

        result = partition(orders, legs, warehouse=WAREHOUSE, as_of=AS_OF)

        self.assertEqual(orders, orders_snap, "partition() must not mutate orders")
        self.assertEqual(legs, legs_snap, "partition() must not mutate legs")
        self.assertEqual(len(result), 1)
        row = result[0]
        self.assertEqual(set(row.keys()), EXPECTED_ROW_KEYS)
        self.assertEqual(row["po"], "PO-1")
        self.assertEqual(row["line"], "PO-1-10")
        self.assertEqual(row["sku"], "PART004")
        self.assertEqual(row["ordered"], 100)
        self.assertEqual(row["received"], 40)
        self.assertEqual(row["trace"], 25)
        self.assertEqual(row["watch"], 20)
        self.assertEqual(row["unassigned"], 15)
        self.assertEqual(
            row["ordered"],
            row["received"] + row["trace"] + row["watch"] + row["unassigned"],
        )
        self.assertEqual(
            row["open_legs"],
            [
                {"leg": "LEG-B", "shipment": "SHP-T", "eta": "2026-12-10", "units": 25, "action": "trace"},
                {"leg": "LEG-C", "shipment": "SHP-W", "eta": "2026-12-11", "units": 20, "action": "watch"},
            ],
        )
        for open_leg in row["open_legs"]:
            self.assertEqual(set(open_leg.keys()), EXPECTED_LEG_KEYS)

    def test_complete_lines_multi_leg_same_shipment_and_reverse_invariance(self) -> None:
        orders = [
            _order(line="PO-2-20", po="PO-2", sku="PART016", units=50, due="2026-12-11 00:00:00", line_number=20),
            _order(line="PO-2-10", po="PO-2", sku="PART003", units=60, due="2026-12-11 00:00:00", line_number=10),
            _order(line="PO-1-10", po="PO-1", sku="PART004", units=30, due="2026-12-08 00:00:00", line_number=10),
        ]
        # Same shipment SHP-SHARED carries two distinct valid legs for PO-2-10 and PO-2-20
        legs = [
            _leg(leg="LEG-1", shipment="SHP-DONE", po="PO-1", line="PO-1-10", sku="PART004", units=30,
                 status="Delivered", eta="2026-12-11 08:00:00", delivered_on="2026-12-11 17:00:00"),
            _leg(leg="LEG-3", shipment="SHP-SHARED", po="PO-2", line="PO-2-20", sku="PART016", units=50,
                 status="Shipped", eta="2026-12-12 09:00:00", delivered_on=None),
            _leg(leg="LEG-2", shipment="SHP-SHARED", po="PO-2", line="PO-2-10", sku="PART003", units=40,
                 status="Shipped", eta="2026-12-12 09:00:00", delivered_on=None),
        ]

        forward = partition(orders, legs, warehouse=WAREHOUSE, as_of=AS_OF)
        reversed_out = partition(list(reversed(orders)), list(reversed(legs)), warehouse=WAREHOUSE, as_of=AS_OF)

        self.assertEqual(forward, reversed_out)
        self.assertEqual([r["line"] for r in forward], ["PO-1-10", "PO-2-10", "PO-2-20"])
        # Complete line is preserved with zero pending and empty open_legs
        self.assertEqual(forward[0]["received"], 30)
        self.assertEqual(forward[0]["unassigned"], 0)
        self.assertEqual(forward[0]["open_legs"], [])
        # PO-2-10 has 40 watch + 20 unassigned; PO-2-20 has 50 watch + 0 unassigned
        self.assertEqual((forward[1]["watch"], forward[1]["unassigned"]), (40, 20))
        self.assertEqual((forward[2]["watch"], forward[2]["unassigned"]), (50, 0))

    def test_empty_inputs(self) -> None:
        self.assertEqual(partition([], [], warehouse=WAREHOUSE, as_of=AS_OF), [])


class DispatchBalanceNegativeTests(unittest.TestCase):
    """Negative contract tests: all malformed or contradictory inputs must raise ValueError."""

    def test_duplicate_order_line_or_leg_raises(self) -> None:
        with self.assertRaises(ValueError):
            partition([_order(), _order()], [], warehouse=WAREHOUSE, as_of=AS_OF)
        with self.assertRaises(ValueError):
            partition([_order()], [_leg(leg="L1", units=10), _leg(leg="L1", units=10)], warehouse=WAREHOUSE, as_of=AS_OF)

    def test_over_quantity_raises(self) -> None:
        legs = [
            _leg(leg="L1", shipment="S1", units=60, status="Delivered"),
            _leg(leg="L2", shipment="S2", units=41, status="Shipped", eta="2026-12-10 09:00:00", delivered_on=None),
        ]
        with self.assertRaises(ValueError):
            partition([_order(units=100)], legs, warehouse=WAREHOUSE, as_of=AS_OF)

    def test_missing_identities_and_orphan_leg_raise(self) -> None:
        for bad_order in (
            _order(line=""),
            _order(po=""),
            _order(sku=""),
            _order(supplier=""),
            _order(warehouse=""),
        ):
            with self.subTest(bad_order=bad_order):
                with self.assertRaises(ValueError):
                    partition([bad_order], [], warehouse=WAREHOUSE, as_of=AS_OF)

        for bad_leg in (
            _leg(leg=""),
            _leg(shipment=""),
            _leg(line="UNKNOWN-LINE"),
            _leg(sku=""),
        ):
            with self.subTest(bad_leg=bad_leg):
                with self.assertRaises(ValueError):
                    partition([_order()], [bad_leg], warehouse=WAREHOUSE, as_of=AS_OF)

    def test_conflicting_po_sku_supplier_warehouse_and_out_of_scope_due_raise(self) -> None:
        for bad_leg in (
            _leg(po="PO-OTHER"),
            _leg(sku="PART999"),
            _leg(supplier="SUP-OTHER"),
            _leg(warehouse="LOC-WARE-999"),
        ):
            with self.subTest(bad_leg=bad_leg):
                with self.assertRaises(ValueError):
                    partition([_order()], [bad_leg], warehouse=WAREHOUSE, as_of=AS_OF)

        # Order outside warehouse or due after as_of
        with self.assertRaises(ValueError):
            partition([_order(warehouse="LOC-WARE-999")], [], warehouse=WAREHOUSE, as_of=AS_OF)
        with self.assertRaises(ValueError):
            partition([_order(due="2026-12-12 00:00:00")], [], warehouse=WAREHOUSE, as_of=AS_OF)

    def test_invalid_quantities_including_bool_raise(self) -> None:
        for bad_qty in (0, -1, True, False, 1.5, "10", None):
            with self.subTest(order_qty=bad_qty):
                with self.assertRaises(ValueError):
                    partition([_order(units=bad_qty)], [], warehouse=WAREHOUSE, as_of=AS_OF)
            with self.subTest(leg_qty=bad_qty):
                with self.assertRaises(ValueError):
                    partition([_order()], [_leg(units=bad_qty)], warehouse=WAREHOUSE, as_of=AS_OF)

    def test_invalid_dates_and_status_combinations_raise(self) -> None:
        # Invalid as_of
        with self.assertRaises(ValueError):
            partition([_order()], [], warehouse=WAREHOUSE, as_of="2026-13-40")
        # Non-canonical order due
        with self.assertRaises(ValueError):
            partition([_order(due="2026-12-10")], [], warehouse=WAREHOUSE, as_of=AS_OF)
        # Delivered without delivered_on
        with self.assertRaises(ValueError):
            partition([_order()], [_leg(status="Delivered", delivered_on=None)], warehouse=WAREHOUSE, as_of=AS_OF)
        # Delivered after as_of (future delivery)
        with self.assertRaises(ValueError):
            partition([_order()], [_leg(status="Delivered", delivered_on="2026-12-12 09:00:00")], warehouse=WAREHOUSE, as_of=AS_OF)
        # Shipped with delivered_on present
        with self.assertRaises(ValueError):
            partition([_order()], [_leg(status="Shipped", eta="2026-12-10 09:00:00", delivered_on="2026-12-10 10:00:00")], warehouse=WAREHOUSE, as_of=AS_OF)
        # Shipped without ETA
        with self.assertRaises(ValueError):
            partition([_order()], [_leg(status="Shipped", eta=None, delivered_on=None)], warehouse=WAREHOUSE, as_of=AS_OF)
        # Unknown status
        with self.assertRaises(ValueError):
            partition([_order()], [_leg(status="Cancelled")], warehouse=WAREHOUSE, as_of=AS_OF)

    def test_contradictory_metadata_within_same_shipment_raises(self) -> None:
        orders = [
            _order(line="PO-1-10", po="PO-1", sku="PART004", units=50, line_number=10),
            _order(line="PO-1-20", po="PO-1", sku="PART003", units=50, line_number=20),
        ]
        # Same shipment SHP-X with conflicting ETA
        legs_bad_eta = [
            _leg(leg="L1", shipment="SHP-X", po="PO-1", line="PO-1-10", sku="PART004", units=20,
                 status="Shipped", eta="2026-12-10 09:00:00", delivered_on=None),
            _leg(leg="L2", shipment="SHP-X", po="PO-1", line="PO-1-20", sku="PART003", units=20,
                 status="Shipped", eta="2026-12-12 09:00:00", delivered_on=None),
        ]
        with self.assertRaises(ValueError):
            partition(orders, legs_bad_eta, warehouse=WAREHOUSE, as_of=AS_OF)

        # Same shipment SHP-Y with conflicting status
        legs_bad_status = [
            _leg(leg="L1", shipment="SHP-Y", po="PO-1", line="PO-1-10", sku="PART004", units=20,
                 status="Delivered", eta="2026-12-10 09:00:00", delivered_on="2026-12-10 10:00:00"),
            _leg(leg="L2", shipment="SHP-Y", po="PO-1", line="PO-1-20", sku="PART003", units=20,
                 status="Shipped", eta="2026-12-10 09:00:00", delivered_on=None),
        ]
        with self.assertRaises(ValueError):
            partition(orders, legs_bad_status, warehouse=WAREHOUSE, as_of=AS_OF)


class DispatchBalanceHeaderTests(unittest.TestCase):
    def test_same_day_conflicting_instants(self):
        other = _order(line="PO-1-20", line_number=20, due="2026-12-10 02:00:00")
        with self.assertRaisesRegex(ValueError, "contradictory"):
            partition([_order(), other], [], warehouse=WAREHOUSE, as_of=AS_OF)
        for change in ({"eta": "2026-12-09 08:00:00"}, {"delivered_on": "2026-12-09 14:01:00"}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "contradictory"):
                partition([_order()], [_leg(), _leg(leg="LEG-2", **change)], warehouse=WAREHOUSE, as_of=AS_OF)

    def test_malformed_inputs(self):
        for orders, legs in (({}, []), ([], None), ([_order()], [_leg(status=[])])):
            with self.subTest(orders=orders, legs=legs), self.assertRaises(ValueError):
                partition(orders, legs, warehouse=WAREHOUSE, as_of=AS_OF)


class DispatchBalanceOfficialDatasetTest(unittest.TestCase):
    """Optional verification against the pinned official CSVs when IS50_DATASET is set."""

    @unittest.skipUnless(os.environ.get("IS50_DATASET"), "set IS50_DATASET to official CSV directory")
    def test_official_dataset_reconciles_totals_and_invariants(self) -> None:
        from scripts.dispatch_reference import build_reference_rows

        ref = build_reference_rows(os.environ["IS50_DATASET"], warehouse=WAREHOUSE)
        orders = ref["orders"]
        legs = ref["legs"]
        self.assertEqual(len(orders), 2498)
        self.assertEqual(len(legs), 2629)

        rows = partition(orders, legs, warehouse=WAREHOUSE, as_of=AS_OF)
        self.assertEqual(len(rows), 2498)
        self.assertEqual(rows, partition(list(reversed(orders)), list(reversed(legs)), warehouse=WAREHOUSE, as_of=AS_OF))

        pending = [r for r in rows if r["received"] < r["ordered"]]
        for r in rows:
            self.assertEqual(set(r.keys()), EXPECTED_ROW_KEYS)
            self.assertEqual(r["ordered"], r["received"] + r["trace"] + r["watch"] + r["unassigned"])

        self.assertEqual(len(pending), 63)
        self.assertEqual(len({r["po"] for r in pending}), 32)
        self.assertEqual(sum(r["ordered"] - r["received"] for r in pending), 17220)
        self.assertEqual(sum(r["trace"] for r in pending), 14970)
        self.assertEqual(sum(r["watch"] for r in pending), 1570)
        self.assertEqual(sum(r["unassigned"] for r in pending), 680)


if __name__ == "__main__":
    unittest.main(verbosity=2)
