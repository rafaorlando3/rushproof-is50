"""Independent reference digest generator for the dispatch check source (Contrato v1).

Pure Python stdlib (csv, datetime, hashlib, io, json, pathlib, sys).
Verifies raw SHA-256 of the 5 official CSV files before parsing, without
importing rushproof/sco implementations or querying SQL/SQLite.
"""

from __future__ import annotations

import csv
from datetime import date, datetime
import hashlib
import io
import json
from pathlib import Path
import sys
from typing import Any

WAREHOUSE_ID = "LOC-WARE-001"
CUTOFF_DATE = date(2026, 12, 11)

EXPECTED_CSV_SHA256: dict[str, str] = {
    "purchaseOrders.csv": "86835e24850b17af4c3d89dbeb044234d479276cff82198ef716b465b89788a3",
    "purchaseOrderLines.csv": "7a3a2ff748127ff2f2e4744740a2c31e927806a5fd913aa55aa6a8753246de08",
    "supplyShipments.csv": "e36b47be75ba9384c4f289753d9b31daa949ffcf823e5a4809be90283b7cdf88",
    "supplyShipmentLines.csv": "74df38c647adc75e397775025e56079981e613de021ce441bb2d8fe25ae28967",
    "suppliers.csv": "dcda6dc4e0ec31760853ec4651e1a1b28d5cb7ed8fd6bd1bbfe87755a12d7db9",
}


def _normalize_timestamp(raw: str | None, *, required: bool, label: str) -> str | None:
    text = "" if raw is None else raw.strip()
    if not text:
        if required:
            raise ValueError(f"{label}: missing required date/timestamp")
        return None
    if len(text) == 10:
        d = date.fromisoformat(text)
        return f"{d.isoformat()} 00:00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is not None:
        raise ValueError(f"{label}: unexpected timezone in {raw!r}")
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _parse_int(raw: str, label: str) -> int:
    text = raw.strip()
    try:
        val = int(text)
    except ValueError as exc:
        raise ValueError(f"{label}: expected integer, got {raw!r}") from exc
    if str(val) != text:
        raise ValueError(f"{label}: non-canonical integer {raw!r}")
    return val


def _digest_rows(rows: list[list[Any]]) -> str:
    seen: set[str] = set()
    for row in rows:
        key = row[0]
        if key in seen:
            raise ValueError(f"Duplicate primary key in reference rows: {key!r}")
        seen.add(key)
    ordered = sorted(rows, key=lambda r: r[0])
    encoded = json.dumps(ordered, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _load_verified_csv(directory: Path, filename: str, *, verify_hashes: bool = True) -> list[dict[str, str]]:
    path = directory / filename
    if not path.is_file():
        raise ValueError(f"Missing required CSV file: {path}")
    raw = path.read_bytes()
    if verify_hashes:
        actual = hashlib.sha256(raw).hexdigest()
        expected = EXPECTED_CSV_SHA256[filename]
        if actual != expected:
            raise ValueError(f"SHA-256 mismatch for {filename}: got {actual}, expected {expected}")
    text = raw.decode("utf-8-sig")
    return list(csv.DictReader(io.StringIO(text, newline="")))


def build_reference_rows(
    directory: str | Path,
    *,
    warehouse: str = WAREHOUSE_ID,
    cutoff: date = CUTOFF_DATE,
    verify_hashes: bool = True,
) -> dict[str, list[list[Any]]]:
    """Read and join the 5 CSV tables into canonical Contrato v1 row lists."""
    base = Path(directory)
    if not base.is_dir():
        raise ValueError(f"Dataset directory not found: {base}")

    po_rows = _load_verified_csv(base, "purchaseOrders.csv", verify_hashes=verify_hashes)
    pol_rows = _load_verified_csv(base, "purchaseOrderLines.csv", verify_hashes=verify_hashes)
    shp_rows = _load_verified_csv(base, "supplyShipments.csv", verify_hashes=verify_hashes)
    shpl_rows = _load_verified_csv(base, "supplyShipmentLines.csv", verify_hashes=verify_hashes)
    sup_rows = _load_verified_csv(base, "suppliers.csv", verify_hashes=verify_hashes)

    # 1. Eligible POs: ShipTo == warehouse and RequestedDeliveryDate <= cutoff
    eligible_pos: dict[str, tuple[str, str, str]] = {}
    for po in po_rows:
        po_id = po["ID"]
        if po["ShipTo"] != warehouse:
            continue
        due_ts = _normalize_timestamp(po["RequestedDeliveryDate"], required=True, label=f"PO {po_id}.RequestedDeliveryDate")
        assert due_ts is not None
        due_day = date.fromisoformat(due_ts[:10])
        if due_day > cutoff:
            continue
        eligible_pos[po_id] = (po["SupplierId"], po["ShipTo"], due_ts)

    # 2. orders: [line_id, po_id, supplier_id, warehouse_id, due, line_number, sku, quantity]
    orders: list[list[Any]] = []
    for pol in pol_rows:
        po_id = pol["OrderId"]
        if po_id not in eligible_pos:
            continue
        sup_id, wh_id, due_ts = eligible_pos[po_id]
        orders.append(
            [
                pol["ID"],
                po_id,
                sup_id,
                wh_id,
                due_ts,
                _parse_int(pol["lineNumber"], f"POL {pol['ID']}.lineNumber"),
                pol["ProductId"],
                _parse_int(pol["Quantity"], f"POL {pol['ID']}.Quantity"),
            ]
        )

    # 3. legs: all shipment lines of those POs (including Delivered)
    #    [shipment_line_id, shipment_id, po_id, line_id, sku, quantity,
    #     supplier_id, status, warehouse_id, eta, delivered_on]
    shipments_by_id = {s["ID"]: s for s in shp_rows}
    legs: list[list[Any]] = []
    for sl in shpl_rows:
        po_id = sl["OrderId"]
        if po_id not in eligible_pos:
            continue
        shp_id = sl["ShipmentId"]
        shp = shipments_by_id.get(shp_id)
        if shp is None:
            raise ValueError(f"Shipment line {sl['ID']} references unknown shipment {shp_id}")
        eta_ts = _normalize_timestamp(shp["ETA"], required=False, label=f"SHP {shp_id}.ETA")
        deliv_ts = _normalize_timestamp(shp["DeliveryDate"], required=False, label=f"SHP {shp_id}.DeliveryDate")
        legs.append(
            [
                sl["ID"],
                shp_id,
                po_id,
                sl["OrderLineId"],
                sl["ProductId"],
                _parse_int(sl["Quantity"], f"SHPL {sl['ID']}.Quantity"),
                shp["SupplierId"],
                shp["Status"],
                shp["DestinationId"],
                eta_ts,
                deliv_ts,
            ]
        )

    # 4. names: [ID, Name] from suppliers.csv
    names: list[list[Any]] = [[sup["ID"], sup["Name"]] for sup in sup_rows]

    return {"orders": orders, "legs": legs, "names": names}


def reference(directory: str | Path) -> dict[str, str]:
    """Return Contrato v1 SHA-256 digests for orders, legs, and names."""
    rows = build_reference_rows(directory, verify_hashes=True)
    return {
        "orders": _digest_rows(rows["orders"]),
        "legs": _digest_rows(rows["legs"]),
        "names": _digest_rows(rows["names"]),
    }


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        print("Usage: python3 -m scripts.dispatch_reference <dataset_dir>", file=sys.stderr)
        return 2
    result = reference(args[0])
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
