"""Minimum extra supply of one SKU, day by day, after quality holds and protected pick lines. Pure, standard library.

Rules:
* A lot can ship on a day when its civil expiry date is more than `shelf` days after that day (strict) or at least
  `shelf` days after it (inclusive).
* Held units leave the lot before the first day. Reserved units are protected pick lines already counted in that
  day's demand: they come out of their lot first, then the rest of the day is served FEFO by (expiry, lot id).
* A hold that would take units already reserved is a collision and is refused, never reallocated silently.
* Extra supply is assumed to arrive before each dispatch and to stay valid through the last day, which `extra_expires`
  must support when it is given.

For lots that are all on hand before the first day, serving each day from the earliest eligible expiry is optimal for a
single SKU, so the FEFO shortfall is the minimum cumulative extra.
"""
from datetime import date, datetime
import re

__all__ = ["receipt_floor", "FloorRefused", "HoldCollision"]
RULES = {"strict": lambda days, shelf: days > shelf, "inclusive": lambda days, shelf: days >= shelf}


class FloorRefused(ValueError):
    """Inconsistent input. The message names the cause."""


class HoldCollision(FloorRefused):
    """A quality hold would take units that a protected pick line already uses."""


def _day(value, what):
    """Civil date only: a date (not a datetime) or an exact YYYY-MM-DD string."""
    if isinstance(value, datetime):
        raise FloorRefused(f"{what} must be a civil date, not a date and time")
    if isinstance(value, date):
        return value
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise FloorRefused(f"{what} is not a YYYY-MM-DD date: {value!r}")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise FloorRefused(f"{what} is not a valid date: {value!r}")


def _count(value, what):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise FloorRefused(f"{what} must be a non-negative integer")
    return value


def _mapping(value, what, *, optional=True):
    if value is None and optional:
        return {}
    if not isinstance(value, dict):
        raise FloorRefused(f"{what} must be a mapping")
    return value


def receipt_floor(demand, lots, *, policy="strict", shelf=21, held=None, reserved=None, extra_expires=None):
    """demand: {day: units shipping that day}. lots: [{"id", "quantity", "expires"}]. held: {lot_id: units}.
    reserved: {lot_id: {day: units}}. Returns per-day shortfall, cumulative minimum extra and lot use.
    left excludes held and reserved units. It may include units past the shipping cutoff.
    A positive deficit is conditional on receiving valid supply before the indicated dispatch.
    """
    if not isinstance(policy, str) or policy not in RULES:
        raise FloorRefused("policy must be strict or inclusive")
    shelf = _count(shelf, "shelf")

    def eligible(expires, day):
        return RULES[policy]((expires - day).days, shelf)

    if not isinstance(demand, dict) or not demand:
        raise FloorRefused("demand must be a non-empty mapping of days to units")
    by_day = {}
    for d, n in demand.items():
        d = _day(d, "demand day")
        if d in by_day:
            raise FloorRefused(f"demand repeats {d}")
        by_day[d] = _count(n, f"demand on {d}")
    days = sorted(by_day.items())
    if not isinstance(lots, (list, tuple)):
        raise FloorRefused("lots must be a list")
    stock, expiry = {}, {}
    for lot in lots:
        if not isinstance(lot, dict):
            raise FloorRefused("each lot must be a mapping with id, quantity and expires")
        lot_id = lot.get("id")
        if not isinstance(lot_id, str) or not lot_id.strip() or lot_id in stock:
            raise FloorRefused("lot ids must be distinct non-empty strings")
        stock[lot_id] = _count(lot.get("quantity"), f"quantity of {lot_id}")
        expiry[lot_id] = _day(lot.get("expires"), f"expiry of {lot_id}")
    held = _mapping(held, "held")
    lines = {}
    for lot_id, per_day in _mapping(reserved, "reserved").items():
        per_day = _mapping(per_day, f"reserved lines of {lot_id}", optional=False)
        normalized = {}
        for d, n in per_day.items():
            d = _day(d, "reserved day")
            if d in normalized:
                raise FloorRefused(f"reserved lines of {lot_id} repeat {d}")
            normalized[d] = _count(n, f"reserved {lot_id} on {d}")
        lines[lot_id] = normalized
    for lot_id in set(held) | set(lines):
        if lot_id not in stock:
            raise FloorRefused(f"unknown lot {lot_id}")
    hold = {k: _count(v, f"hold of {k}") for k, v in held.items()}
    for lot_id, n in hold.items():
        if n > stock[lot_id]:
            raise FloorRefused(f"hold of {lot_id} exceeds its stock")
    booked = {d: 0 for d in by_day}
    for lot_id, per_day in lines.items():
        for d, n in per_day.items():
            if d not in by_day:
                raise FloorRefused(f"reserved line of {lot_id} on {d} has no demand day")
            if n and not eligible(expiry[lot_id], d):
                raise FloorRefused(f"reserved line of {lot_id} on {d} uses an ineligible lot under {policy}")
            booked[d] += n
        total = sum(per_day.values())
        if total > stock[lot_id]:
            raise FloorRefused(f"reserved units of {lot_id} exceed its stock")
        if hold.get(lot_id, 0) + total > stock[lot_id]:
            raise HoldCollision(f"holding {hold.get(lot_id, 0)} of {lot_id} would take units reserved for pick lines "
                                f"({total} reserved, {stock[lot_id]} in lot). Release the reservation explicitly first.")
    for d, n in booked.items():
        if n > by_day[d]:
            raise FloorRefused(f"reserved units on {d} exceed that day's demand")
    if extra_expires is not None:
        last = days[-1][0]
        if not eligible(_day(extra_expires, "extra expiry"), last):
            raise FloorRefused(f"extra supply expiring {extra_expires} cannot ship on {last} under {policy}")

    # Holds and every protected line, future ones included, leave the free stock before any FEFO pick.
    free = {k: stock[k] - hold.get(k, 0) - sum(lines.get(k, {}).values()) for k in stock}
    order = sorted(stock, key=lambda k: (expiry[k], k))
    shortfall, cumulative, use, running = [], [], [], 0
    for d, need in days:
        taken = {k: per_day[d] for k, per_day in lines.items() if per_day.get(d)}   # fixed out, already removed
        rest = need - booked[d]
        for lot_id in order:
            if not rest:
                break
            if free[lot_id] and eligible(expiry[lot_id], d):
                t = min(rest, free[lot_id])
                free[lot_id] -= t
                taken[lot_id] = taken.get(lot_id, 0) + t
                rest -= t
        running += rest
        shortfall.append(rest)
        cumulative.append(running)
        use.append(taken)
    first = next((d.isoformat() for (d, _), s in zip(days, shortfall) if s), None)
    return {"policy": policy, "days": [d.isoformat() for d, _ in days], "shortfall": shortfall,
            "cumulative_extra": cumulative, "total_extra": running, "deliver_before_dispatch_of": first,
            "lot_use": use, "left": free}
