"""Least damage when an extra lot of one SKU falls short. Pure, standard library.

breach(rows, old_units, arrival, expiry, quantity, policy_days)
* rows: [[id, ISO ship day, units, in_A, in_C, physical_baskets], ...] the orders still open (not yet picked) that need
  this SKU, with everything before them frozen by the caller. in_A and in_C are real booleans, units and baskets are
  positive integers, ids are unique.
* old_units >= 0: units of the original stock left after freezing, eligible for every open row (caller's premise).
* arrival, expiry, quantity >= 0: the extra lot. A unit of it fits an order shipping on day d only when
  arrival <= d and expiry > d + policy_days (strict rule. policy_days - 1 gives the inclusive rule).
Repair is only by dropping WHOLE open orders and reallocating this SKU among the kept ones. No new order, no other SKU.

Feasibility (exact). Kept set K, U = units of K, N = units of K whose day cannot use the extra lot. An order may mix
lots, so K can be served iff N <= old_units and U <= old_units + quantity (two-source transport: Hall's condition on
the eligible and the non-eligible sides). So the dropped set must remove at least r1 = max(0, N_all - old_units)
non-eligible units and at least r2 = max(0, U_all - old_units - quantity) units in total.

Objective: minimize the loss list [dropped in A, dropped total, dropped in C, dropped physical baskets], compared
lexicographically. Each dropped order adds (in_A, 1, in_C, baskets), so the loss is additive and an exact dynamic
program over states (removed non-eligible units capped at r1, removed units capped at r2) gives the optimum.
Tie-break, exact and deterministic: among all optimal drop sets, keep the earliest order in (ship day, id) whenever
some optimal set still keeps it, deciding one order at a time and re-solving the program with that choice fixed.
Later orders are dropped first because they leave the most time to warn the customer.
Extra units: only the minimum needed, max(0, U - old_units), go to kept eligible orders, latest ship day first, then
id, so the plan leans as little as possible on the uncertain lot. Every other unit comes from the old stock.

prior_new (keyword only, default None keeps the rule above unchanged): {id: units planned before from the extra lot},
missing ids count as 0, ids must be rows (a now dropped row may appear and is ignored), 0 <= units <= row units.
The dropped set is exactly the same. Among kept orders the allocation then changes as little as possible:
first the fewest orders whose extra units differ from prior_new, then the smallest sum of |new - prior|.
Proof. A kept order that cannot use the extra lot must take 0 from it, so it changes iff its prior is positive:
forced. On eligible kept orders any valid total T lies in [Lo, Hi], Lo = max(0, U - old_units),
Hi = min(quantity, their units). With P their prior total, the absolute change is at least dist(P, [Lo, Hi]) and the
number of changed orders is at least the fewest orders whose room (prior to remove, or units - prior to add) covers
that distance. Taking rooms largest first, ties by later ship day then id, the last one partially, meets both bounds
at once. If P is already inside [Lo, Hi] nothing moves. The output adds reallocated (ids, by day then id) and
reallocated_units only when prior_new is given.

The result is a simulation. It never validates stock or a receipt, never picks and never allows release.
Refusals raise BreachRefused with the cause.
"""
from datetime import date
import re

__all__ = ["breach", "BreachRefused", "MAX_ROWS", "MAX_UNITS", "MAX_POLICY_DAYS", "MAX_WORK"]
MAX_ROWS = 500
MAX_UNITS = 1_000_000          # per number: units, baskets, old_units, quantity
MAX_POLICY_DAYS = 3650
MAX_WORK = 20_000_000          # rows x rows x states of the exact program
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


class BreachRefused(ValueError):
    """Invalid input or a search too large to be exact. The message names the cause."""


def _day(value, what):
    if not isinstance(value, str) or not _DAY.fullmatch(value):
        raise BreachRefused(f"{what} must be a YYYY-MM-DD date")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise BreachRefused(f"{what} is not a calendar date: {value}") from None


def _int(value, what, low):
    if isinstance(value, bool) or not isinstance(value, int) or value < low or value > MAX_UNITS:
        raise BreachRefused(f"{what} must be an integer from {low} to {MAX_UNITS}")
    return value


def _rows(rows):
    if not isinstance(rows, list) or len(rows) > MAX_ROWS:
        raise BreachRefused(f"rows must be a list of at most {MAX_ROWS} records")
    out, seen = [], set()
    for k, row in enumerate(rows):
        if not isinstance(row, (list, tuple)) or len(row) != 6:
            raise BreachRefused(f"row {k} must be [id, ISO day, units, in_A, in_C, physical_baskets]")
        rid, day, units, in_a, in_c, baskets = row
        if not isinstance(rid, str) or not rid.strip() or rid != rid.strip():
            raise BreachRefused(f"row {k} id must be non-blank text without surrounding spaces")
        if rid in seen:
            raise BreachRefused(f"id {rid} appears twice")
        seen.add(rid)
        if not isinstance(in_a, bool) or not isinstance(in_c, bool):
            raise BreachRefused(f"in_A and in_C of {rid} must be booleans")
        out.append((rid, _day(day, f"day of {rid}"), _int(units, f"units of {rid}", 1), in_a, in_c,
                    _int(baskets, f"physical_baskets of {rid}", 1)))
    return out


def _solve(items, r1, r2, keep, drop):
    """Minimum additive loss to remove >= r1 non-eligible and >= r2 total units, or None. Exact program."""
    start = (0, 0, 0, 0)
    base1 = base2 = 0
    for it in drop:
        base1 += it[1]
        base2 += it[2]
        start = tuple(a + b for a, b in zip(start, it[3]))
    best = {(min(base1, r1), min(base2, r2)): start}
    fixed = keep | {it[0] for it in drop}
    for it in items:
        if it[0] in fixed:
            continue
        nxt = dict(best)
        for (a, b), cost in best.items():
            key = (min(a + it[1], r1), min(b + it[2], r2))
            new = tuple(x + y for x, y in zip(cost, it[3]))
            if key not in nxt or new < nxt[key]:
                nxt[key] = new
        best = nxt
    return best.get((r1, r2))


def _prior(prior_new, rs):
    if not isinstance(prior_new, dict):
        raise BreachRefused("prior_new must be a dict of id to extra units")
    units = {r[0]: r[2] for r in rs}
    for rid, q in prior_new.items():
        if not isinstance(rid, str) or rid not in units:
            raise BreachRefused(f"prior_new names {rid!r}, which is not a row")
        if isinstance(q, bool) or not isinstance(q, int) or not 0 <= q <= units[rid]:
            raise BreachRefused(f"prior_new units of {rid} must be an integer from 0 to {units[rid]}")
    return prior_new


def _keep_prior(kept, fits, old, qty, prior):
    """Fewest changed orders, then smallest absolute change, against prior. See the module docstring."""
    eligible = [r for r in kept if fits[r[0]]]
    x = {r[0]: prior.get(r[0], 0) for r in eligible}
    lo = max(0, sum(r[2] for r in kept) - old)
    hi = min(qty, sum(r[2] for r in eligible))
    total = sum(x.values())
    if total > hi:
        gap, room = total - hi, sorted(((x[r[0]], r) for r in eligible if x[r[0]]), key=lambda t: (-t[0], -t[1][1].toordinal(), t[1][0]))
        for cap, r in room:
            if gap <= 0:
                break
            step = min(cap, gap)
            x[r[0]] -= step
            gap -= step
    elif total < lo:
        gap, room = lo - total, sorted(((r[2] - x[r[0]], r) for r in eligible if r[2] > x[r[0]]),
                                       key=lambda t: (-t[0], -t[1][1].toordinal(), t[1][0]))
        for cap, r in room:
            if gap <= 0:
                break
            step = min(cap, gap)
            x[r[0]] += step
            gap -= step
    if not lo <= sum(x.values()) <= hi:
        raise RuntimeError("internal: allocation outside the feasible range")       # never silent
    changed = [r[0] for r in kept if x.get(r[0], 0) != prior.get(r[0], 0)]
    moved = sum(abs(x.get(r[0], 0) - prior.get(r[0], 0)) for r in kept)
    return {i: q for i, q in x.items() if q > 0}, changed, moved


def breach(rows, old_units, arrival, expiry, quantity, policy_days, *, prior_new=None):
    rs = _rows(rows)
    prior = None if prior_new is None else _prior(prior_new, rs)
    old = _int(old_units, "old_units", 0)
    a = _day(arrival, "arrival")
    e = _day(expiry, "expiry")
    qty = _int(quantity, "quantity", 0)
    if isinstance(policy_days, bool) or not isinstance(policy_days, int) or not 0 <= policy_days <= MAX_POLICY_DAYS:
        raise BreachRefused(f"policy_days must be an integer from 0 to {MAX_POLICY_DAYS}")
    fits = {rid: qty > 0 and a <= d and (e - d).days > policy_days for rid, d, *_ in rs}   # day difference, no overflow
    order = sorted(rs, key=lambda r: (r[1], r[0]))
    # item: (id, non-eligible units, units, loss vector)
    items = [(rid, 0 if fits[rid] else u, u, (int(ia), 1, int(ic), b)) for rid, d, u, ia, ic, b in order]
    r1 = max(0, sum(it[1] for it in items) - old)
    r2 = max(0, sum(it[2] for it in items) - old - qty)
    if len(items) * len(items) * (r1 + 1) * (r2 + 1) > MAX_WORK:
        raise BreachRefused(f"exact search above {MAX_WORK} steps: {len(items)} rows, {r1} and {r2} units to remove")
    optimum = _solve(items, r1, r2, set(), [])
    keep, drop = set(), []
    for it in items:                                   # tie-break: keep the earliest order whenever still optimal
        if _solve(items, r1, r2, keep | {it[0]}, drop) == optimum:
            keep.add(it[0])
        else:
            drop.append(it)
    assert tuple(sum(c) for c in zip((0, 0, 0, 0), *(it[3] for it in drop))) == optimum
    kept = [r for r in order if r[0] in keep]
    units_kept = sum(r[2] for r in kept)
    if prior is None:
        need_new = max(0, units_kept - old)
        new_units = {}
        for rid, d, u, *_ in sorted((r for r in kept if fits[r[0]]), key=lambda r: (-r[1].toordinal(), r[0])):
            if need_new <= 0:
                break
            take = min(u, need_new)
            new_units[rid] = take
            need_new -= take
        assert need_new == 0
    else:
        new_units, changed, moved = _keep_prior(kept, fits, old, qty, prior)
    assert sum(r[2] for r in kept if not fits[r[0]]) <= old
    assert sum(new_units.values()) <= qty and units_kept - sum(new_units.values()) <= old
    out = {"dropped": [it[0] for it in drop], "new_units": new_units, "loss": list(optimum),
           "kept": len(kept), "old_used": units_kept - sum(new_units.values()), "new_used": sum(new_units.values()),
           "simulation_only": True, "release_allowed": False}
    if prior is not None:
        out.update(reallocated=changed, reallocated_units=moved)
    return out
