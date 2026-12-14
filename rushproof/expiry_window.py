"""Offline clock-sensitivity window check on the pinned productInventory.csv.

Conditional scope and limits:
- Reads only the pinned official CSV ``productInventory.csv`` once per call and
  verifies the SHA-256 digest of the exact bytes used before parsing.
- Evaluates only positive integer lot quantities in ``LOC-WARE-001``; zero-qty
  rows and inbound shipments are excluded.
- Compares day-level eligibility (strict ``> ship_by + 21d`` and inclusive
  ``>= ship_by + 21d``, ordered by ``(expiry_date, id)``) against a hypothetical
  same-day clock rule (``expiry_timestamp > ship_by + 21d at HH:MM:SS``,
  ordered by ``(expiry_timestamp, id)``) without inferring any timezone.
- Shows when an unknown dispatch clock changes eligible lot volume or first lot;
  ``first_quantity`` is the first eligible lot's quantity, never a fulfillment
  promise, confirmed receipt, or confirmed dispatch time.
"""

from __future__ import annotations

import csv
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation
import hashlib
import io
from pathlib import Path
import re

INVENTORY_FILENAME = "productInventory.csv"
INVENTORY_SHA256 = "18791bc28acfb60d9817953a66834a31b1417be0d794702c0a09ca5274315104"
WAREHOUSE_ID = "LOC-WARE-001"
SHELF_LIFE_DAYS = 21
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_TIMESTAMP_FORMAT = "%Y-%m-%d %H:%M:%S"


def _parse_ship_by(ship_by: object) -> date:
    if not isinstance(ship_by, str) or not _ISO_DATE_RE.match(ship_by):
        raise ValueError(f"ship_by must be an ISO YYYY-MM-DD string, got {ship_by!r}")
    try:
        parsed = date.fromisoformat(ship_by)
    except ValueError as exc:
        raise ValueError(f"invalid ship_by date: {ship_by!r}") from exc
    if parsed.isoformat() != ship_by:
        raise ValueError(f"non-canonical ship_by date: {ship_by!r}")
    return parsed


def _parse_quantity(raw: str) -> int:
    text = (raw or "").strip()
    try:
        dec = Decimal(text)
    except InvalidOperation as exc:
        raise ValueError(f"invalid inventory quantity: {raw!r}") from exc
    if not dec.is_finite() or dec != dec.to_integral_value():
        raise ValueError(f"non-integer inventory quantity: {raw!r}")
    qty = int(dec)
    if qty < 0:
        raise ValueError(f"negative inventory quantity: {raw!r}")
    return qty


def _parse_expiration(raw: str) -> datetime:
    text = (raw or "").strip()
    try:
        parsed = datetime.strptime(text, _TIMESTAMP_FORMAT)
    except ValueError as exc:
        raise ValueError(f"invalid ExpirationDate timestamp: {raw!r}") from exc
    if parsed.tzinfo is not None:
        raise ValueError(f"timezone-aware timestamp not allowed: {raw!r}")
    return parsed


def _summarize(lots: list[tuple[str, int, datetime]]) -> dict[str, object]:
    if not lots:
        return {"first_id": None, "first_quantity": 0, "total": 0}
    first_id, first_qty, _ = lots[0]
    return {
        "first_id": first_id,
        "first_quantity": first_qty,
        "total": sum(qty for _, qty, _ in lots),
    }


def window(dataset_dir: str | Path, sku: str, ship_by: str) -> dict[str, object]:
    """Compute day-level and clock-level expiry windows for one SKU and ship date."""
    if not isinstance(dataset_dir, (str, Path)):
        raise ValueError("dataset_dir must be a str or Path")
    if not isinstance(sku, str) or not sku or sku.strip() != sku:
        raise ValueError(f"invalid sku: {sku!r}")
    ship_date = _parse_ship_by(ship_by)
    try:
        cutoff_day = ship_date + timedelta(days=SHELF_LIFE_DAYS)
    except OverflowError as exc:
        raise ValueError("ship_by plus 21 days is outside the supported calendar") from exc

    csv_path = Path(dataset_dir) / INVENTORY_FILENAME
    try:
        raw_bytes = csv_path.read_bytes()
    except OSError as exc:
        raise ValueError(f"could not read {INVENTORY_FILENAME}: {exc}") from exc

    digest = hashlib.sha256(raw_bytes).hexdigest()
    if digest != INVENTORY_SHA256:
        raise ValueError(
            f"{INVENTORY_FILENAME} SHA-256 mismatch: expected {INVENTORY_SHA256}, got {digest}"
        )

    text = raw_bytes.decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(text, newline=""))
    required = {"id", "LocationId", "ProductId", "Quantity", "ExpirationDate"}
    if not reader.fieldnames or not required.issubset(set(reader.fieldnames)):
        raise ValueError(f"{INVENTORY_FILENAME} missing required columns")

    sku_lots: list[tuple[str, int, datetime]] = []
    for row in reader:
        if (row.get("LocationId") or "").strip() != WAREHOUSE_ID:
            continue
        qty = _parse_quantity(row.get("Quantity", ""))
        if qty == 0:
            continue
        lot_sku = (row.get("ProductId") or "").strip()
        if lot_sku != sku:
            continue
        lot_id = (row.get("id") or "").strip()
        if not lot_id:
            raise ValueError("missing lot id in positive inventory row")
        expiry_dt = _parse_expiration(row.get("ExpirationDate", ""))
        sku_lots.append((lot_id, qty, expiry_dt))

    if not sku_lots:
        raise ValueError(f"unknown SKU or no positive inventory in {WAREHOUSE_ID}: {sku!r}")

    strict_lots = sorted(
        (lot for lot in sku_lots if lot[2].date() > cutoff_day),
        key=lambda lot: (lot[2].date(), lot[0]),
    )
    inclusive_lots = sorted(
        (lot for lot in sku_lots if lot[2].date() >= cutoff_day),
        key=lambda lot: (lot[2].date(), lot[0]),
    )

    drop_times = sorted(
        {
            lot[2].time()
            for lot in sku_lots
            if lot[2].date() == cutoff_day and lot[2].time() > time(0, 0, 0)
        }
    )
    starts = [time(0, 0, 0), *drop_times]
    windows: list[dict[str, object]] = []
    for start_clock in starts:
        threshold_ts = datetime.combine(cutoff_day, start_clock)
        eligible = sorted(
            (lot for lot in sku_lots if lot[2] > threshold_ts),
            key=lambda lot: (lot[2], lot[0]),
        )
        summary = _summarize(eligible)
        windows.append(
            {
                "start": start_clock.strftime("%H:%M:%S"),
                "first_id": summary["first_id"],
                "first_quantity": summary["first_quantity"],
                "total": summary["total"],
            }
        )

    return {
        "sku": sku,
        "ship_by": ship_date.isoformat(),
        "inventory_sha256": digest,
        "strict": _summarize(strict_lots),
        "inclusive": _summarize(inclusive_lots),
        "windows": windows,
    }
