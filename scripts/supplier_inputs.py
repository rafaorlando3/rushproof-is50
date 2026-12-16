"""Portable offline loader for the SUP-0003 verification inputs (IS50-PORTATIL-2246-N).

Reuses the production CSV snapshot extractor, the CrunchCo SCO seed schema
(``scripts.load_crunchco``), and the production Monday SQL reader
(``scripts.build_supplier_coverage.read_monday_inputs``) over an in-memory
SQLite ``SC_Data`` schema. Uses only Python stdlib and project modules.
"""

from __future__ import annotations

from datetime import date
from pathlib import Path
import sqlite3
from typing import Any

from rushproof.reviewer_build import snapshot_identity
from sco.extract import extract_snapshot_from_csv_dir
from scripts.build_supplier_coverage import read_monday_inputs, read_supplier_names
from scripts.load_crunchco import csv_rows, datasets, supply_datasets

AS_OF = "2026-12-11"
RISK_THROUGH = "2027-01-31"
WAREHOUSE_ID = "LOC-WARE-001"
MIN_SHELF_LIFE_DAYS = 21
EXPECTED_SNAPSHOT_SHA256 = (
    "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734"
)
EXPECTED_INBOUND_LINES = 93


class _SqliteSCDataClient:
    """Minimal read-only SQL client backed by an in-memory SQLite SC_Data schema."""

    def __init__(self, connection: sqlite3.Connection) -> None:
        self._conn = connection

    def query(self, sql: str, parameters: list[Any] | tuple[Any, ...]) -> list[dict[str, Any]]:
        cursor = self._conn.execute(sql, tuple(parameters))
        columns = [desc[0] for desc in cursor.description]
        return [dict(zip(columns, row)) for row in cursor.fetchall()]


def _check_units(dataset: Path) -> None:
    # The operational SQL projection uses whole pieces. Do not silently treat
    # cases or cartons as single pieces when replaying a different CSV.
    for table in ("BOM", "productInventory", "salesOrderLines", "purchaseOrderLines", "supplyShipmentLines"):
        key = "Unit of Measure" if table == "BOM" else "UoM"
        if any((row.get(key) or "").strip().upper() != "EACH" for row in csv_rows(dataset, table)):
            raise ValueError(f"Expected EACH in {table}.csv")


def _open_order_ids(dataset: Path, as_of: date) -> set[str]:
    for table, _columns, rows in datasets(dataset, as_of):
        if table == "SalesOrder":
            return {str(row[0]) for row in rows}
    raise ValueError("SalesOrder dataset not emitted by scripts.load_crunchco.datasets")


def _load_inbound_via_sqlite(dataset: Path, as_of: str, supplier_names: dict[str, str]) -> list[dict[str, Any]]:
    conn = sqlite3.connect(":memory:")
    try:
        conn.execute("ATTACH DATABASE ':memory:' AS SC_Data")
        for table, columns, rows in supply_datasets(dataset):
            col_list = [col.strip() for col in columns.split(",") if col.strip()]
            col_defs = ", ".join(f'"{col}"' for col in col_list)
            placeholders = ", ".join("?" for _ in col_list)
            conn.execute(f'CREATE TABLE SC_Data."{table}" ({col_defs})')
            conn.executemany(
                f'INSERT INTO SC_Data."{table}" ({col_defs}) VALUES ({placeholders})',
                rows,
            )
        client = _SqliteSCDataClient(conn)
        inputs = read_monday_inputs(
            client,
            WAREHOUSE_ID,
            as_of,
            supplier_names=supplier_names,
        )
        return list(inputs["inbound"])
    finally:
        conn.close()


def load_inputs(dataset: Path | str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Load the canonical snapshot (389 open orders) and 93 announced inbound lines from CSVs."""
    root = Path(dataset)
    if not root.is_dir():
        raise FileNotFoundError(f"Dataset directory does not exist: {root}")

    _check_units(root)
    snapshot, _meta = extract_snapshot_from_csv_dir(
        root,
        as_of=AS_OF,
        risk_through=RISK_THROUGH,
        min_shelf_life_days=MIN_SHELF_LIFE_DAYS,
        warehouse_id=WAREHOUSE_ID,
    )
    open_ids = _open_order_ids(root, date.fromisoformat(AS_OF))
    snapshot["orders"] = [
        order for order in snapshot["orders"] if order.get("id") in open_ids
    ]

    actual_sha = snapshot_identity(snapshot)
    if actual_sha != EXPECTED_SNAPSHOT_SHA256:
        raise ValueError(
            f"Snapshot identity mismatch: got {actual_sha}, expected {EXPECTED_SNAPSHOT_SHA256}"
        )

    supplier_names = read_supplier_names(root / "suppliers.csv")
    inbound = _load_inbound_via_sqlite(root, AS_OF, supplier_names)
    if len(inbound) != EXPECTED_INBOUND_LINES:
        raise ValueError(
            f"Expected {EXPECTED_INBOUND_LINES} inbound lines, got {len(inbound)}"
        )

    return snapshot, inbound
