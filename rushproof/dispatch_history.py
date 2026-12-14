"""Offline historical route-transit summary on pinned SCO sales CSVs.

Conditional scope and limits:
- Reads ``salesOrders.csv``, ``salesOrderLines.csv``, ``salesShipments.csv``,
  and ``salesShipmentLines.csv`` once per call and verifies the SHA-256 digest
  of the raw bytes read against the pinned official dataset.
- Summarizes historical route transit from ``LOC-WARE-001`` to the target
  order's ``ShipTo`` for the same ``CustomerId`` through ``2026-12-11`` (end
  of day), counting each ``ShipmentId`` once and never using ``ETA``.
- Does not predict delivery success, confirm customer acceptance, reserve dock
  or carrier capacity, or release an order for dispatch
  (``booking_confirmed`` is always ``False``).
"""

from __future__ import annotations

import argparse
import csv
from datetime import date
from decimal import Decimal, InvalidOperation
import hashlib
import io
import json
from pathlib import Path
import sys

AS_OF_DATE = date(2026, 12, 11)
ORIGIN_ID = "LOC-WARE-001"

CSV_SHA256 = {
    "salesOrders.csv": "c69f348703a51cf5eddb7a8397734d513f77bf786a12e9806473c65badaad0f1",
    "salesOrderLines.csv": "3f3366b587f2eb19a53517fe208662f3e0b62023d812f618ec6ce438ece23496",
    "salesShipments.csv": "36029ccddf1173d4a2b91f51c79fbbd0cdad23180e7912ed8c4f27e4f24dc705",
    "salesShipmentLines.csv": "77244e2237fb9b971f25c6221fa4e8ae69796a2efd84e772ec76907fd8731c53",
}


def _read_pinned_csv(dataset_path: Path, filename: str) -> list[dict[str, str]]:
    csv_path = dataset_path / filename
    try:
        raw_bytes = csv_path.read_bytes()
    except OSError as exc:
        raise ValueError(f"could not read {filename}: {exc}") from exc
    digest = hashlib.sha256(raw_bytes).hexdigest()
    expected = CSV_SHA256[filename]
    if digest != expected:
        raise ValueError(f"{filename} SHA-256 mismatch: expected {expected}, got {digest}")
    text = raw_bytes.decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(text, newline=""))
    if not reader.fieldnames:
        raise ValueError(f"{filename} has no header")
    return list(reader)


def _parse_day(raw: str, label: str) -> date:
    text = (raw or "").strip()
    if len(text) < 10:
        raise ValueError(f"missing or invalid {label}: {raw!r}")
    day_str = text[:10]
    try:
        parsed = date.fromisoformat(day_str)
    except ValueError as exc:
        raise ValueError(f"invalid {label}: {raw!r}") from exc
    if parsed.isoformat() != day_str:
        raise ValueError(f"non-canonical {label}: {raw!r}")
    return parsed


def _parse_int_qty(raw: str, label: str) -> int:
    text = (raw or "").strip()
    try:
        dec = Decimal(text)
    except InvalidOperation as exc:
        raise ValueError(f"invalid {label}: {raw!r}") from exc
    if not dec.is_finite() or dec != dec.to_integral_value():
        raise ValueError(f"non-integer {label}: {raw!r}")
    qty = int(dec)
    if qty < 0:
        raise ValueError(f"negative {label}: {raw!r}")
    return qty


def _empty_bucket() -> dict[str, int]:
    return {
        "delivered": 0,
        "in_transit": 0,
        "within_requested": 0,
        "within_committed": 0,
        "overdue_open": 0,
    }


def _load_validated(dataset_dir: str | Path, order_id: str) -> dict[str, object]:
    if not isinstance(dataset_dir, (str, Path)):
        raise ValueError("dataset_dir must be a str or Path")
    if not isinstance(order_id, str) or not order_id or order_id.strip() != order_id:
        raise ValueError(f"invalid order_id: {order_id!r}")

    ds_path = Path(dataset_dir)
    orders_rows = _read_pinned_csv(ds_path, "salesOrders.csv")
    order_lines_rows = _read_pinned_csv(ds_path, "salesOrderLines.csv")
    shipments_rows = _read_pinned_csv(ds_path, "salesShipments.csv")
    shipment_lines_rows = _read_pinned_csv(ds_path, "salesShipmentLines.csv")

    matching_orders = [row for row in orders_rows if (row.get("ID") or "").strip() == order_id]
    if len(matching_orders) != 1:
        raise ValueError(f"order_id not found uniquely in salesOrders.csv: {order_id!r}")
    order = matching_orders[0]

    if (order.get("Status") or "").strip() != "Open":
        raise ValueError(f"order {order_id} is not Open")
    if (order.get("Type") or "").strip() != "Sales":
        raise ValueError(f"order {order_id} is not Sales")

    customer_id = (order.get("CustomerId") or "").strip()
    destination = (order.get("ShipTo") or "").strip()
    if not customer_id or not destination:
        raise ValueError(f"order {order_id} missing CustomerId or ShipTo")

    placed_date = _parse_day(order.get("PlacedDate", ""), "PlacedDate")
    request_ship = _parse_day(order.get("RequestShipDate", ""), "RequestShipDate")
    committed_ship = _parse_day(order.get("CommittedShipDate", ""), "CommittedShipDate")
    requested_delivery = _parse_day(order.get("RequestedDeliveryDate", ""), "RequestedDeliveryDate")
    committed_delivery = _parse_day(order.get("CommittedDeliveryDate", ""), "CommittedDeliveryDate")

    earliest_allowed = max(placed_date, AS_OF_DATE)
    if request_ship < earliest_allowed:
        raise ValueError(f"RequestShipDate {request_ship} is before {earliest_allowed}")
    if request_ship >= committed_ship:
        raise ValueError(f"RequestShipDate {request_ship} is not before CommittedShipDate {committed_ship}")
    if requested_delivery < request_ship or committed_delivery < request_ship:
        raise ValueError("delivery dates must not precede RequestShipDate")

    active_units_by_order: dict[str, int] = {}
    for row in order_lines_rows:
        if (row.get("Status") or "").strip() != "Active":
            continue
        oid = (row.get("OrderId") or "").strip()
        qty = _parse_int_qty(row.get("Quantity", ""), "salesOrderLines.Quantity")
        if oid and qty > 0:
            active_units_by_order[oid] = active_units_by_order.get(oid, 0) + qty

    baskets = active_units_by_order.get(order_id, 0)
    if baskets <= 0:
        raise ValueError(f"order {order_id} has no positive active order lines")

    units_by_shipment: dict[str, int] = {}
    orders_by_shipment: dict[str, set[str]] = {}
    shipments_by_order: dict[str, set[str]] = {}
    shipped_by_order: dict[str, int] = {}

    for row in shipment_lines_rows:
        sid = (row.get("ShipmentId") or "").strip()
        oid = (row.get("OrderId") or "").strip()
        qty = _parse_int_qty(row.get("Quantity", ""), "salesShipmentLines.Quantity")
        if qty > 0:
            if sid:
                units_by_shipment[sid] = units_by_shipment.get(sid, 0) + qty
                if oid:
                    orders_by_shipment.setdefault(sid, set()).add(oid)
            if oid:
                shipped_by_order[oid] = shipped_by_order.get(oid, 0) + qty
                if sid:
                    shipments_by_order.setdefault(oid, set()).add(sid)

    if shipped_by_order.get(order_id, 0) > 0:
        raise ValueError(
            f"order {order_id} already has positive shipped quantity ({shipped_by_order[order_id]})"
        )

    return {
        "order_id": order_id,
        "customer_id": customer_id,
        "destination": destination,
        "request_ship": request_ship,
        "committed_ship": committed_ship,
        "requested_delivery": requested_delivery,
        "baskets": baskets,
        "requested_days": (requested_delivery - request_ship).days,
        "committed_days": (committed_delivery - request_ship).days,
        "shipments_rows": shipments_rows,
        "active_units_by_order": active_units_by_order,
        "units_by_shipment": units_by_shipment,
        "orders_by_shipment": orders_by_shipment,
        "shipments_by_order": shipments_by_order,
    }


def _iter_route_shipments(ctx: dict[str, object]):
    customer_id = ctx["customer_id"]
    destination = ctx["destination"]
    units_by_shipment = ctx["units_by_shipment"]
    seen: set[str] = set()
    for row in ctx["shipments_rows"]:
        sid = (row.get("ID") or "").strip()
        if not sid or sid in seen:
            continue
        if (row.get("OriginId") or "").strip() != ORIGIN_ID:
            continue
        if (row.get("DestinationId") or "").strip() != destination:
            continue
        if (row.get("CustomerId") or "").strip() != customer_id:
            continue
        total_units = units_by_shipment.get(sid, 0)
        if total_units <= 0:
            continue
        ship_raw = (row.get("ShipDate") or "").strip()
        if not ship_raw:
            continue
        ship_day = _parse_day(ship_raw, "ShipDate")
        if ship_day > AS_OF_DATE:
            continue
        status = (row.get("Status") or "").strip()
        delivery_raw = (row.get("DeliveryDate") or "").strip()
        delivery_day = None
        if status == "Delivered" and delivery_raw:
            delivery_day = _parse_day(delivery_raw, "DeliveryDate")
            if delivery_day > AS_OF_DATE:
                continue
        elif not (status == "Shipped" and not delivery_raw):
            continue
        seen.add(sid)
        yield sid, total_units, ship_day, status, delivery_day


def history(dataset_dir: str | Path, order_id: str) -> dict[str, object]:
    """Summarize historical route transit through 2026-12-11 for an eligible Open Sales order."""
    ctx = _load_validated(dataset_dir, order_id)
    baskets = ctx["baskets"]
    requested_days = ctx["requested_days"]
    committed_days = ctx["committed_days"]

    all_sizes = _empty_bucket()
    same_size = _empty_bucket()

    for _sid, total_units, ship_day, status, delivery_day in _iter_route_shipments(ctx):
        buckets = [all_sizes]
        if total_units == baskets:
            buckets.append(same_size)

        if status == "Delivered" and delivery_day is not None:
            transit_days = (delivery_day - ship_day).days
            for b in buckets:
                b["delivered"] += 1
                if transit_days <= requested_days:
                    b["within_requested"] += 1
                if transit_days <= committed_days:
                    b["within_committed"] += 1
        elif status == "Shipped" and delivery_day is None:
            open_days = (AS_OF_DATE - ship_day).days
            for b in buckets:
                b["in_transit"] += 1
                if open_days > requested_days:
                    b["overdue_open"] += 1

    return {
        "order_id": ctx["order_id"],
        "customer_id": ctx["customer_id"],
        "destination": ctx["destination"],
        "request_ship": ctx["request_ship"].isoformat(),
        "baskets": baskets,
        "requested_days": requested_days,
        "committed_days": committed_days,
        "all_sizes": all_sizes,
        "same_size": same_size,
        "booking_confirmed": False,
    }


def _cohort_window(
    matched: list[tuple[date, str, date | None]], days: int
) -> dict[str, int]:
    excluded_recent = 0
    in_time = 0
    late_observed = 0
    open_past_window = 0
    for ship_day, status, delivery_day in matched:
        age = (AS_OF_DATE - ship_day).days
        if age <= days:
            excluded_recent += 1
            continue
        if status == "Delivered" and delivery_day is not None:
            if (delivery_day - ship_day).days <= days:
                in_time += 1
            else:
                late_observed += 1
        elif status == "Shipped" and delivery_day is None:
            open_past_window += 1
    return {
        "days": days,
        "excluded_recent": excluded_recent,
        "in_time": in_time,
        "late_observed": late_observed,
        "open_past_window": open_past_window,
    }


def _matched_shipments(ctx: dict[str, object]) -> list[tuple[date, str, date | None]]:
    baskets = ctx["baskets"]
    active_units_by_order = ctx["active_units_by_order"]
    orders_by_shipment = ctx["orders_by_shipment"]
    shipments_by_order = ctx["shipments_by_order"]

    matched: list[tuple[date, str, date | None]] = []
    for sid, total_units, ship_day, status, delivery_day in _iter_route_shipments(ctx):
        if total_units != baskets:
            continue
        order_ids = orders_by_shipment.get(sid, set())
        if len(order_ids) != 1:
            continue
        hist_oid = next(iter(order_ids))
        if shipments_by_order.get(hist_oid) != {sid}:
            continue
        if active_units_by_order.get(hist_oid, 0) != baskets:
            continue
        matched.append((ship_day, status, delivery_day))
    return matched


def matched_history(dataset_dir: str | Path, order_id: str) -> dict[str, object]:
    """Mature whole-order single-shipment cohort history through 2026-12-11 (descriptive only)."""
    ctx = _load_validated(dataset_dir, order_id)
    matched = _matched_shipments(ctx)
    return {
        "order_id": ctx["order_id"],
        "booking_confirmed": False,
        "requested": _cohort_window(matched, ctx["requested_days"]),
        "committed": _cohort_window(matched, ctx["committed_days"]),
    }


def paired_window(dataset_dir: str | Path, order_id: str) -> dict[str, object]:
    """Compare original vs earlier ship dates for the same requested delivery on one mature cohort."""
    ctx = _load_validated(dataset_dir, order_id)
    original_ship: date = ctx["committed_ship"]
    earlier_ship: date = ctx["request_ship"]
    requested_delivery: date = ctx["requested_delivery"]
    original_days = (requested_delivery - original_ship).days
    earlier_days = (requested_delivery - earlier_ship).days

    total = 0
    within_original = 0
    within_earlier = 0
    later = 0
    open_count = 0

    for ship_day, status, delivery_day in _matched_shipments(ctx):
        if (AS_OF_DATE - ship_day).days <= earlier_days:
            continue
        total += 1
        if status == "Delivered" and delivery_day is not None:
            transit_days = (delivery_day - ship_day).days
            if original_days >= 0 and transit_days <= original_days:
                within_original += 1
            if transit_days <= earlier_days:
                within_earlier += 1
            else:
                later += 1
        elif status == "Shipped" and delivery_day is None:
            open_count += 1

    return {
        "order_id": ctx["order_id"],
        "baskets": ctx["baskets"],
        "as_of": AS_OF_DATE.isoformat(),
        "original_ship": original_ship.isoformat(),
        "earlier_ship": earlier_ship.isoformat(),
        "requested_delivery": requested_delivery.isoformat(),
        "original_days": original_days,
        "earlier_days": earlier_days,
        "total": total,
        "within_original": within_original,
        "within_earlier": within_earlier,
        "later": later,
        "open": open_count,
        "booking_confirmed": False,
    }


def _window_phrase(days: int) -> str:
    if days < 0:
        return "after delivery date"
    if days == 0:
        return "same day"
    if days == 1:
        return "1 day"
    return f"{days} days"


def format_paired_window(result: dict[str, object]) -> str:
    """Render a short, plain-English ASCII descriptive receipt without authorizing dispatch."""
    short_id = str(result["order_id"])[:8]
    baskets = int(result["baskets"])
    unit_word = "basket" if baskets == 1 else "baskets"
    orig_days = int(result["original_days"])
    early_days = int(result["earlier_days"])
    orig_phrase = _window_phrase(orig_days)
    early_phrase = _window_phrase(early_days)
    cal_days = "1 calendar day" if early_days == 1 else f"{early_days} calendar days"
    req_delivery = result["requested_delivery"]
    total = int(result["total"])

    lines = [
        f"Hold {short_id}. Confirm customer acceptance, dock, carrier, and lot expiry.",
    ]
    if total == 0:
        lines.append(f"Original ship {result['original_ship']} ({orig_phrase}) due {req_delivery}: no data")
        lines.append(f"Earlier ship {result['earlier_ship']} ({early_phrase}) due {req_delivery}: no data")
        lines.append("No past shipments match this sample.")
    else:
        w_orig = int(result["within_original"])
        w_early = int(result["within_earlier"])
        lines.append(f"Original ship {result['original_ship']} ({orig_phrase}) due {req_delivery}: {w_orig}/{total}")
        lines.append(f"Earlier ship {result['earlier_ship']} ({early_phrase}) due {req_delivery}: {w_early}/{total}")
        if w_early == w_orig:
            lines.append(f"No extra fits in history. Longer: {result['later']}. In transit: {result['open']}.")
        else:
            lines.append(f"Longer than earlier window: {result['later']}. Still in transit: {result['open']}.")
    lines.append(f"History to {result['as_of']}, not a forecast. Same customer, route, {baskets} {unit_word}.")
    lines.append("Both rows count past trips that fit, using the same shipments. Do not add.")
    lines.append(f"All left over {cal_days} before cutoff. SKUs may differ.")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python3 -m rushproof.dispatch_history",
        description="Compare original vs earlier ship dates on mature historical route shipments.",
    )
    parser.add_argument("dataset_dir", help="Path to the official SCO CSV folder.")
    parser.add_argument("order_id", help="Full Open Sales order ID.")
    parser.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON instead of text.")
    args = parser.parse_args(argv)
    try:
        result = paired_window(args.dataset_dir, args.order_id)
    except ValueError as exc:
        print(f"dispatch_history: {exc}", file=sys.stderr)
        return 1
    if args.as_json:
        sys.stdout.write(json.dumps(result, indent=2, sort_keys=True) + "\n")
    else:
        sys.stdout.write(format_paired_window(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
