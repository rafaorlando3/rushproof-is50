"""Portable unittest contract suite for rushproof.dispatch_tasks.checked_tasks (IS50-DESTINO-1729).

Designed to be installed in tests/test_dispatch_tasks.py. Standard library only.
Simulates SQL via tests.test_dispatch_source.Sql and patches rushproof.dispatch_source.PINS
ONLY inside synthetic tests via pins_for() on a clean control dataset and NAMES.

Covers:
  - Split purchase line (100 = 40 received + 25 trace + 20 watch + 15 reconcile) & complete lines omitted
  - Same PO and same SKU across distinct lines, multi-line/multi-PO grouping on one shipment
    (no double-charging the same shipment), and PO-level grouping for reconcile
  - Exact task schema, part schema, priority ordering (trace -> watch -> reconcile, eta, id),
    part ordering (po, line, leg), and exactly two SQL queries (including single-pass iterators)
  - Tampered source detection (orders, legs, names) and unpinned scope / missing-ETA rejection
  - No caller-supplied pins parameter in checked_tasks signature
  - Optional official CSV replay when IS50_DATASET is set (against real dispatch_source.PINS).
"""
from __future__ import annotations

import csv
import inspect
import os
import unittest
from pathlib import Path
from unittest import mock

from rushproof import dispatch_source as S
from rushproof.dispatch_tasks import checked_tasks
from tests.test_dispatch_source import AS_OF, COLUMNS, NAMES, WH, Sql, pins_for

EXPECTED_TASK_KEYS = frozenset({"kind", "shipment", "eta", "units", "parts"})
EXPECTED_PART_KEYS = frozenset({"po", "line", "sku", "leg", "units"})
KIND_ORDER = {"trace": 0, "watch": 1, "reconcile": 2}


def _split_and_complete_dataset():
    """100 ordered (40 received, 25 trace yesterday, 20 watch today, 15 unassigned) + 1 complete line."""
    t = "2026-12-01 00:00:00"
    return [
        ("PurchaseOrder", COLUMNS["PurchaseOrder"], [
            ("PO-1", "PO-1", "S1", "Open", t, WH, t, "2026-12-10 00:00:00"),
            ("PO-DONE", "PO-DONE", "S2", "Open", t, WH, t, "2026-12-09 00:00:00"),
        ]),
        ("PurchaseOrderLine", COLUMNS["PurchaseOrderLine"], [
            ("PO-1-10", "PO-1", 10, "PART004", 100, "Each", "Active"),
            ("PO-DONE-10", "PO-DONE", 10, "PART003", 50, "Each", "Active"),
        ]),
        ("SupplyShipment", COLUMNS["SupplyShipment"], [
            ("SHP-DEL", "S1", "Delivered", "S1", WH, t, "2026-12-09 09:00:00", "2026-12-09 14:00:00", "2026-12-09 09:00:00"),
            ("SHP-TR", "S1", "Shipped", "S1", WH, t, "2026-12-10 09:00:00", None, "2026-12-10 09:00:00"),
            ("SHP-WA", "S1", "Shipped", "S1", WH, t, "2026-12-11 09:00:00", None, "2026-12-11 09:00:00"),
            ("SHP-DONE", "S2", "Delivered", "S2", WH, t, "2026-12-09 09:00:00", "2026-12-09 11:00:00", "2026-12-09 09:00:00"),
        ]),
        ("SupplyShipmentLine", COLUMNS["SupplyShipmentLine"], [
            ("L-DEL", "SHP-DEL", 10, "PO-1-10", "PO-1", 10, "PART004", 40, "Each"),
            ("L-TR", "SHP-TR", 10, "PO-1-10", "PO-1", 10, "PART004", 25, "Each"),
            ("L-WA", "SHP-WA", 10, "PO-1-10", "PO-1", 10, "PART004", 20, "Each"),
            ("L-DONE", "SHP-DONE", 10, "PO-DONE-10", "PO-DONE", 10, "PART003", 50, "Each"),
        ]),
    ]


def _grouped_same_sku_and_shipment_dataset():
    """Same PO/SKU across distinct lines + one shared shipment covering two POs + multi-line reconcile."""
    t = "2026-12-01 00:00:00"
    return [
        ("PurchaseOrder", COLUMNS["PurchaseOrder"], [
            ("PO-1", "PO-1", "S1", "Open", t, WH, t, "2026-12-10 00:00:00"),
            ("PO-2", "PO-2", "S1", "Open", t, WH, t, "2026-12-11 00:00:00"),
            ("PO-3", "PO-3", "S2", "Open", t, WH, t, "2026-12-11 00:00:00"),
        ]),
        ("PurchaseOrderLine", COLUMNS["PurchaseOrderLine"], [
            ("PO-1-10", "PO-1", 10, "PART004", 60, "Each", "Active"),
            ("PO-1-20", "PO-1", 20, "PART004", 50, "Each", "Active"),
            ("PO-2-10", "PO-2", 10, "PART003", 20, "Each", "Active"),
            ("PO-3-10", "PO-3", 10, "PART016", 35, "Each", "Active"),
        ]),
        ("SupplyShipment", COLUMNS["SupplyShipment"], [
            ("SHP-SHARED", "S1", "Shipped", "S1", WH, t, "2026-12-09 09:00:00", None, "2026-12-09 09:00:00"),
            ("SHP-EARLY", "S2", "Shipped", "S2", WH, t, "2026-12-08 09:00:00", None, "2026-12-08 09:00:00"),
        ]),
        ("SupplyShipmentLine", COLUMNS["SupplyShipmentLine"], [
            # Shared shipment carries both same-SKU lines of PO-1 plus PO-2-10 (3 legs, 1 shipment task)
            ("LEG-3", "SHP-SHARED", 30, "PO-2-10", "PO-2", 10, "PART003", 20, "Each"),
            ("LEG-2", "SHP-SHARED", 20, "PO-1-20", "PO-1", 20, "PART004", 30, "Each"),
            ("LEG-1", "SHP-SHARED", 10, "PO-1-10", "PO-1", 10, "PART004", 40, "Each"),
            # Earlier trace shipment on PO-3
            ("LEG-0", "SHP-EARLY", 10, "PO-3-10", "PO-3", 10, "PART016", 35, "Each"),
        ]),
    ]


def _missing_eta_dataset():
    """Shipped shipment with NULL ETA (must be rejected even if pinned)."""
    t = "2026-12-01 00:00:00"
    return [
        ("PurchaseOrder", COLUMNS["PurchaseOrder"], [
            ("PO-NOETA", "PO-NOETA", "S1", "Open", t, WH, t, "2026-12-10 00:00:00"),
        ]),
        ("PurchaseOrderLine", COLUMNS["PurchaseOrderLine"], [
            ("PO-NOETA-10", "PO-NOETA", 10, "PART004", 40, "Each", "Active"),
        ]),
        ("SupplyShipment", COLUMNS["SupplyShipment"], [
            ("SHP-NOETA", "S1", "Shipped", "S1", WH, t, None, None, "2026-12-10 09:00:00"),
        ]),
        ("SupplyShipmentLine", COLUMNS["SupplyShipmentLine"], [
            ("L-NOETA", "SHP-NOETA", 10, "PO-NOETA-10", "PO-NOETA", 10, "PART004", 40, "Each"),
        ]),
    ]


class TestDispatchTasksSynthetic(unittest.TestCase):
    """Contract tests for checked_tasks() over in-memory SQLite."""

    def _assert_contract_invariants(self, tasks: list[dict]) -> None:
        seen_shipments: set[str] = set()
        seen_reconcile_pos: set[str] = set()
        prev_key = None
        for task in tasks:
            self.assertEqual(set(task.keys()), EXPECTED_TASK_KEYS)
            kind = task["kind"]
            self.assertIn(kind, KIND_ORDER)
            parts = task["parts"]
            self.assertIsInstance(parts, list)
            self.assertGreater(len(parts), 0)
            self.assertEqual(task["units"], sum(p["units"] for p in parts))
            self.assertGreater(task["units"], 0)
            if kind == "reconcile":
                self.assertIsNone(task["shipment"])
                self.assertIsNone(task["eta"])
                pos = {p["po"] for p in parts}
                self.assertEqual(len(pos), 1)
                po_id = next(iter(pos))
                self.assertNotIn(po_id, seen_reconcile_pos, "reconcile task duplicated for PO")
                seen_reconcile_pos.add(po_id)
                for p in parts:
                    self.assertEqual(set(p.keys()), EXPECTED_PART_KEYS)
                    self.assertIsNone(p["leg"])
                self.assertEqual(parts, sorted(parts, key=lambda p: (p["po"], p["line"])))
                sort_key = (KIND_ORDER[kind], "", po_id)
            else:
                self.assertIsInstance(task["shipment"], str)
                self.assertTrue(task["shipment"])
                self.assertNotIn(task["shipment"], seen_shipments, "shipment charged twice")
                seen_shipments.add(task["shipment"])
                self.assertRegex(task["eta"], r"^\d{4}-\d{2}-\d{2}$")
                for p in parts:
                    self.assertEqual(set(p.keys()), EXPECTED_PART_KEYS)
                    self.assertIsInstance(p["leg"], str)
                    self.assertTrue(p["leg"])
                self.assertEqual(parts, sorted(parts, key=lambda p: (p["po"], p["line"], p["leg"])))
                sort_key = (KIND_ORDER[kind], task["eta"], task["shipment"])
            if prev_key is not None:
                self.assertLessEqual(prev_key, sort_key, f"tasks out of order: {prev_key} > {sort_key}")
            prev_key = sort_key

    def test_split_line_omits_received_and_complete_with_two_queries(self) -> None:
        with mock.patch.dict(S.PINS, pins_for(Sql(_split_and_complete_dataset()))):
            client = Sql(_split_and_complete_dataset())
            proxy = mock.Mock(query=lambda sql, params: iter(client.query(sql, params)))
            tasks = checked_tasks(proxy, WH, AS_OF, NAMES)

        self.assertEqual(client.calls, 2)
        self._assert_contract_invariants(tasks)
        self.assertEqual(
            tasks,
            [
                {
                    "kind": "trace",
                    "shipment": "SHP-TR",
                    "eta": "2026-12-10",
                    "units": 25,
                    "parts": [{"po": "PO-1", "line": "PO-1-10", "sku": "PART004", "leg": "L-TR", "units": 25}],
                },
                {
                    "kind": "watch",
                    "shipment": "SHP-WA",
                    "eta": "2026-12-11",
                    "units": 20,
                    "parts": [{"po": "PO-1", "line": "PO-1-10", "sku": "PART004", "leg": "L-WA", "units": 20}],
                },
                {
                    "kind": "reconcile",
                    "shipment": None,
                    "eta": None,
                    "units": 15,
                    "parts": [{"po": "PO-1", "line": "PO-1-10", "sku": "PART004", "leg": None, "units": 15}],
                },
            ],
        )

    def test_same_po_same_sku_distinct_lines_and_shared_shipment_grouped_once(self) -> None:
        with mock.patch.dict(S.PINS, pins_for(Sql(_grouped_same_sku_and_shipment_dataset()))):
            client = Sql(_grouped_same_sku_and_shipment_dataset())
            tasks = checked_tasks(client, WH, AS_OF, NAMES)

        self.assertEqual(client.calls, 2)
        self._assert_contract_invariants(tasks)
        self.assertEqual(len(tasks), 3)
        # Task 0: earlier ETA trace (SHP-EARLY, 2026-12-08)
        self.assertEqual((tasks[0]["kind"], tasks[0]["shipment"], tasks[0]["eta"], tasks[0]["units"]),
                         ("trace", "SHP-EARLY", "2026-12-08", 35))
        # Task 1: shared shipment grouped once across PO-1-10, PO-1-20 (same SKU PART004) and PO-2-10
        self.assertEqual((tasks[1]["kind"], tasks[1]["shipment"], tasks[1]["eta"], tasks[1]["units"]),
                         ("trace", "SHP-SHARED", "2026-12-09", 90))
        self.assertEqual(
            tasks[1]["parts"],
            [
                {"po": "PO-1", "line": "PO-1-10", "sku": "PART004", "leg": "LEG-1", "units": 40},
                {"po": "PO-1", "line": "PO-1-20", "sku": "PART004", "leg": "LEG-2", "units": 30},
                {"po": "PO-2", "line": "PO-2-10", "sku": "PART003", "leg": "LEG-3", "units": 20},
            ],
        )
        # Task 2: reconcile grouped once for PO-1 across its two distinct PART004 lines
        self.assertEqual((tasks[2]["kind"], tasks[2]["shipment"], tasks[2]["eta"], tasks[2]["units"]),
                         ("reconcile", None, None, 40))
        self.assertEqual(
            tasks[2]["parts"],
            [
                {"po": "PO-1", "line": "PO-1-10", "sku": "PART004", "leg": None, "units": 20},
                {"po": "PO-1", "line": "PO-1-20", "sku": "PART004", "leg": None, "units": 20},
            ],
        )

    def test_tampered_source_and_unpinned_scope_are_refused(self) -> None:
        with mock.patch.dict(S.PINS, pins_for(Sql(_split_and_complete_dataset()))):
            for label, sql in (
                ("orders", "UPDATE SC_Data.PurchaseOrderLine SET quantity = 101 WHERE uid = 'PO-1-10'"),
                ("legs", "DELETE FROM SC_Data.SupplyShipmentLine WHERE uid = 'L-TR'"),
                ("eta", "UPDATE SC_Data.SupplyShipment SET estimatedTimeOfArrival = '2026-12-08 09:00:00' WHERE uid = 'SHP-TR'"),
            ):
                with self.subTest(tamper=label):
                    client = Sql(_split_and_complete_dataset())
                    client.db.execute(sql)
                    with self.assertRaises(ValueError):
                        checked_tasks(client, WH, AS_OF, NAMES)

            with self.subTest(tamper="names"):
                with self.assertRaises(ValueError):
                    checked_tasks(Sql(_split_and_complete_dataset()), WH, AS_OF, {**NAMES, "S1": "Other"})

            with self.subTest(scope="unpinned_date"):
                with self.assertRaises(ValueError):
                    checked_tasks(Sql(_split_and_complete_dataset()), WH, "2026-12-10", NAMES)

        self.assertEqual(
            list(inspect.signature(checked_tasks).parameters),
            ["client", "warehouse", "as_of", "names"],
        )

    def test_shipped_without_eta_is_rejected_even_when_pinned(self) -> None:
        with mock.patch.dict(S.PINS, pins_for(Sql(_missing_eta_dataset()))):
            with self.assertRaises(ValueError):
                checked_tasks(Sql(_missing_eta_dataset()), WH, AS_OF, NAMES)


    def test_swapped_lines_of_same_sku_fail_even_with_equal_shipment_totals(self):
        data = _grouped_same_sku_and_shipment_dataset()
        with mock.patch.dict(S.PINS, pins_for(Sql(data))):
            legs = next(rows for name, _, rows in data if name == "SupplyShipmentLine")
            i, j = [i for i, leg in enumerate(legs) if leg[1] == "SHP-SHARED" and leg[6] == "PART004"]
            a, b = legs[i], legs[j]
            # Swap line references, preserving all shipment, PO and SKU totals.
            legs[i] = a[:3] + b[3:6] + a[6:]
            legs[j] = b[:3] + a[3:6] + b[6:]
            with self.assertRaisesRegex(ValueError, "Origin: legs"):
                checked_tasks(Sql(data), WH, AS_OF, NAMES)


class TestDispatchTasksOfficialDataset(unittest.TestCase):
    """Optional replay against the official CSVs and real dispatch_source.PINS when IS50_DATASET is set."""

    @unittest.skipUnless(os.environ.get("IS50_DATASET"), "set IS50_DATASET to official CSV directory")
    def test_official_dataset_matches_63_pending_parts_and_17220_units(self) -> None:
        from scripts.load_crunchco import supply_datasets

        dataset = Path(os.environ["IS50_DATASET"])
        with (dataset / "suppliers.csv").open(newline="", encoding="utf-8-sig") as handle:
            names = {r["ID"]: r["Name"] for r in csv.DictReader(handle)}

        client = Sql(supply_datasets(dataset))
        tasks = checked_tasks(client, WH, AS_OF, names)

        self.assertEqual(client.calls, 2)
        total_parts = sum(len(t["parts"]) for t in tasks)
        total_units = sum(t["units"] for t in tasks)
        by_kind = {k: sum(t["units"] for t in tasks if t["kind"] == k) for k in KIND_ORDER}

        self.assertEqual(len(tasks), 32)
        self.assertEqual(len({(t["kind"], t["shipment"] or t["parts"][0]["po"]) for t in tasks}), 32)
        # Never use a shipment total as a proxy for the units of its critical ingredient.
        selected = [t for t in tasks if any(p["sku"] == "PART003" for p in t["parts"])]
        self.assertEqual(len(selected), 4)
        self.assertEqual(sum(t["units"] for t in selected), 2610)
        self.assertEqual(sum(p["units"] for t in selected for p in t["parts"] if p["sku"] == "PART003"), 1340)
        self.assertEqual(total_parts, 63)
        self.assertEqual(total_units, 17220)
        self.assertEqual(by_kind, {"trace": 14970, "watch": 1570, "reconcile": 680})


if __name__ == "__main__":
    unittest.main(verbosity=2)
