"""Per-order lot swap between picking today and picking on the ship date (simulation only).

Standard library only, no I/O in trace().

trace(snapshot, policy, order_id) rebuilds two plans with rushproof.baseline.allocate, FEFO with
priority_sku='PART001' in both:

* today: every order with ship_by = as_of, order_priority = the original ship_by dates (full order),
* at_ship_date: the snapshot as given.

Both plans must pass rushproof.oracle.check_plan, each against its own snapshot. The answer is the net
delta, per SKU, from the today lines of order_id to its ship-date lines: 'remove' what was picked today
and is not kept, 'add' what goes in its place. 'days' is expires_on minus the original ship date. A removed
row with days <= the policy threshold had to leave (expiry obligation). A removed row with larger days
was still valid and moved for another reason (FEFO order on the later date). Reservation in a simulation,
never a write-off, a pick or a change to a reservation.

policy is exactly 'strict' (expires_on > ship_by + 21) or 'inclusive' (>= 21, i.e. > ship_by + 20). The
snapshot must state min_shelf_life_days = 21, dates as full YYYY-MM-DD strings, unique ids, every lot
already available at as_of (no receipt in the 'today' hypothesis). Anything else raises ValueError with
the reason: no rounding, no prefix matching, no fallback.
"""
from __future__ import annotations

import re
from collections import defaultdict
from datetime import date

from .baseline import allocate
from .oracle import check_plan

__all__ = ["trace"]

POLICIES = {"strict": 21, "inclusive": 20}
RULE_DAYS = 21
PRIORITY_SKU = "PART001"
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


def _day(value, field):
    if not isinstance(value, str) or not _DATE.fullmatch(value):
        raise ValueError(f"{field}: expected a full YYYY-MM-DD date string, got {value!r}")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ValueError(f"{field}: not a calendar date, got {value!r}") from None


def _hypothesis(snapshot, policy, order_id):
    if not isinstance(policy, str) or policy not in POLICIES:
        raise ValueError(f"policy must be exactly 'strict' or 'inclusive', got {policy!r}")
    if not isinstance(snapshot, dict):
        raise ValueError("snapshot must be a mapping")
    msl = snapshot.get("min_shelf_life_days")
    if type(msl) is not int or msl != RULE_DAYS:
        raise ValueError(f"snapshot min_shelf_life_days must be {RULE_DAYS}, got {msl!r}")
    as_of = _day(snapshot.get("as_of"), "as_of")
    if _day(snapshot.get("risk_through"), "risk_through") < as_of:
        raise ValueError("risk_through before as_of")
    orders, lots = snapshot.get("orders"), snapshot.get("lots")
    if not isinstance(orders, list) or not isinstance(lots, list):
        raise ValueError("snapshot orders and lots must be lists")
    ship, seen = {}, set()
    for n, o in enumerate(orders):
        if not isinstance(o, dict) or not isinstance(o.get("id"), str) or not o["id"].strip():
            raise ValueError(f"order {n}: id must be a nonblank string")
        if o["id"] in seen:
            raise ValueError(f"order id {o['id']!r} is ambiguous (appears twice)")
        seen.add(o["id"])
        demand = o.get("demand")
        if not isinstance(demand, dict) or any(not isinstance(k, str) or not k.strip() for k in demand):
            raise ValueError(f"order {n}: expected demand with nonblank SKUs")
        ship[o["id"]] = o.get("ship_by")
        if _day(o.get("ship_by"), f"order {o['id']}.ship_by") < as_of:
            raise ValueError(f"order {o['id']}: ship_by before as_of")
    info, seen = {}, set()
    for n, lot in enumerate(lots):
        if not isinstance(lot, dict) or not isinstance(lot.get("id"), str) or not lot["id"].strip():
            raise ValueError(f"lot {n}: id must be a nonblank string")
        if lot["id"] in seen:
            raise ValueError(f"lot id {lot['id']!r} is ambiguous (appears twice)")
        if not isinstance(lot.get("sku"), str) or not lot["sku"].strip() or "quantity" not in lot:
            raise ValueError(f"lot {n}: expected SKU and quantity")
        seen.add(lot["id"])
        if _day(lot.get("available_on"), f"lot {lot['id']}.available_on") > as_of:
            raise ValueError(f"lot {lot['id']}: available after as_of, a receipt breaks the 'pick today' hypothesis")
        info[lot["id"]] = (lot.get("sku"), _day(lot.get("expires_on"), f"lot {lot['id']}.expires_on"), lot["expires_on"])
    if not isinstance(order_id, str) or order_id not in ship:
        raise ValueError(f"unknown order id {order_id!r} (full id required, no prefix)")
    return ship, info


def _plans(snapshot, policy):
    s = dict(snapshot, min_shelf_life_days=POLICIES[policy])
    today_snap = dict(s, orders=[dict(o, ship_by=s["as_of"]) for o in s["orders"]])
    order = {o["id"]: o["ship_by"] for o in s["orders"]}
    today = allocate(today_snap, priority_sku=PRIORITY_SKU, order_priority=order)
    later = allocate(s, priority_sku=PRIORITY_SKU)
    for name, snap, plan in (("today", today_snap, today), ("at_ship_date", s, later)):
        problems = check_plan(snap, plan)
        if problems:
            raise ValueError(f"{name} plan fails rushproof.oracle.check_plan: {problems[0]}")
    return today, later


def trace(snapshot, policy, order_id):
    """Net per-SKU lot delta for order_id, from 'pick today' to 'pick on the ship date'."""
    ship, info = _hypothesis(snapshot, policy, order_id)
    today, later = _plans(snapshot, policy)
    a = defaultdict(int)
    b = defaultdict(int)
    for plan, acc in ((today, a), (later, b)):
        for line in plan:
            if line["order_id"] == order_id:
                acc[line["lot_id"]] += line["quantity"]
    if not a or not b:
        raise ValueError(f"order {order_id!r} is not in both plans (today {bool(a)}, ship date {bool(b)})")
    ship_day = _day(ship[order_id], "ship_by")
    rows = defaultdict(lambda: {"remove": [], "add": []})
    for lid in sorted(set(a) | set(b)):
        delta = b[lid] - a[lid]
        if delta:
            sku, exp, raw = info[lid]
            item = {"lot_id": lid, "quantity": abs(delta), "days": (exp - ship_day).days, "expires_on": raw}
            rows[sku]["add" if delta > 0 else "remove"].append(item)
    changes = []
    for sku in sorted(rows):
        r = rows[sku]
        if sum(x["quantity"] for x in r["remove"]) != sum(x["quantity"] for x in r["add"]):
            raise ValueError(f"order {order_id}: {sku} units differ between the two plans")
        changes.append({"sku": sku, "remove": r["remove"], "add": r["add"]})
    return {"policy": policy, "order_id": order_id, "ship_by": ship[order_id], "simulation": True, "changes": changes}
