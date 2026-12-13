"""Deterministic in-memory replay of dock-availability lot parity.

Public API:
  replay(packet, lead_id) -> (before, after)

Always enforces the immutable PACKET_SHA256 pin and structural presence of the
primary and secondary hypotheses (no caller override). Replays (before, after)
allocation line lists in memory without disk I/O or saved-plan lookups:
  - before: shortage-priority FEFO (locks protected orders, prior-day prefix
    < available_on, and all non-secondary SKUs on paired orders; runs FEFO on
    remaining secondary-SKU paired demand, then shortage-priority FEFO on
    eligible non-paired orders >= available_on).
  - after: preserves the exact same final order IDs, prefix, protected lots,
    non-secondary SKU lines, and exact total consumption of EVERY lot as before,
    while minimizing the number of original paired orders whose lot changes.
    Zero secondary-lot usage is a legitimate tie (returns before); any other
    impossible state raises ValueError explicitly.

Simulation only. No disk I/O, no dependency on qa or dock_receipt.
"""

from __future__ import annotations

from collections import Counter
from datetime import date, timedelta

from rushproof.baseline import allocate
from rushproof.dock_window import dock_window
from rushproof.recovery import residual_snapshot
from rushproof.triage import json_sha256

__all__ = ["PACKET_SHA256", "PRIMARY_LEAD", "packet_sha256", "lead_available_on", "replay"]

PACKET_SHA256 = "0ac537961a8732176603d207bd43d01bba42c704e9f34bf6cc5cbc343c830e90"
PRIMARY_LEAD = "a91f55ee"
_REQUIRED_PACKET_KEYS = frozenset(
    {"baskets", "leads", "paired", "primary", "protected", "secondary", "snapshot"}
)
_PRIMARY_KEYS = frozenset({"id", "sku", "quantity", "available_on", "expires_on"})
_SECONDARY_KEYS = frozenset({"id", "sku", "quantity", "expires_on"})


def packet_sha256(packet: dict) -> str:
    """Return canonical compact sorted JSON SHA-256 of packet."""
    if not isinstance(packet, dict):
        raise ValueError("packet must be a dict")
    try:
        return json_sha256(packet)
    except (TypeError, ValueError, RecursionError) as exc:
        raise ValueError("packet is not canonical JSON") from exc


def _as_iso_date(value: str, field: str) -> date:
    if not isinstance(value, str):
        raise ValueError(f"{field}: expected ISO date string, got {value!r}")
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError(f"{field}: invalid ISO date {value!r}") from exc


def _positive_int(value, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{field}: expected positive int, got {value!r}")
    return value


def _validate_structure(packet: dict, *, require_primary_lead: bool) -> None:
    if not isinstance(packet, dict) or set(packet.keys()) != _REQUIRED_PACKET_KEYS:
        raise ValueError("packet must be a dict with exactly the seven required keys")
    pr = packet["primary"]
    sec = packet["secondary"]
    leads = packet["leads"]
    if not isinstance(pr, dict) or set(pr.keys()) != _PRIMARY_KEYS:
        raise ValueError("primary hypothesis must have id, sku, quantity, available_on, expires_on")
    if not isinstance(sec, dict) or set(sec.keys()) != _SECONDARY_KEYS:
        raise ValueError("secondary hypothesis must have id, sku, quantity, expires_on (no available_on)")
    _positive_int(pr["quantity"], "primary.quantity")
    _positive_int(sec["quantity"], "secondary.quantity")
    _as_iso_date(pr["available_on"], "primary.available_on")
    _as_iso_date(pr["expires_on"], "primary.expires_on")
    _as_iso_date(sec["expires_on"], "secondary.expires_on")
    if not isinstance(leads, dict):
        raise ValueError("packet.leads must be a dict")
    if require_primary_lead:
        plink = leads.get(PRIMARY_LEAD)
        if not isinstance(plink, dict):
            raise ValueError(f"missing primary lead {PRIMARY_LEAD!r}")
        if plink.get("sku") != pr["sku"] or plink.get("quantity") != pr["quantity"]:
            raise ValueError(f"primary lead {PRIMARY_LEAD!r} does not match primary hypothesis")


def lead_available_on(packet: dict, lead_id: str) -> str:
    """Compute dock-adjusted availability date: max(eta, committed) + 2 days."""
    leads = packet.get("leads")
    if not isinstance(leads, dict) or not isinstance(lead_id, str) or lead_id not in leads:
        raise ValueError(f"unknown lead_id: {lead_id!r}")
    lead = leads[lead_id]
    sec_sku = packet["secondary"]["sku"]
    if lead.get("sku") != sec_sku:
        raise ValueError(
            f"lead {lead_id!r} has sku {lead.get('sku')!r}, expected secondary sku {sec_sku!r}"
        )
    eta = _as_iso_date(lead["eta"], f"lead[{lead_id}].eta")
    committed = _as_iso_date(lead["committed"], f"lead[{lead_id}].committed")
    return (max(eta, committed) + timedelta(days=2)).isoformat()


def _canonical_lines(lines: list[dict]) -> list[dict]:
    return [
        {"order_id": row["order_id"], "lot_id": row["lot_id"], "quantity": int(row["quantity"])}
        for row in sorted(lines, key=lambda r: (r["order_id"], r["lot_id"]))
    ]


def _lot_totals(lines: list[dict]) -> Counter:
    totals: Counter = Counter()
    for row in lines:
        totals[row["lot_id"]] += int(row["quantity"])
    return totals


def _build_full_snapshot(packet: dict, available_on: str) -> dict:
    snap = packet["snapshot"]
    sec_lot = dict(packet["secondary"])
    sec_lot["available_on"] = available_on
    return {
        "as_of": snap["as_of"],
        "min_shelf_life_days": snap["min_shelf_life_days"],
        "risk_through": snap["risk_through"],
        "orders": list(snap["orders"]),
        "lots": list(snap["lots"]) + [dict(packet["primary"]), sec_lot],
    }


def _compute_before(
    full_snap: dict,
    paired: list[dict],
    locked_ids: set[str],
    paired_ids: set[str],
    due: dict[str, str],
    available_on: str,
    primary_sku: str,
    sec_sku: str,
) -> list[dict]:
    pin = [dict(row) for row in paired if row["order_id"] in locked_ids]
    lot_sku = {lot["id"]: lot["sku"] for lot in full_snap["lots"]}
    other_sku = [
        dict(row)
        for row in paired
        if row["order_id"] not in locked_ids and lot_sku[row["lot_id"]] != sec_sku
    ]
    kept = pin + other_sku

    unlocked_paired = paired_ids - locked_ids
    rest = residual_snapshot(full_snap, pin, unlocked_paired)
    partial = {
        **rest,
        "lots": [lot for lot in rest["lots"] if lot["sku"] == sec_sku],
        "orders": [
            {**o, "demand": {sec_sku: o["demand"][sec_sku]}}
            for o in rest["orders"]
            if sec_sku in o["demand"]
        ],
    }
    if partial["orders"]:
        kept = kept + allocate(partial, priority_sku=primary_sku)

    eligible_extra_ids = {
        oid for oid, ship_by in due.items() if oid not in paired_ids and ship_by >= available_on
    }
    rs = residual_snapshot(full_snap, kept, eligible_extra_ids)
    extra = allocate(rs, priority_sku=sec_sku)
    return kept + extra


def _compute_after(
    full_snap: dict,
    paired: list[dict],
    before: list[dict],
    locked_ids: set[str],
    paired_ids: set[str],
    due: dict[str, str],
    orders_by_id: dict[str, dict],
    available_on: str,
    sec_lot_id: str,
    sec_sku: str,
    sec_exp: str,
) -> list[dict]:
    before_totals = _lot_totals(before)
    target_sec_usage = before_totals.get(sec_lot_id, 0)
    # Zero secondary-lot consumption is a legitimate tie (no gain possible).
    if target_sec_usage == 0:
        return list(before)

    lot_sku = {lot["id"]: lot["sku"] for lot in full_snap["lots"]}
    lots_by_id = {lot["id"]: lot for lot in full_snap["lots"]}
    avail_d = _as_iso_date(available_on, "available_on")
    exp_d = _as_iso_date(sec_exp, "secondary.expires_on")
    msl = full_snap["min_shelf_life_days"]

    def sec_eligible(ship_by_str: str) -> bool:
        d = _as_iso_date(ship_by_str, "ship_by")
        return avail_d <= d and (exp_d - d).days > msl

    extra_ids = sorted({row["order_id"] for row in before} - paired_ids)

    base_lines = [
        dict(row)
        for row in paired
        if row["order_id"] in locked_ids or lot_sku[row["lot_id"]] != sec_sku
    ]
    extra_non_sec = [
        dict(row)
        for row in before
        if row["order_id"] not in paired_ids and lot_sku[row["lot_id"]] != sec_sku
    ]

    direct_extra_lines: list[dict] = []
    remaining_extra_sec: dict[str, int] = {}
    sec_remaining_target = target_sec_usage
    for oid in extra_ids:
        need = orders_by_id[oid]["demand"].get(sec_sku, 0)
        if need <= 0:
            continue
        if sec_eligible(due[oid]) and sec_remaining_target > 0:
            take = min(need, sec_remaining_target)
            direct_extra_lines.append({"order_id": oid, "lot_id": sec_lot_id, "quantity": take})
            sec_remaining_target -= take
            if need > take:
                remaining_extra_sec[oid] = need - take
        else:
            remaining_extra_sec[oid] = need

    unlocked_paired_sec_by_order: dict[str, list[dict]] = {}
    for row in paired:
        oid = row["order_id"]
        if oid not in locked_ids and lot_sku[row["lot_id"]] == sec_sku:
            unlocked_paired_sec_by_order.setdefault(oid, []).append(dict(row))

    donors_input = []
    for oid, rows in sorted(unlocked_paired_sec_by_order.items()):
        if sec_eligible(due[oid]):
            qty = sum(int(r["quantity"]) for r in rows)
            donors_input.append([oid, due[oid], qty])

    swapped_qty_by_order: dict[str, int] = {}
    if sec_remaining_target > 0:
        sentinel_day = (avail_d - timedelta(days=1)).isoformat()
        dw = dock_window(
            donors_input,
            [["__parity_need__", sentinel_day, sec_remaining_target]],
            available_on,
            sec_exp,
            target_sec_usage,
            msl,
        )["planned"]
        if not dw["feasible"]:
            raise ValueError(f"infeasible parity donor witness: {dw.get('reason')}")
        for did, _, take, _ in dw["swaps"]:
            swapped_qty_by_order[did] = int(take)

    unlocked_paired_sec_after: list[dict] = []
    for oid, rows in sorted(unlocked_paired_sec_by_order.items()):
        move = swapped_qty_by_order.get(oid, 0)
        if move == 0:
            unlocked_paired_sec_after.extend(rows)
            continue
        unlocked_paired_sec_after.append(
            {"order_id": oid, "lot_id": sec_lot_id, "quantity": move}
        )
        left_to_move = move
        for row in sorted(rows, key=lambda r: (lots_by_id[r["lot_id"]]["expires_on"], r["lot_id"])):
            q = int(row["quantity"])
            if left_to_move >= q:
                left_to_move -= q
            elif left_to_move > 0:
                unlocked_paired_sec_after.append(
                    {"order_id": oid, "lot_id": row["lot_id"], "quantity": q - left_to_move}
                )
                left_to_move = 0
            else:
                unlocked_paired_sec_after.append(row)
        if left_to_move != 0:
            raise ValueError(f"donor {oid} could not release {move} units of {sec_sku}")

    partial_after = base_lines + extra_non_sec + direct_extra_lines + unlocked_paired_sec_after

    if remaining_extra_sec:
        used_so_far = _lot_totals(partial_after)
        rem_lots = []
        for lid, target_qty in sorted(before_totals.items()):
            if lot_sku[lid] != sec_sku:
                continue
            rem = target_qty - used_so_far.get(lid, 0)
            if rem < 0:
                raise ValueError(f"lot {lid} overdrawn by {-rem} units during parity reconstruction")
            if rem > 0:
                lot_copy = dict(lots_by_id[lid])
                lot_copy["quantity"] = rem
                rem_lots.append(lot_copy)
        rem_orders = [
            {**orders_by_id[oid], "demand": {sec_sku: qty}}
            for oid, qty in sorted(remaining_extra_sec.items())
        ]
        rem_snap = {
            "as_of": full_snap["as_of"],
            "min_shelf_life_days": msl,
            "risk_through": full_snap["risk_through"],
            "orders": rem_orders,
            "lots": rem_lots,
        }
        rem_alloc = allocate(rem_snap, priority_sku=sec_sku)
        if {r["order_id"] for r in rem_alloc} != set(remaining_extra_sec):
            raise ValueError("incomplete extra secondary-SKU allocation under exact lot budgets")
        after = partial_after + rem_alloc
    else:
        after = partial_after

    if _lot_totals(after) != before_totals:
        raise ValueError("reconstructed after plan lot totals diverge from before")
    return after


def _replay_unchecked(packet: dict, lead_id: str) -> tuple[list[dict], list[dict]]:
    """Internal helper for synthetic unit tests (bypasses PACKET_SHA256 pin only)."""
    _validate_structure(packet, require_primary_lead=False)
    available_on = lead_available_on(packet, lead_id)
    full_snap = _build_full_snapshot(packet, available_on)

    paired = packet["paired"]
    paired_ids = {row["order_id"] for row in paired}
    prot_ids = set(packet["protected"])
    orders_by_id = {o["id"]: o for o in full_snap["orders"]}
    due = {o["id"]: o["ship_by"] for o in full_snap["orders"]}
    locked_ids = prot_ids | {oid for oid in paired_ids if due[oid] < available_on}

    primary_sku = packet["primary"]["sku"]
    sec_sku = packet["secondary"]["sku"]
    sec_lot_id = packet["secondary"]["id"]
    sec_exp = packet["secondary"]["expires_on"]

    before = _compute_before(
        full_snap, paired, locked_ids, paired_ids, due, available_on, primary_sku, sec_sku
    )
    after = _compute_after(
        full_snap,
        paired,
        before,
        locked_ids,
        paired_ids,
        due,
        orders_by_id,
        available_on,
        sec_lot_id,
        sec_sku,
        sec_exp,
    )
    return _canonical_lines(before), _canonical_lines(after)


def replay(packet: dict, lead_id: str) -> tuple[list[dict], list[dict]]:
    """Replay (before, after) allocation line lists for one secondary lead_id.

    Always enforces the immutable PACKET_SHA256 pin and presence of primary lead.
    """
    _validate_structure(packet, require_primary_lead=True)
    if packet_sha256(packet) != PACKET_SHA256:
        raise ValueError("packet does not match immutable PACKET_SHA256 pin")
    return _replay_unchecked(packet, lead_id)
