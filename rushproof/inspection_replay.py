"""Replay of the PART004 inspection rows for one portfolio. Simulation only, never a shipment.

replay(snapshot, policy, ids, protected, protect, volume, lot_id) -> list of rows, exactly like x.rows:
    [order_id, ship_by ISO, PART004 demand, partial shortfall, kept by greedy]
sorted by (ship_by, order_id), one row per order of ids, orders without PART004 included.

What is replayed, and nothing else:
  * lot_id (a PART004 lot of the snapshot) is withheld whole for inspection.
  * Eligibility of a PART004 lot for an order shipping on day d: available_on <= d and
    expires_on - d > 21 days (strict) or >= 21 days (inclusive).
  * Partial shortfall: orders in (ship_by, id) order draw PART004 FEFO, lots by (expires_on, id), taking what is
    left even when it is not enough. The shortfall is the demand still missing after the draw.
  * Greedy: same order and FEFO, but atomic per order. An order that cannot be served whole gives back what it
    took and is not kept. Orders without PART004 are always kept.
  * protect and volume are checked for feasibility, each on its own, with the same withheld lot. No
    re-optimization: the plans are accepted as given when feasible.

Why the feasibility check is exact. Each lot is usable on an interval of days [available_on, last day the shelf
life rule holds], orders are points in time and units are splittable. Serving orders by increasing day and
always taking from the eligible lot whose interval ends first (earliest expiry, then id) never hurts: any
feasible assignment can be rewritten into that one by swapping units between lots without making any order
short (standard earliest-deadline exchange argument). So a set of orders is feasible iff the partial FEFO draw
over that set leaves no shortfall.

Rejected with ValueError: unknown policy, a set that is not a set of strings, IDs outside the snapshot or
outside ids, protected not inside ids, a plan that leaves out an order without PART004, an infeasible plan,
a lot_id that is not a PART004 lot of the snapshot, and malformed snapshot data. Inputs are assumed already
anchored by the caller (hashes, BOM, provenance). Python 3.10+ standard library, no side effects on import.
"""
from datetime import date

__all__ = ["replay", "SKU", "SHELF_DAYS"]

SKU = "PART004"
SHELF_DAYS = 21
_STRICT = {"strict": True, "inclusive": False}


def _day(text, what):
    if not isinstance(text, str) or len(text) != 10:
        raise ValueError(f"{what}: not a YYYY-MM-DD date: {text!r}")
    try:
        return date.fromisoformat(text)
    except ValueError:
        raise ValueError(f"{what}: not a YYYY-MM-DD date: {text!r}") from None


def _count(value, what):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{what}: expected a non-negative integer, got {value!r}")
    return value


def _ids(value, what):
    if not isinstance(value, (set, frozenset)):
        raise ValueError(f"{what}: expected a set of order IDs, got {type(value).__name__}")
    bad = sorted(repr(v) for v in value if not isinstance(v, str))
    if bad:
        raise ValueError(f"{what}: IDs must be strings, got {', '.join(bad[:3])}")
    return frozenset(value)


def _orders(snapshot):
    if not isinstance(snapshot, dict) or not isinstance(snapshot.get("orders"), list) or not isinstance(snapshot.get("lots"), list):
        raise ValueError("snapshot: expected a dict with lists 'orders' and 'lots'")
    shelf = snapshot.get("min_shelf_life_days", SHELF_DAYS)
    if isinstance(shelf, bool) or shelf != SHELF_DAYS:
        raise ValueError(f"snapshot: min_shelf_life_days must be {SHELF_DAYS}, got {shelf!r}")
    orders = {}
    for o in snapshot["orders"]:
        if not isinstance(o, dict) or not isinstance(o.get("id"), str) or not isinstance(o.get("demand"), dict):
            raise ValueError(f"snapshot: malformed order {o!r:.80}")
        if o["id"] in orders:
            raise ValueError(f"snapshot: repeated order ID {o['id']}")
        orders[o["id"]] = (_day(o.get("ship_by"), f"order {o['id']} ship_by"), o["ship_by"],
                           _count(o["demand"].get(SKU, 0), f"order {o['id']} {SKU} demand"))
    return orders


def _lots(snapshot):
    seen, lots = set(), []
    for l in snapshot["lots"]:
        if not isinstance(l, dict) or not isinstance(l.get("id"), str) or not isinstance(l.get("sku"), str):
            raise ValueError(f"snapshot: malformed lot {l!r:.80}")
        if l["id"] in seen:
            raise ValueError(f"snapshot: repeated lot ID {l['id']}")
        seen.add(l["id"])
        if l["sku"] == SKU:
            lots.append((_day(l.get("expires_on"), f"lot {l['id']} expires_on"), l["id"],
                         _day(l.get("available_on"), f"lot {l['id']} available_on"),
                         _count(l.get("quantity"), f"lot {l['id']} quantity")))
    lots.sort()                                                  # FEFO: (expires_on, id)
    return [(lid, avail, exp, qty) for exp, lid, avail, qty in lots]


def _eligible(avail, exp, ship, strict):
    gap = (exp - ship).days
    return avail <= ship and (gap > SHELF_DAYS if strict else gap >= SHELF_DAYS)


def _draw(sequence, lots, strict, atomic):
    """sequence: [(ship_day, need)] in (ship_by, id) order. Returns per-order shortfall (partial) or kept flag."""
    left = [qty for _, _, _, qty in lots]
    out = []
    for ship, need in sequence:
        takes, missing = [], need
        for k, (_, avail, exp, _) in enumerate(lots):
            if not missing:
                break
            if left[k] and _eligible(avail, exp, ship, strict):
                take = min(missing, left[k])
                left[k] -= take
                missing -= take
                takes.append((k, take))
        if atomic:
            if missing:
                for k, take in takes:
                    left[k] += take
            out.append(missing == 0)
        else:
            out.append(missing)
    return out


def replay(snapshot, policy, ids, protected, protect, volume, lot_id):
    if policy not in _STRICT:
        raise ValueError(f"policy must be 'strict' or 'inclusive', got {policy!r}")
    strict = _STRICT[policy]
    ids, protected = _ids(ids, "ids"), _ids(protected, "protected")
    protect, volume = _ids(protect, "protect"), _ids(volume, "volume")
    orders = _orders(snapshot)
    lots = _lots(snapshot)

    unknown = sorted(ids - orders.keys())
    if unknown:
        raise ValueError(f"ids: {len(unknown)} not in the snapshot, first {unknown[0]}")
    for name, group in (("protected", protected), ("protect", protect), ("volume", volume)):
        stray = sorted(group - ids)
        if stray:
            raise ValueError(f"{name}: {len(stray)} IDs outside the portfolio, first {stray[0]}")
    if not isinstance(lot_id, str) or lot_id not in {l[0] for l in lots}:
        raise ValueError(f"lot_id must be the full ID of a {SKU} lot of the snapshot, got {lot_id!r}")
    usable = [l for l in lots if l[0] != lot_id]

    ordered = sorted(ids, key=lambda i: (orders[i][1], i))
    for name, plan in (("protect", protect), ("volume", volume)):
        left_out = [i for i in ordered if orders[i][2] == 0 and i not in plan]
        if left_out:
            raise ValueError(f"{name}: leaves out {len(left_out)} orders without {SKU}, first {left_out[0]}")
        chosen = [i for i in ordered if i in plan]
        short = _draw([(orders[i][0], orders[i][2]) for i in chosen], usable, strict, atomic=False)
        bad = [(i, s) for i, s in zip(chosen, short) if s]
        if bad:
            raise ValueError(f"{name}: infeasible after withholding {lot_id}, {len(bad)} orders short, "
                             f"first {bad[0][0]} missing {bad[0][1]} {SKU}")

    sequence = [(orders[i][0], orders[i][2]) for i in ordered]
    partial = _draw(sequence, usable, strict, atomic=False)
    greedy = _draw(sequence, usable, strict, atomic=True)
    return [[i, orders[i][1], orders[i][2], partial[k], greedy[k]] for k, i in enumerate(ordered)]
