"""Post-booking lot-hold rescue assessment using rushproof.baseline.allocate.

Pure Python standard library only. Never mutates caller inputs.
"""

from __future__ import annotations

from datetime import date
from typing import Any

from rushproof.baseline import allocate

TARGET_SKU = "PART001"
VALID_POLICIES = ("strict", "inclusive")
STRICT_MIN_SHELF_LIFE_DAYS = 21
INCLUSIVE_MIN_SHELF_LIFE_DAYS = 20  # expires_on > ship_by + 20 <=> expires_on >= ship_by + 21


def _is_nonneg_int(value: Any) -> bool:
    return type(value) is int and value >= 0


def _is_pos_int(value: Any) -> bool:
    return type(value) is int and value > 0


def _validate_iso_date(value: Any, field: str) -> str:
    if type(value) is not str or len(value) != 10:
        raise ValueError(f"{field}: expected ISO YYYY-MM-DD string, got {value!r}")
    try:
        if date.fromisoformat(value).isoformat() != value:
            raise ValueError("Use YYYY-MM-DD")
    except ValueError as exc:
        raise ValueError(f"{field}: invalid ISO date {value!r}") from exc
    return value


def _validate_orders(orders: Any) -> list[dict[str, Any]]:
    if not isinstance(orders, list) or not orders:
        raise ValueError("orders must be a non-empty list")
    seen_ids: set[str] = set()
    clean: list[dict[str, Any]] = []
    for idx, raw in enumerate(orders):
        if not isinstance(raw, dict):
            raise ValueError(f"orders[{idx}] must be a dict")
        oid = raw.get("id")
        if type(oid) is not str or not oid or oid != oid.strip():
            raise ValueError(f"orders[{idx}].id must be a non-empty string")
        if oid in seen_ids:
            raise ValueError(f"Duplicate order id: {oid!r}")
        seen_ids.add(oid)
        ship_by = _validate_iso_date(raw.get("ship_by"), f"orders[{idx}].ship_by")
        booked = raw.get("booked")
        if type(booked) is not bool:
            raise ValueError(f"orders[{idx}].booked must be a bool")
        demand_raw = raw.get("demand")
        if not isinstance(demand_raw, dict) or not demand_raw:
            raise ValueError(f"orders[{idx}].demand must be a non-empty dict")
        demand: dict[str, int] = {}
        for sku, qty in demand_raw.items():
            if type(sku) is not str or not sku or sku != sku.strip():
                raise ValueError(f"orders[{idx}].demand has invalid SKU {sku!r}")
            if not _is_pos_int(qty):
                raise ValueError(f"orders[{idx}].demand[{sku!r}] must be a positive int")
            demand[sku] = qty
        clean.append({
            "id": oid,
            "ship_by": ship_by,
            "booked": booked,
            "demand": demand,
        })
    return clean


def _validate_lots(lots: Any) -> list[dict[str, Any]]:
    if not isinstance(lots, list):
        raise ValueError("lots must be a list")
    seen_ids: set[str] = set()
    clean: list[dict[str, Any]] = []
    for idx, raw in enumerate(lots):
        if not isinstance(raw, dict):
            raise ValueError(f"lots[{idx}] must be a dict")
        lid = raw.get("id")
        if type(lid) is not str or not lid or lid != lid.strip():
            raise ValueError(f"lots[{idx}].id must be a non-empty string")
        if lid in seen_ids:
            raise ValueError(f"Duplicate lot id: {lid!r}")
        seen_ids.add(lid)
        sku = raw.get("sku")
        if type(sku) is not str or not sku or sku != sku.strip():
            raise ValueError(f"lots[{idx}].sku must be a non-empty string")
        qty = raw.get("quantity")
        if not _is_pos_int(qty):
            raise ValueError(f"lots[{idx}].quantity must be a positive int")
        available_on = _validate_iso_date(raw.get("available_on"), f"lots[{idx}].available_on")
        expires_on = _validate_iso_date(raw.get("expires_on"), f"lots[{idx}].expires_on")
        clean.append({
            "id": lid,
            "sku": sku,
            "quantity": qty,
            "available_on": available_on,
            "expires_on": expires_on,
        })
    return clean


def _unique_hypothetical_id(existing_ids: set[str]) -> str:
    base = f"hypothetical:{TARGET_SKU}"
    if base not in existing_ids:
        return base
    suffix = 1
    while f"{base}:{suffix}" in existing_ids:
        suffix += 1
    return f"{base}:{suffix}"


def assess(
    orders: list[dict[str, Any]],
    lots: list[dict[str, Any]],
    *,
    held_id: str | None,
    target: int,
    eta: str,
    expiry: str,
    policy: str,
) -> dict[str, Any]:
    """Assess whether keeping all booked orders plus (target - booked) candidate additions
    is feasible at the PART001 unit lower bound after holding held_id.

    Returns:
        {
            "minimum_units": int,   # lower bound of hypothetical PART001 units needed
            "feasible": bool,       # True iff rushproof.baseline.allocate covers all selected orders
            "added_ids": list[str], # candidate unbooked order IDs chosen by (PART001 demand, queue order)
            "plan": list[dict],     # allocation lines when feasible else []
        }

    Use a single snapshot with already filtered stock. Bookings freeze order
    IDs, not their lot assignments. The count may include overdue orders.
    Supply ignores dispatch windows only for the lower bound. A successful
    replay at the bound certifies minimality for this target. Dates and
    receipt quantity remain hypothetical.

    Note: feasible=False proves only that this candidate witness failed under
    baseline FEFO allocation, not that no alternative selection exists.
    """
    if policy not in VALID_POLICIES:
        raise ValueError(f"Unsupported policy {policy!r}; expected one of {VALID_POLICIES}")
    eta_iso = _validate_iso_date(eta, "eta")
    expiry_iso = _validate_iso_date(expiry, "expiry")

    if expiry_iso <= eta_iso:
        raise ValueError("Hypothetical expiry must follow arrival")

    clean_orders = _validate_orders(orders)
    clean_lots = _validate_lots(lots)

    lot_ids = {lot["id"] for lot in clean_lots}
    if held_id is not None:
        if type(held_id) is not str or held_id not in lot_ids:
            raise ValueError(f"held_id must be None or an existing lot id, got {held_id!r}")

    booked_orders = [o for o in clean_orders if o["booked"]]
    unbooked_indexed = [(idx, o) for idx, o in enumerate(clean_orders) if not o["booked"]]

    if not _is_nonneg_int(target) or target < len(booked_orders) or target > len(clean_orders):
        raise ValueError(
            f"target must be an int in {len(booked_orders)}..{len(clean_orders)}, got {target!r}"
        )

    need_add = target - len(booked_orders)
    unbooked_indexed.sort(key=lambda pair: (pair[1]["demand"].get(TARGET_SKU, 0), pair[0]))
    added_orders = [o for _idx, o in unbooked_indexed[:need_add]]
    added_ids = [o["id"] for o in added_orders]

    selected_orders = booked_orders + added_orders
    remaining_lots = [lot for lot in clean_lots if lot["id"] != held_id]

    total_p1_demand = sum(o["demand"].get(TARGET_SKU, 0) for o in selected_orders)
    unheld_p1_supply = sum(
        lot["quantity"] for lot in remaining_lots if lot["sku"] == TARGET_SKU
    )
    minimum_units = max(0, total_p1_demand - unheld_p1_supply)

    sim_lots = remaining_lots
    if minimum_units > 0:
        sim_lots.append({
            "id": _unique_hypothetical_id(lot_ids),
            "sku": TARGET_SKU,
            "quantity": minimum_units,
            "available_on": eta_iso,
            "expires_on": expiry_iso,
        })

    as_of_iso = min(o["ship_by"] for o in selected_orders) if selected_orders else eta_iso
    min_shelf_life = (
        STRICT_MIN_SHELF_LIFE_DAYS if policy == "strict" else INCLUSIVE_MIN_SHELF_LIFE_DAYS
    )
    snapshot = {
        "as_of": as_of_iso,
        "min_shelf_life_days": min_shelf_life,
        "orders": [
            {"id": o["id"], "ship_by": o["ship_by"], "demand": dict(o["demand"])}
            for o in selected_orders
        ],
        "lots": sim_lots,
    }

    plan = allocate(snapshot)
    fulfilled_ids = {line["order_id"] for line in plan}
    feasible = len(fulfilled_ids) == len(selected_orders)

    return {
        "minimum_units": minimum_units,
        "feasible": feasible,
        "added_ids": added_ids,
        "plan": plan if feasible else [],
    }
