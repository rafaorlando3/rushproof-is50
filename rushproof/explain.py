"""Auditable explanation of order swaps between baseline and candidate plans.

Owner: Grok (IS50-PROVA-R1). Standard library only.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any


def _as_date(value: Any, field: str) -> date:
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        return date.fromisoformat(value)
    raise ValueError(f"{field}: expected ISO date, got {value!r}")


def explain(snapshot: dict, baseline_plan: list, candidate_plan: list) -> dict:
    """Return gained/displaced order IDs and per-order shortages vs residual eligible stock.

    Gained: accepted in candidate but not baseline.
    Displaced: accepted in baseline but not candidate.
    Unattended: every order left unfilled by the candidate, including displaced ones.
    Shortages are computed from validated plans against stock left after the candidate, respecting
    available_on <= ship_by and expires_on > ship_by + min_shelf_life_days.
    """
    msl = int(snapshot["min_shelf_life_days"])
    shelf = timedelta(days=msl)

    orders = {o["id"]: o for o in snapshot["orders"]}
    lots = {lot["id"]: lot for lot in snapshot["lots"]}

    def accepted_ids(plan: list) -> set[str]:
        return {row["order_id"] for row in plan}

    base_accepted = accepted_ids(baseline_plan)
    cand_accepted = accepted_ids(candidate_plan)

    gained = sorted(cand_accepted - base_accepted)
    displaced = sorted(base_accepted - cand_accepted)

    # Residual after candidate plan
    remaining = {lid: lot["quantity"] for lid, lot in lots.items()}
    for row in candidate_plan:
        remaining[row["lot_id"]] -= row["quantity"]

    shortages = {}
    unattended = sorted(set(orders) - cand_accepted)

    for oid in unattended:
        order = orders[oid]
        ship_by = _as_date(order["ship_by"], f"order {oid}.ship_by")
        threshold = ship_by + shelf
        demand = order["demand"]
        short = {}
        for sku, need in demand.items():
            available = 0
            for lid, lot in lots.items():
                if lot["sku"] != sku:
                    continue
                avail_on = _as_date(lot["available_on"], f"lot {lid}.available_on")
                expires = _as_date(lot["expires_on"], f"lot {lid}.expires_on")
                if avail_on <= ship_by and expires > threshold:
                    available += remaining.get(lid, 0)
            if available < need:
                short[sku] = need - available
        if short:
            shortages[oid] = short

    return {
        "gained_order_ids": gained,
        "displaced_order_ids": displaced,
        "unattended_order_ids": unattended,
        "shortages": shortages,
    }
