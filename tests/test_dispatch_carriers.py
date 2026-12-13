"""Portable unittest contract suite for rushproof.dispatch_carriers.checked_carriers (IS50-TRANSPORTADORA-1744).

Designed to be installed in tests/test_dispatch_carriers.py. Standard library only.
Uses mock.patch on dispatch_carriers.CSV_SHA256 and dispatch_carriers.dispatch_tasks.checked_tasks
ONLY in synthetic tests with a temporary directory.

Covers:
  - Mixed-SKU trace shipments, multi-part deduplication on the same shipment, carrier ranking swap
    by critical SKU (without summing mixed cargo), tie-break ordering (sku asc, units desc, carrier_id asc)
  - Exclusion of watch and reconcile tasks (never attributed to carrier chasing)
  - Single call to dispatch_tasks.checked_tasks and no caller-supplied tasks parameter
  - Integrity & carrier validation errors (missing/tampered CSVs, duplicate IDs, missing trace shipment,
    non-Shipped status, divergent ETA or DestinationId, unknown or inactive carrier)
  - Optional official CSV replay when IS50_DATASET is set (Sql + supply_datasets, real pins,
    confirming PART003 DHL 840 / FedEx 500, PART004 FedEx 390, PART016 DHL 490 / FedEx 300).
"""
from __future__ import annotations

import csv
import hashlib
import inspect
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rushproof import dispatch_carriers as DC
from tests.test_dispatch_source import AS_OF, NAMES, WH, Sql

EXPECTED_KEYS = frozenset({"sku", "carrier_id", "carrier_name", "units", "shipments", "source"})
OFFICIAL_CSV_SHA256 = {
    "supplyShipments.csv": "e36b47be75ba9384c4f289753d9b31daa949ffcf823e5a4809be90283b7cdf88",
    "carriers.csv": "d695064972435872dfd46cdd3e29888eba22b99d1dc3c247952b970f65859d34",
}


def _write_csv_dir(directory: Path, shipments_rows: list[list[str]], carriers_rows: list[list[str]]) -> dict[str, str]:
    shp_path = directory / "supplyShipments.csv"
    car_path = directory / "carriers.csv"

    with shp_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["ID", "CarrierID", "Status", "DestinationId", "ETA"])
        writer.writerows(shipments_rows)

    with car_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["ID", "Name", "Status"])
        writer.writerows(carriers_rows)

    return {
        "supplyShipments.csv": hashlib.sha256(shp_path.read_bytes()).hexdigest(),
        "carriers.csv": hashlib.sha256(car_path.read_bytes()).hexdigest(),
    }


def _synthetic_tasks() -> list[dict]:
    """Mixed-SKU trace tasks + watch + reconcile (watch/reconcile must be ignored)."""
    return [
        {
            "kind": "trace",
            "shipment": "SHP-DHL-1",
            "eta": "2026-12-08",
            "units": 1330,
            "parts": [
                {"po": "PO-1", "line": "PO-1-10", "sku": "PART003", "leg": "L1", "units": 500},
                {"po": "PO-1", "line": "PO-1-20", "sku": "PART003", "leg": "L2", "units": 340},
                {"po": "PO-2", "line": "PO-2-10", "sku": "PART016", "leg": "L3", "units": 490},
            ],
        },
        {
            "kind": "trace",
            "shipment": "SHP-FDX-2",
            "eta": "2026-12-09",
            "units": 790,
            "parts": [
                {"po": "PO-3", "line": "PO-3-10", "sku": "PART003", "leg": "L4", "units": 200},
                {"po": "PO-3", "line": "PO-3-20", "sku": "PART004", "leg": "L5", "units": 390},
                {"po": "PO-4", "line": "PO-4-10", "sku": "PART016", "leg": "L6", "units": 200},
            ],
        },
        {
            "kind": "trace",
            "shipment": "SHP-FDX-1",
            "eta": "2026-12-10",
            "units": 400,
            "parts": [
                {"po": "PO-5", "line": "PO-5-10", "sku": "PART003", "leg": "L7", "units": 300},
                {"po": "PO-5", "line": "PO-5-20", "sku": "PART016", "leg": "L8", "units": 100},
            ],
        },
        {
            "kind": "watch",
            "shipment": "SHP-WATCH-1",
            "eta": "2026-12-12",
            "units": 600,
            "parts": [
                {"po": "PO-6", "line": "PO-6-10", "sku": "PART004", "leg": "L9", "units": 600},
            ],
        },
        {
            "kind": "reconcile",
            "shipment": None,
            "eta": None,
            "units": 680,
            "parts": [
                {"po": "PO-7", "line": "PO-7-10", "sku": "PART003", "leg": None, "units": 680},
            ],
        },
    ]


def _synthetic_csv_rows() -> tuple[list[list[str]], list[list[str]]]:
    shipments = [
        ["SHP-DHL-1", "CAR003", "Shipped", WH, "2026-12-08 09:00:00"],
        ["SHP-FDX-2", "CAR002", "Shipped", WH, "2026-12-09 09:00:00"],
        ["SHP-FDX-1", "CAR002", "Shipped", WH, "2026-12-10 09:00:00"],
        ["SHP-WATCH-1", "CAR001", "Shipped", WH, "2026-12-12 09:00:00"],
    ]
    carriers = [
        ["CAR001", "UPS", "Active"],
        ["CAR002", "FedEx", "Active"],
        ["CAR003", "DHL", "Active"],
    ]
    return shipments, carriers


class TestDispatchCarriersSynthetic(unittest.TestCase):
    """Contract tests for checked_carriers() over temporary synthetic CSVs."""

    def test_signature_and_official_pins_constant(self) -> None:
        self.assertEqual(
            list(inspect.signature(DC.checked_carriers).parameters),
            ["client", "warehouse", "as_of", "names", "directory"],
        )
        self.assertEqual(DC.CSV_SHA256, OFFICIAL_CSV_SHA256)

    def test_mixed_skus_deduplicates_shipments_ignores_watch_reconcile_and_ranks_by_sku(self) -> None:
        shipments, carriers = _synthetic_csv_rows()
        client = object()
        with tempfile.TemporaryDirectory(prefix="dispatch_carriers_") as tmp:
            tmp_dir = Path(tmp)
            pins = _write_csv_dir(tmp_dir, shipments, carriers)
            with (
                mock.patch.dict(DC.CSV_SHA256, pins, clear=True),
                mock.patch.object(DC.dispatch_tasks, "checked_tasks", return_value=_synthetic_tasks()) as mock_tasks,
            ):
                rows = DC.checked_carriers(client, WH, AS_OF, NAMES, tmp_dir)

        mock_tasks.assert_called_once_with(client, WH, AS_OF, NAMES)
        for row in rows:
            self.assertEqual(set(row.keys()), EXPECTED_KEYS)
        # Watch (SHP-WATCH-1 / UPS) and reconcile (PO-7) must never appear;
        # SHP-DHL-1 had two PART003 parts -> shipment ID appears once;
        # SHP-FDX-1 and SHP-FDX-2 sorted ascending.
        self.assertEqual(
            rows,
            [
                {
                    "sku": "PART003",
                    "carrier_id": "CAR003",
                    "carrier_name": "DHL",
                    "units": 840,
                    "shipments": ["SHP-DHL-1"],
                    "source": "official_csv",
                },
                {
                    "sku": "PART003",
                    "carrier_id": "CAR002",
                    "carrier_name": "FedEx",
                    "units": 500,
                    "shipments": ["SHP-FDX-1", "SHP-FDX-2"],
                    "source": "official_csv",
                },
                {
                    "sku": "PART004",
                    "carrier_id": "CAR002",
                    "carrier_name": "FedEx",
                    "units": 390,
                    "shipments": ["SHP-FDX-2"],
                    "source": "official_csv",
                },
                {
                    "sku": "PART016",
                    "carrier_id": "CAR003",
                    "carrier_name": "DHL",
                    "units": 490,
                    "shipments": ["SHP-DHL-1"],
                    "source": "official_csv",
                },
                {
                    "sku": "PART016",
                    "carrier_id": "CAR002",
                    "carrier_name": "FedEx",
                    "units": 300,
                    "shipments": ["SHP-FDX-1", "SHP-FDX-2"],
                    "source": "official_csv",
                },
            ],
        )

    def test_carrier_tie_break_by_carrier_id_ascending(self) -> None:
        tasks = [
            {
                "kind": "trace",
                "shipment": "SHP-B",
                "eta": "2026-12-09",
                "units": 100,
                "parts": [{"po": "PO-1", "line": "PO-1-10", "sku": "PART004", "leg": "L1", "units": 100}],
            },
            {
                "kind": "trace",
                "shipment": "SHP-A",
                "eta": "2026-12-09",
                "units": 100,
                "parts": [{"po": "PO-2", "line": "PO-2-10", "sku": "PART004", "leg": "L2", "units": 100}],
            },
        ]
        shipments = [
            ["SHP-B", "CAR002", "Shipped", WH, "2026-12-09 09:00:00"],
            ["SHP-A", "CAR001", "Shipped", WH, "2026-12-09 09:00:00"],
        ]
        carriers = [
            ["CAR002", "FedEx", "Active"],
            ["CAR001", "UPS", "Active"],
        ]
        with tempfile.TemporaryDirectory(prefix="dispatch_carriers_tie_") as tmp:
            tmp_dir = Path(tmp)
            pins = _write_csv_dir(tmp_dir, shipments, carriers)
            with (
                mock.patch.dict(DC.CSV_SHA256, pins, clear=True),
                mock.patch.object(DC.dispatch_tasks, "checked_tasks", return_value=tasks),
            ):
                rows = DC.checked_carriers(object(), WH, AS_OF, NAMES, tmp_dir)

        self.assertEqual([r["carrier_id"] for r in rows], ["CAR001", "CAR002"])

    def test_missing_or_tampered_csv_files_raise(self) -> None:
        shipments, carriers = _synthetic_csv_rows()
        with tempfile.TemporaryDirectory(prefix="dispatch_carriers_err_") as tmp:
            tmp_dir = Path(tmp)
            pins = _write_csv_dir(tmp_dir, shipments, carriers)
            # Tampered supplyShipments.csv (hash mismatch)
            with mock.patch.dict(DC.CSV_SHA256, {**pins, "supplyShipments.csv": "0" * 64}, clear=True):
                with mock.patch.object(DC.dispatch_tasks, "checked_tasks", return_value=_synthetic_tasks()):
                    with self.assertRaises(ValueError):
                        DC.checked_carriers(object(), WH, AS_OF, NAMES, tmp_dir)
            # Missing carriers.csv
            (tmp_dir / "carriers.csv").unlink()
            with mock.patch.dict(DC.CSV_SHA256, pins, clear=True):
                with mock.patch.object(DC.dispatch_tasks, "checked_tasks", return_value=_synthetic_tasks()):
                    with self.assertRaises(ValueError):
                        DC.checked_carriers(object(), WH, AS_OF, NAMES, tmp_dir)

    def test_integrity_and_carrier_validation_errors_raise(self) -> None:
        base_shipments, base_carriers = _synthetic_csv_rows()
        cases = [
            ("duplicate_shipment_id", base_shipments + [base_shipments[0]], base_carriers),
            ("duplicate_carrier_id", base_shipments, base_carriers + [base_carriers[0]]),
            ("missing_trace_shipment", [r for r in base_shipments if r[0] != "SHP-DHL-1"], base_carriers),
            ("non_shipped_status", [[r[0], r[1], "Delivered" if r[0] == "SHP-DHL-1" else r[2], r[3], r[4]] for r in base_shipments], base_carriers),
            ("divergent_eta", [[r[0], r[1], r[2], r[3], "2026-12-07 09:00:00" if r[0] == "SHP-DHL-1" else r[4]] for r in base_shipments], base_carriers),
            ("divergent_destination", [[r[0], r[1], r[2], "LOC-WARE-999" if r[0] == "SHP-DHL-1" else r[3], r[4]] for r in base_shipments], base_carriers),
            ("unknown_carrier", [[r[0], "CAR999" if r[0] == "SHP-DHL-1" else r[1], r[2], r[3], r[4]] for r in base_shipments], base_carriers),
            ("inactive_carrier", base_shipments, [[r[0], r[1], "Inactive" if r[0] == "CAR003" else r[2]] for r in base_carriers]),
        ]
        for label, shp_rows, car_rows in cases:
            with self.subTest(case=label):
                with tempfile.TemporaryDirectory(prefix="dispatch_carriers_neg_") as tmp:
                    tmp_dir = Path(tmp)
                    pins = _write_csv_dir(tmp_dir, shp_rows, car_rows)
                    with (
                        mock.patch.dict(DC.CSV_SHA256, pins, clear=True),
                        mock.patch.object(DC.dispatch_tasks, "checked_tasks", return_value=_synthetic_tasks()),
                    ):
                        with self.assertRaises(ValueError):
                            DC.checked_carriers(object(), WH, AS_OF, NAMES, tmp_dir)


class TestDispatchCarriersOfficialDataset(unittest.TestCase):
    """Optional replay against the official CSVs and real pins when IS50_DATASET is set."""

    @unittest.skipUnless(os.environ.get("IS50_DATASET"), "set IS50_DATASET to official CSV directory")
    def test_official_dataset_rankings_for_critical_skus(self) -> None:
        from scripts.load_crunchco import supply_datasets

        dataset = Path(os.environ["IS50_DATASET"])
        with (dataset / "suppliers.csv").open(newline="", encoding="utf-8-sig") as handle:
            names = {r["ID"]: r["Name"] for r in csv.DictReader(handle)}

        client = Sql(supply_datasets(dataset))
        rows = DC.checked_carriers(client, WH, AS_OF, names, dataset)

        self.assertEqual(client.calls, 2)
        self.assertEqual(sum(r["units"] for r in rows), 14970)
        for r in rows:
            self.assertEqual(set(r.keys()), EXPECTED_KEYS)
            self.assertEqual(r["source"], "official_csv")
            self.assertEqual(r["shipments"], sorted(set(r["shipments"])))

        by_sku = lambda sku: [(r["carrier_name"], r["units"]) for r in rows if r["sku"] == sku]
        self.assertEqual(by_sku("PART003"), [("DHL", 840), ("FedEx", 500)])
        self.assertEqual(by_sku("PART004"), [("FedEx", 390)])
        self.assertEqual(by_sku("PART016"), [("DHL", 490), ("FedEx", 300)])


if __name__ == "__main__":
    unittest.main(verbosity=2)
