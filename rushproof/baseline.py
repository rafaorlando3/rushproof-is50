"""Holiday Rush baseline: deadline-ordered, atomic, FEFO allocation.

Owner: Claude (IS50-PROVA-R1). Standard library only.

Contract (docs/proof-contract.md):

* Orders are processed by ``(ship_by, id)``.
* For each order, every SKU of its (already BOM-expanded) demand is served
  from eligible lots in ``(expires_on, lot id)`` order -- earliest eligible
  expiry first.
* A lot is eligible for an order when
  ``available_on <= ship_by`` and ``expires_on > ship_by + min_shelf_life_days``.
* Allocation is atomic per order: if any SKU cannot be fully covered, every
  tentative allocation of that order is released and the order is rejected
  (it simply has no lines in the plan).

``allocate(snapshot)`` returns the plan as a list of
``{"order_id", "lot_id", "quantity"}`` dicts.  Lines appear in processing
order (order, then SKU, then FEFO lot order).  The input is never mutated.

This module parses the snapshot on its own (it does not import the oracle or
Codex's validator) so that the oracle remains an independent check of it.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta

__all__ = ["allocate"]


def _as_date(value, field):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    raise ValueError(f"{field}: expected an ISO date, got {value!r}")


def _positive_int(value, field):
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{field}: expected a positive integer, got {value!r}")
    return value


def _parse(snapshot):
    as_of = _as_date(snapshot["as_of"], "as_of")
    msl = snapshot["min_shelf_life_days"]
    if isinstance(msl, bool) or not isinstance(msl, int) or msl < 0:
        raise ValueError(f"min_shelf_life_days: expected a nonnegative integer, got {msl!r}")

    orders = []
    seen = set()
    for raw in snapshot["orders"]:
        oid = raw["id"]
        if not isinstance(oid, str):
            raise ValueError(f"order id must be a string, got {oid!r}")
        if oid in seen:
            raise ValueError(f"duplicate order id {oid!r}")
        seen.add(oid)
        ship_by = _as_date(raw["ship_by"], f"order {oid}.ship_by")
        if ship_by < as_of:
            raise ValueError(f"order {oid}: ship_by {ship_by} is before as_of {as_of}")
        demand_raw = raw["demand"]
        if not isinstance(demand_raw, dict) or not demand_raw:
            raise ValueError(f"order {oid}: demand must be a non-empty SKU->units mapping")
        demand = {}
        for sku, units in demand_raw.items():
            if not isinstance(sku, str):
                raise ValueError(f"order {oid}: SKU must be a string, got {sku!r}")
            demand[sku] = _positive_int(units, f"order {oid}.demand[{sku}]")
        orders.append((ship_by, oid, demand))

    lots = []
    seen = set()
    for raw in snapshot["lots"]:
        lid = raw["id"]
        if not isinstance(lid, str):
            raise ValueError(f"lot id must be a string, got {lid!r}")
        if lid in seen:
            raise ValueError(f"duplicate lot id {lid!r}")
        seen.add(lid)
        sku = raw["sku"]
        if not isinstance(sku, str):
            raise ValueError(f"lot {lid}: SKU must be a string, got {sku!r}")
        qty = _positive_int(raw["quantity"], f"lot {lid}.quantity")
        # Undated lots must have been dropped (with a recorded reason) by the
        # source adapter; reaching here without dates is a contract violation.
        if raw.get("available_on") is None or raw.get("expires_on") is None:
            raise ValueError(f"lot {lid}: undated lot reached the allocator")
        available_on = _as_date(raw["available_on"], f"lot {lid}.available_on")
        expires_on = _as_date(raw["expires_on"], f"lot {lid}.expires_on")
        lots.append((expires_on, lid, sku, qty, available_on))

    return msl, orders, lots


def allocate(snapshot, *, priority_sku=None, order_priority=None):
    """Allocate atomically by deadline, with an optional explicit order priority."""
    msl, orders, lots = _parse(snapshot)
    shelf = timedelta(days=msl)

    remaining = {}
    fefo_by_sku = {}
    for expires_on, lid, sku, qty, available_on in sorted(lots):
        remaining[lid] = qty
        fefo_by_sku.setdefault(sku, []).append((lid, available_on, expires_on))

    plan = []
    priority = order_priority or {}

    def precedence(order):
        ship_by, oid, demand = order
        return priority.get(oid, 0), ship_by, demand.get(priority_sku, 0), oid

    for ship_by, oid, demand in sorted(orders, key=precedence):
        threshold = ship_by + shelf
        tentative = []
        complete = True
        for sku in sorted(demand):
            need = demand[sku]
            for lid, available_on, expires_on in fefo_by_sku.get(sku, ()):
                if need == 0:
                    break
                if available_on > ship_by or expires_on <= threshold:
                    continue
                take = min(need, remaining[lid])
                if take:
                    remaining[lid] -= take
                    tentative.append((lid, take))
                    need -= take
            if need:
                complete = False
                break
        if complete:
            plan.extend(
                {"order_id": oid, "lot_id": lid, "quantity": qty} for lid, qty in tentative
            )
        else:
            for lid, qty in tentative:
                remaining[lid] += qty
    return plan
