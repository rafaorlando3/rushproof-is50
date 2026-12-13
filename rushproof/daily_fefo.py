"""Fewer PART001 lot changes for original orders, keeping each day's FEFO unit stream (simulation only). Stdlib.

optimize(orders, lots, policy) -> {"chronological", "optimized", "changed_before", "changed_after"}

Inputs (exact dicts, nothing else accepted, never mutated):

* orders: non-empty list in ship order (ship non-decreasing). Each order is
  {"id": str, "ship": "YYYY-MM-DD", "qty": int > 0, "previous": {lot_id: int > 0}, "locked": bool}.
  previous == {} marks a new order; otherwise it is the original lot split and must sum to qty.
  locked must be present and False: a locked order is refused, never silently moved.
* lots: non-empty list of {"id": str, "available": "YYYY-MM-DD", "expiry": "YYYY-MM-DD", "qty": int > 0}.
* policy: "strict" (expiry - ship > 21 days) or "inclusive" (>= 21 days).

Model. A lot serves a day when available <= ship and its expiry passes the policy. Each day draws, from the
balance carried from earlier days, the first units of the eligible lots in FEFO order (expiry, then lot id),
exactly as many as the day's orders need. That stream is identical whatever the order of the day's orders,
so the stream, the dates, the orders and the quantities never change: only the order in which whole orders
take their contiguous block of the stream does (a block may span lots).

* chronological: blocks in input order (the comparator).
* optimized: per day, the order that minimises the number of original orders whose lot:quantity split
  differs from previous; ties go to the lexicographically smallest sequence of input indices, so the input
  order is kept whenever it is already optimal. Exact DP over subsets (at most 12 orders a day, 4096
  states), skipped when the input order already changes nothing; the stream is kept as lot segments, never expanded unit by unit, so qty can be 10**9.
* changed_before / changed_after: original order IDs (input order) whose split differs from previous.

compare(orders, lots, policy, *, protect) uses the same inputs, validation, stream and output, with a finer
daily objective: fewest changed originals, then fewest previous units that lose their lot, then fewest orders
(new ones included) split across lots, then the index sequence. protect=True forbids any order in which an
original loses more units than in the input order. Both share one subset DP (costs packed into one int, no
float anywhere, so quantities far beyond 10**18 stay exact).

pin_arrival(orders, lots, policy, *, arrival_id) is compare(protect=True) plus one more rule: every order, new
or original, keeps exactly the units of the arrival lot it takes in the input order. The operator then knows
that the reordering makes no new order depend on an uncertain delivery.

arrival_receipt(orders, lots, policy, *, arrival_id) recomputes the chronological, protected (compare with
protect=True) and pinned (pin_arrival) plans and reports, per plan, changed originals, rebound units and split
orders, and, per order that receives the arrival lot in any plan, how many of its units each plan gives it and
the days left between the arrival's expiry and the ship day. It takes no plan from outside as evidence.

This is a per-day optimum under a fixed FEFO stream, not a global optimum: changing which lots a day draws
(or the days themselves) can lower the count further, and is deliberately out of scope.

Every rejection is a ValueError with the reason (no assert, so it also holds under python -O): malformed or
extra fields, bool where int is required, repeated IDs, a lot that expires before it becomes available, ship out of order, unknown policy, locked orders,
previous that names an unknown lot, a lot not yet available or too short-dated on that ship day, or more units
of a lot than it holds, more than 12 orders on one day, and stock that cannot cover a day.
"""
from bisect import bisect_right
from datetime import date
import re

__all__ = ["optimize", "compare", "pin_arrival", "arrival_receipt"]

MAX_PER_DAY = 12
SHELF_DAYS = 21
ORDER_KEYS = frozenset({"id", "ship", "qty", "previous", "locked"})
LOT_KEYS = frozenset({"id", "available", "expiry", "qty"})
POLICIES = ("strict", "inclusive")
_ISO = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def _fail(message):
    raise ValueError(message)


def _show(value):
    text = repr(value)
    return text if len(text) <= 60 else text[:57] + "..."


def _text_id(value, what):
    if type(value) is not str or not value or value != value.strip():
        _fail(f"{what} must be non-empty text without surrounding spaces, got {_show(value)}")
    return value


def _day(value, what):
    if type(value) is not str or not _ISO.fullmatch(value):
        _fail(f"{what} must be an ISO date YYYY-MM-DD, got {_show(value)}")
    try:
        return date.fromisoformat(value)
    except ValueError:
        _fail(f"{what} is not a calendar date: {_show(value)}")


def _count(value, what):
    if type(value) is not int or value <= 0:
        _fail(f"{what} must be a positive int (not bool or float), got {_show(value)}")
    return value


def _valid(expiry, ship, policy):
    left = (expiry - ship).days
    return left > SHELF_DAYS if policy == "strict" else left >= SHELF_DAYS


def _lots(lots):
    if type(lots) is not list or not lots:
        _fail("lots must be a non-empty list")
    out = {}
    for n, lot in enumerate(lots):
        where = f"lots[{n}]"
        if type(lot) is not dict or set(lot) != LOT_KEYS:
            _fail(f"{where} must be a dict with exactly the keys {sorted(LOT_KEYS)}")
        lid = _text_id(lot["id"], f"{where}.id")
        if lid in out:
            _fail(f"lot id {_show(lid)} is repeated")
        available, expiry = _day(lot["available"], f"{where}.available"), _day(lot["expiry"], f"{where}.expiry")
        if expiry < available:
            _fail(f"{where} ({_show(lid)}) expires on {expiry}, before it becomes available on {available}")
        out[lid] = (available, expiry, _count(lot["qty"], f"{where}.qty"))
    return out


def _orders(orders, lots, policy):
    if type(orders) is not list or not orders:
        _fail("orders must be a non-empty list")
    seen, used, out, last = set(), {}, [], None
    for n, order in enumerate(orders):
        where = f"orders[{n}]"
        if type(order) is not dict or set(order) != ORDER_KEYS:
            _fail(f"{where} must be a dict with exactly the keys {sorted(ORDER_KEYS)}")
        oid = _text_id(order["id"], f"{where}.id")
        if oid in seen:
            _fail(f"order id {_show(oid)} is repeated")
        seen.add(oid)
        ship = _day(order["ship"], f"{where}.ship")
        if last is not None and ship < last:
            _fail(f"{where} ({_show(oid)}) ships before the previous order: orders must be in ship order")
        last = ship
        qty = _count(order["qty"], f"{where}.qty")
        if type(order["locked"]) is not bool:
            _fail(f"{where}.locked must be a bool, got {_show(order['locked'])}")
        if order["locked"]:
            _fail(f"{where} ({_show(oid)}) is locked; refusing to plan it rather than move it")
        previous = order["previous"]
        if type(previous) is not dict:
            _fail(f"{where}.previous must be a dict of lot id to units")
        prev = {}
        for lid, units in previous.items():
            _text_id(lid, f"{where}.previous key")
            _count(units, f"{where}.previous[{_show(lid)}]")
            if lid not in lots:
                _fail(f"{where} ({_show(oid)}) previously used unknown lot {_show(lid)}")
            available, expiry, _ = lots[lid]
            if available > ship:
                _fail(f"{where} ({_show(oid)}) previously used lot {_show(lid)} before it is available")
            if not _valid(expiry, ship, policy):
                _fail(f"{where} ({_show(oid)}) previously used lot {_show(lid)}, too short-dated for {ship} under {policy}")
            used[lid] = used.get(lid, 0) + units
            prev[lid] = units
        if prev and sum(prev.values()) != qty:
            _fail(f"{where} ({_show(oid)}) previous totals {sum(prev.values())} units, not qty {qty}")
        out.append((n, oid, ship, qty, prev))
    for lid, units in used.items():
        if units > lots[lid][2]:
            _fail(f"previous assignments take {units} units of lot {_show(lid)}, which holds {lots[lid][2]}")
    return out


def _stream(day, need, lots, balance, policy):
    """The day's FEFO stream as segments (start offset, lot id); consumes balance."""
    starts, ids, pos = [], [], 0
    for lid in sorted(lots, key=lambda k: (lots[k][1], k)):
        if pos == need:
            break
        available, expiry, _ = lots[lid]
        if balance[lid] and available <= day and _valid(expiry, day, policy):
            take = min(balance[lid], need - pos)
            starts.append(pos)
            ids.append(lid)
            balance[lid] -= take
            pos += take
    if pos < need:
        _fail(f"insufficient eligible stock on {day}: {need - pos} of {need} units cannot be served under {policy}")
    starts.append(need)
    return starts, ids


def _picks(starts, ids, pos, qty):
    """Lot split of the block [pos, pos + qty) without expanding units."""
    out, end = {}, pos + qty
    k = bisect_right(starts, pos) - 1
    while pos < end:
        take = min(starts[k + 1], end) - pos
        out[ids[k]] = out.get(ids[k], 0) + take
        pos += take
        k += 1
    return out


def _changes(day_orders, sequence, starts, ids):
    pos, changed = 0, 0
    for i in sequence:
        prev, qty = day_orders[i][4], day_orders[i][3]
        changed += bool(prev) and _picks(starts, ids, pos, qty) != prev
        pos += qty
    return changed


def _sizes(day_orders):
    n = len(day_orders)
    size = [0] * (1 << n)
    for mask in range(1, 1 << n):
        low = (mask & -mask).bit_length() - 1
        size[mask] = size[mask & (mask - 1)] + day_orders[low][3]
    return size


def _search(n, size, score, limit=None):
    """Exact DP over subsets shared by optimize and compare, in exact int arithmetic (no float).

    score(i, pos) is the non-negative int cost of order i taking the block that starts at pos. A caller that
    forbids placements returns `limit` for them: an int strictly greater than any admissible day total, so
    every sequence that contains a forbidden placement costs at least `limit` and loses to any admissible one.
    Returns the lexicographically smallest index sequence among the minimum-cost ones.
    """
    full = (1 << n) - 1
    rest = [0] * (1 << n)                     # rest[mask] = least cost to place the orders not in mask
    for mask in range(full - 1, -1, -1):
        rest[mask] = min(score(i, size[mask]) + rest[mask | 1 << i] for i in range(n) if not mask >> i & 1)
    if limit is not None and rest[0] >= limit:
        _fail("no admissible order for the day")
    order, mask = [], 0
    while mask != full:                       # smallest free index that stays on an optimal path
        for i in range(n):
            if not mask >> i & 1 and score(i, size[mask]) + rest[mask | 1 << i] == rest[mask]:
                order.append(i)
                mask |= 1 << i
                break
    return order


def _best_order(day_orders, starts, ids):
    """optimize: fewest changed originals, then the lexicographically smallest index sequence."""
    n = len(day_orders)
    if not _changes(day_orders, range(n), starts, ids):
        return list(range(n))                 # input order already changes nothing and is lexicographically first
    cache = {}

    def cost(i, pos):
        key = (i, pos)
        if key not in cache:
            prev = day_orders[i][4]
            cache[key] = int(bool(prev) and _picks(starts, ids, pos, day_orders[i][3]) != prev)
        return cache[key]

    return _search(n, _sizes(day_orders), cost)


def _lost(prev, picks):
    """Previous units that lose their lot: sum of max(0, prev[lot] - new[lot]); 0 for a new order."""
    return sum(max(0, units - picks.get(lot, 0)) for lot, units in prev.items())


def _compare_order(day_orders, starts, ids, protect, pin=None):
    """compare: per day, minimise (changed originals, lost units, orders on more than one lot) in that order,
    then the index sequence. With protect, no original may lose more units than in the input order. With pin
    (a lot id), every order must also take exactly the units of that lot it takes in the input order."""
    n = len(day_orders)
    ceiling, pinned, pos, splits = {}, {}, 0, 0
    for i in range(n):                        # each order's loss and pinned units in the chronological order
        picks = _picks(starts, ids, pos, day_orders[i][3])
        ceiling[i] = _lost(day_orders[i][4], picks)
        pinned[i] = picks.get(pin, 0)
        splits += len(picks) > 1
        pos += day_orders[i][3]
    if not any(ceiling.values()) and (not splits or all(row[4] for row in day_orders)):
        # No unit lost means no original changed. With no split, (0, 0, 0) is the floor. With only originals,
        # every zero-loss order keeps each original's own split, so the split count cannot move either.
        # In both cases the input order is optimal and lexicographically first. The input order also meets
        # every constraint (protect, pin), so restricting the search cannot beat it.
        return list(range(n))
    size = _sizes(day_orders)
    base = size[-1] + n + 1                   # weights make the int sum compare like the tuple
    # An admissible day costs at most n*base**2 + total*base + n < (n + 1)*base**2: forbidden placements cost that.
    limit = (n + 1) * base * base
    cache = {}

    def cost(i, pos):
        key = (i, pos)
        if key not in cache:
            prev = day_orders[i][4]
            picks = _picks(starts, ids, pos, day_orders[i][3])
            lost = _lost(prev, picks)
            if (protect and lost > ceiling[i]) or (pin is not None and picks.get(pin, 0) != pinned[i]):
                cache[key] = limit
            else:
                cache[key] = (int(bool(prev) and picks != prev) * base + lost) * base + int(len(picks) > 1)
        return cache[key]

    return _search(n, size, cost, limit)


def _plan(orders, lots, policy, choose, check=None):
    if type(policy) is not str or policy not in POLICIES:
        _fail(f"policy must be one of {POLICIES}, got {_show(policy)}")
    table = _lots(lots)
    parsed = _orders(orders, table, policy)
    if check is not None:
        check(table, parsed)
    days = []
    for row in parsed:
        if days and days[-1][0][2] == row[2]:
            days[-1].append(row)
        else:
            days.append([row])
    for group in days:
        if len(group) > MAX_PER_DAY:
            _fail(f"{len(group)} orders ship on {group[0][2]}; at most {MAX_PER_DAY} per day are supported")
    balance = {lid: row[2] for lid, row in table.items()}
    chronological, optimized, split_before, split_after = [], [], {}, {}
    for group in days:
        starts, ids = _stream(group[0][2], sum(r[3] for r in group), table, balance, policy)
        for plan, sequence, splits in ((chronological, range(len(group)), split_before),
                                       (optimized, choose(group, starts, ids), split_after)):
            pos = 0
            for i in sequence:
                _, oid, _, qty, _ = group[i]
                picks = _picks(starts, ids, pos, qty)  # a fresh dict per row: no aliasing between outputs
                plan.append({"id": oid, "picks": picks})
                splits[oid] = dict(picks)
                pos += qty
    changed = lambda splits: [oid for _, oid, _, _, prev in parsed if prev and splits[oid] != prev]
    return {"chronological": chronological, "optimized": optimized,
            "changed_before": changed(split_before), "changed_after": changed(split_after)}


def optimize(orders, lots, policy):
    return _plan(orders, lots, policy, _best_order)


def compare(orders, lots, policy, *, protect):
    """Same inputs, validation, daily FEFO stream and output as optimize, with a finer daily objective.

    Per day, in this order: fewest original orders whose split changes, fewest previous units that lose their
    lot (sum of max(0, previous - new) per lot, 0 for new orders), fewest orders of any kind picked from more
    than one lot, then the lexicographically smallest index sequence. protect must be a bool: when True, no
    original order may lose more units than it does in the chronological (input) order.
    """
    if type(protect) is not bool:
        _fail(f"protect must be a bool, got {_show(protect)}")
    return _plan(orders, lots, policy, lambda group, starts, ids: _compare_order(group, starts, ids, protect))


def pin_arrival(orders, lots, policy, *, arrival_id):
    """compare(protect=True) that also keeps every order's units of one arriving lot as in the input order.

    Same inputs, validation, daily FEFO stream, objective and output as compare. arrival_id names the lot whose
    recipients must not change: every order, new ones included, takes exactly the units of that lot it takes in
    the chronological plan, so no order starts to depend on an uncertain arrival because of the reordering.
    arrival_id must be non-empty text, name a lot in lots, appear in no previous split and be used by the
    chronological plan. Any violation is a ValueError.
    """
    _text_id(arrival_id, "arrival_id")

    def check(table, parsed):
        if arrival_id not in table:
            _fail(f"arrival_id {_show(arrival_id)} is not one of the lots")
        for n, oid, _, _, prev in parsed:
            if arrival_id in prev:
                _fail(f"orders[{n}] ({_show(oid)}) already holds the arrival lot {_show(arrival_id)} in previous")

    result = _plan(orders, lots, policy,
                   lambda group, starts, ids: _compare_order(group, starts, ids, True, arrival_id), check)
    before = {r["id"]: r["picks"].get(arrival_id, 0) for r in result["chronological"]}
    if not any(before.values()):
        _fail(f"the arrival lot {_show(arrival_id)} is not used by the chronological plan")
    if any(r["picks"].get(arrival_id, 0) != before[r["id"]] for r in result["optimized"]):
        _fail("internal error: an order changed its units of the arrival lot")      # never expected
    return result


def arrival_receipt(orders, lots, policy, *, arrival_id):
    """Single-SKU simulation receipt: who depends on the arrival lot in each plan, and what each plan costs.

    Recomputes everything here (validation as pin_arrival): the chronological plan, compare(protect=True) and
    pin_arrival. Per plan: changed_orders (originals whose split changes), rebound_units (previous units that
    lose their lot) and split_orders (all orders picked from more than one lot). exposure lists, in input order,
    the orders that take any unit of arrival_id in at least one plan, with those units per plan and days_left =
    arrival expiry - ship day. Days left concern this lot only, not the rest of the order.
    """
    pinned = pin_arrival(orders, lots, policy, arrival_id=arrival_id)
    protected = compare(orders, lots, policy, protect=True)
    arrival = next(lot for lot in lots if lot["id"] == arrival_id)       # validated by pin_arrival
    expiry = date.fromisoformat(arrival["expiry"])
    plans = {"chronological": pinned["chronological"], "protected": protected["optimized"],
             "pinned": pinned["optimized"]}
    if protected["chronological"] != pinned["chronological"]:
        _fail("internal error: the chronological plans differ")      # never expected: same stream and order
    picks = {name: {row["id"]: row["picks"] for row in plan} for name, plan in plans.items()}

    def metrics(name):
        got = picks[name]
        return {"changed_orders": sum(1 for o in orders if o["previous"] and got[o["id"]] != o["previous"]),
                "rebound_units": sum(_lost(o["previous"], got[o["id"]]) for o in orders),
                "split_orders": sum(1 for split in got.values() if len(split) > 1)}

    exposure = []
    for order in orders:
        units = {name: picks[name][order["id"]].get(arrival_id, 0) for name in plans}
        if any(units.values()):
            exposure.append({"id": order["id"], "ship": order["ship"], **units,
                             "days_left": (expiry - date.fromisoformat(order["ship"])).days})
    return {"simulation": True, "policy": policy, "arrival_id": arrival_id, "available": arrival["available"],
            "expiry": arrival["expiry"], **{name: metrics(name) for name in plans}, "exposure": exposure}
