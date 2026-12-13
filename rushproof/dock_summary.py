"""Derive the pinned operator/dock-example.json summary from verified dock exports.

Public API:
  derive_summary(packet: dict, fefo_ids: set[str], exports: list[dict]) -> dict

Pure standard library, in-memory only, no disk I/O, no scripts import.
Verifies every export with rushproof.dock_receipt.verify_receipt, rejects
omitted/duplicate/swapped leads, inconsistent same-day exports, tampered
claims, and any missed FEFO order whose ship_by is not strictly before
available_on.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date

from rushproof.dock_receipt import PACKET_SHA256, verify_receipt
from rushproof.triage import json_sha256

__all__ = ["FEFO_IDS_SHA256", "SUMMARY_SHA256", "derive_summary"]

FEFO_IDS_SHA256 = "8d95688cc402c8341e6220f40b4051f4c3c56a3217f236b2cbd347726bc471c7"
SUMMARY_SHA256 = "1effac03ac6ecf742d72ee4e861414ab814640b28c9814087790845e8df222a9"
_EXPORT_KEYS = frozenset({"after", "before", "receipt"})


def _as_iso_date(value: object, label: str) -> date:
    if not isinstance(value, str) or len(value) != 10:
        raise ValueError(f"{label} must be an ISO YYYY-MM-DD date string")
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError(f"{label} is not a valid calendar date: {value!r}") from exc


def _nonneg_int(value: object, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{label} must be a non-negative integer")
    return value


def _by_order(lines: list[dict]) -> dict[str, list[tuple[str, int]]]:
    if not isinstance(lines, list):
        raise ValueError("allocation lines must be a list")
    out: dict[str, list[tuple[str, int]]] = defaultdict(list)
    for row in lines:
        if not isinstance(row, dict):
            raise ValueError("allocation line must be a dict")
        oid = row.get("order_id")
        lid = row.get("lot_id")
        if not isinstance(oid, str) or not oid or not isinstance(lid, str) or not lid:
            raise ValueError("allocation line has invalid order_id or lot_id")
        out[oid].append((lid, _nonneg_int(row.get("quantity"), "quantity")))
    return {oid: sorted(rows) for oid, rows in out.items()}


def _short_sorted(order_ids: set[str] | frozenset[str] | list[str], due: dict[str, date]) -> list[str]:
    if not isinstance(order_ids, (set, frozenset, list)):
        raise ValueError("order_ids must be a set or list")
    ids = list(order_ids)
    if len(set(ids)) != len(ids):
        raise ValueError("duplicate order ID in list")
    for oid in ids:
        if not isinstance(oid, str) or oid not in due:
            raise ValueError(f"unknown order ID {oid!r}")
    ordered = sorted(ids, key=lambda oid: (due[oid], oid))
    shorts = [oid[:8] for oid in ordered]
    if len(set(shorts)) != len(shorts):
        raise ValueError("short order ID collision")
    return shorts


def _derive_summary_with_verifier(
    packet: dict,
    fefo_ids: set[str],
    exports: list[dict],
    verifier,
    *,
    check_packet_pin: bool,
    check_fefo_pin: bool,
) -> dict:
    if not isinstance(packet, dict):
        raise ValueError("packet must be a dict")
    if check_packet_pin and json_sha256(packet) != PACKET_SHA256:
        raise ValueError("packet does not match immutable PACKET_SHA256 pin")
    if not isinstance(fefo_ids, (set, frozenset)) or not fefo_ids:
        raise ValueError("fefo_ids must be a non-empty set of order IDs")
    if not all(isinstance(oid, str) and oid for oid in fefo_ids):
        raise ValueError("fefo_ids must contain non-empty strings")
    if check_fefo_pin and json_sha256(sorted(fefo_ids)) != FEFO_IDS_SHA256:
        raise ValueError("fefo_ids does not match immutable FEFO_IDS_SHA256 pin")
    if not isinstance(exports, list) or not exports:
        raise ValueError("exports must be a non-empty list")

    snap = packet["snapshot"]
    orders_by_id = {o["id"]: o for o in snap["orders"]}
    due = {oid: _as_iso_date(o.get("ship_by"), f"order[{oid}].ship_by") for oid, o in orders_by_id.items()}
    unknown_fefo = set(fefo_ids) - set(orders_by_id)
    if unknown_fefo:
        raise ValueError(f"fefo_ids contains unknown orders: {sorted(unknown_fefo)[:3]}")

    sec_sku = packet["secondary"]["sku"]
    expected_leads = {
        lid for lid, meta in packet["leads"].items() if isinstance(meta, dict) and meta.get("sku") == sec_sku
    }
    if not expected_leads:
        raise ValueError("packet contains no secondary leads")

    paired_ids = {row["order_id"] for row in packet["paired"]}
    lost_fefo_ids = set(fefo_ids) - paired_ids

    seen_leads: set[str] = set()
    by_day: dict[str, dict] = {}

    for idx, item in enumerate(exports):
        if not isinstance(item, dict) or set(item.keys()) != _EXPORT_KEYS:
            raise ValueError(f"export[{idx}] must have exactly receipt, before and after")
        rec = item["receipt"]
        before = item["before"]
        after = item["after"]
        if not isinstance(rec, dict):
            raise ValueError(f"export[{idx}].receipt must be a dict")
        lead_id = rec.get("lead_id")
        if not isinstance(lead_id, str) or lead_id not in expected_leads:
            raise ValueError(f"export[{idx}] has invalid or non-secondary lead_id {lead_id!r}")
        if lead_id in seen_leads:
            raise ValueError(f"duplicate export for lead_id {lead_id!r}")
        seen_leads.add(lead_id)

        if not verifier(packet, lead_id, before, after, rec):
            raise ValueError(f"export for lead {lead_id!r} failed receipt verification")
        if rec.get("simulation_only") is not True or rec.get("release_allowed") is not False:
            raise ValueError(f"export for lead {lead_id!r} has invalid simulation flags")

        day = rec.get("available_on")
        day_date = _as_iso_date(day, f"lead {lead_id!r}.available_on")
        bm = _by_order(before)
        am = _by_order(after)
        after_ids = set(am)
        new_ids = after_ids - paired_ids
        new_diff = sum(1 for oid in new_ids if bm.get(oid) != am.get(oid))

        kept_full = {oid for oid in lost_fefo_ids if oid in after_ids}
        late_full = {oid for oid in lost_fefo_ids if oid not in after_ids}
        for oid in late_full:
            if not (due[oid] < day_date):
                raise ValueError(
                    f"lead {lead_id!r}: late FEFO order {oid} has ship_by {due[oid].isoformat()} not before {day}"
                )

        entry = {
            "after": _nonneg_int(rec.get("changed_after"), "changed_after"),
            "before": _nonneg_int(rec.get("changed_before"), "changed_before"),
            "changed": _short_sorted(rec.get("changed_after_ids"), due),
            "day": day,
            "kept": _short_sorted(kept_full, due),
            "late": _short_sorted(late_full, due),
            "new_diff": new_diff,
            "orders": _nonneg_int(rec.get("orders"), "orders"),
        }
        if day in by_day:
            if by_day[day] != entry:
                raise ValueError(f"inconsistent exports for availability day {day}")
        else:
            by_day[day] = entry

    if seen_leads != expected_leads:
        missing = sorted(expected_leads - seen_leads)
        raise ValueError(f"missing exports for secondary leads: {missing}")

    return {
        "days": [by_day[d] for d in sorted(by_day)],
        "original": len(paired_ids),
        "primary": dict(packet["primary"]),
        "release_allowed": False,
        "secondary": dict(packet["secondary"]),
        "simulation_only": True,
        "strict_days": _nonneg_int(snap.get("min_shelf_life_days"), "min_shelf_life_days"),
    }


def derive_summary(packet: dict, fefo_ids: set[str], exports: list[dict]) -> dict:
    """Derive the operator dock-example summary from the pinned packet, pinned FEFO cohort and verified exports."""
    return _derive_summary_with_verifier(
        packet,
        fefo_ids,
        exports,
        verify_receipt,
        check_packet_pin=True,
        check_fefo_pin=True,
    )
