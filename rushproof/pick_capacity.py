"""Which promise moves when only part of Monday's PART004 picking gets done. Pure, standard library, no CLI.

Contract (shape of qa/cap.json):
* orders: [{"id", "day"}] in the original priority order, day = original committed date (YYYY-MM-DD, non-decreasing).
* canonical: the PART004 consumers in chronological FEFO order. Must be a subsequence of orders.
* sequence: a permutation of canonical, the picking order under review.
* capacity: integer 0..len(canonical), the number of PART004 picks finished. One pick per consuming basket.
Every non-consumer is ready. A consumer is ready only if it is in the first `capacity` picks of `sequence`.

Three capacities are kept apart:
* picks done: `capacity`.
* whole baskets complete: non-consumers plus picked consumers.
* shippable without overtaking priority: the longest prefix of the original list that is entirely ready, strictly by
  list order (ID priority) and with orders of the same original day interchangeable (date priority).
No time, punctuality or live SCO is implied.
"""
from collections import Counter
from datetime import date
import re

__all__ = ["assess", "single_queue", "CapacityRefused"]


class CapacityRefused(ValueError):
    """Inconsistent input. The message names the cause."""


def _day(value, oid):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise CapacityRefused(f"order {oid} day must be YYYY-MM-DD")
    try:
        date.fromisoformat(value)
    except ValueError:
        raise CapacityRefused(f"order {oid} day is not a valid date")
    return value


def _ids(values, what):
    if not isinstance(values, list) or any(not isinstance(v, str) or not v.strip() for v in values):
        raise CapacityRefused(f"{what} must be a list of non-blank ids")
    if len(set(values)) != len(values):
        raise CapacityRefused(f"{what} repeats an id")
    return values


def assess(orders, canonical, sequence, capacity):
    if not isinstance(orders, list) or not orders:
        raise CapacityRefused("orders must be a non-empty list")
    ids, day = [], {}
    for o in orders:
        if not isinstance(o, dict) or set(o) != {"id", "day"}:
            raise CapacityRefused("each order needs exactly id and day")
        ids.append(o["id"])
    _ids(ids, "orders")
    for o in orders:
        day[o["id"]] = _day(o["day"], o["id"])
    if [day[i] for i in ids] != sorted(day[i] for i in ids):
        raise CapacityRefused("orders must be in non-decreasing original day")
    _ids(canonical, "canonical")
    _ids(sequence, "sequence")
    rank = {oid: i for i, oid in enumerate(ids)}
    if any(c not in rank for c in canonical):
        raise CapacityRefused("canonical names an unknown order")
    if [rank[c] for c in canonical] != sorted(rank[c] for c in canonical):
        raise CapacityRefused("canonical must follow the original priority order")
    if sorted(sequence) != sorted(canonical):
        raise CapacityRefused("sequence must be a permutation of canonical")
    if isinstance(capacity, bool) or not isinstance(capacity, int) or not 0 <= capacity <= len(canonical):
        raise CapacityRefused(f"capacity must be an integer from 0 to {len(canonical)}")

    picked, target = set(sequence[:capacity]), canonical[:capacity]
    consumers = set(canonical)
    ready = lambda oid: oid not in consumers or oid in picked
    by_id = lambda xs: [x for x in ids if x in xs]      # report in priority order
    displaced, anticipated = by_id(set(target) - picked), by_id(picked - set(target))
    want, have = Counter(day[o] for o in target), Counter(day[o] for o in picked)
    date_loss = {d: want[d] - have[d] for d in sorted(want) if want[d] > have[d]}
    date_gain = {d: have[d] - want[d] for d in sorted(have) if have[d] > want[d]}

    strict = next((i for i, oid in enumerate(ids) if not ready(oid)), len(ids))
    by_date, i = 0, 0
    while i < len(ids):                                  # whole original days, then the ready part of the first gap
        j = i
        while j < len(ids) and day[ids[j]] == day[ids[i]]:
            j += 1
        block = ids[i:j]
        n = sum(ready(oid) for oid in block)
        by_date += n
        if n < len(block):
            break
        i = j

    # One pass each, counters updated incrementally (same result as testing every prefix).
    need_id = need_date = None
    missing_ids = set(target)
    short = {d: n for d, n in want.items() if n}
    if not missing_ids:
        need_id = 0
    if not short:
        need_date = 0
    for k, oid in enumerate(sequence, 1):
        if need_id is None:
            missing_ids.discard(oid)
            if not missing_ids:
                need_id = k
        if need_date is None and day[oid] in short:
            short[day[oid]] -= 1
            if not short[day[oid]]:
                del short[day[oid]]
            if not short:
                need_date = k
        if need_id is not None and need_date is not None:
            break
    return {
        "capacity": capacity,
        "picks_done": capacity,
        "complete_baskets": len(ids) - len(consumers) + capacity,
        "displaced_by_id": displaced, "anticipated_by_id": anticipated,
        "date_loss": date_loss, "date_gain": date_gain,
        "displaced_by_date": sum(date_loss.values()),
        "ship_prefix_strict": strict, "ship_prefix_by_date": by_date,
        "picks_to_cover_target_by_id": need_id, "picks_to_cover_target_by_date": need_date,
    }


def single_queue(snapshot, plan, *, sku=None, sequence=None):
    """Find one queue of whole baskets that reproduces a fixed plan when every basket picks FEFO on all components.

    snapshot follows rushproof.baseline (orders with one shared ship_by). plan is [{"order_id", "lot_id", "quantity"}].
    sequence, with sku, fixes the order of the baskets that consume that sku. Greedy simulation: at each step take the
    earliest basket in the snapshot's order whose plan lines equal its FEFO picks on the remaining stock. The witness
    is then replayed with the existing allocator, so a queue is returned only if it reproduces the plan exactly and
    covers every basket. A refusal is conclusive when every step had a single candidate, otherwise it only means the
    greedy search found none ("conclusive": False is reported in the message)."""
    from rushproof.baseline import _parse, allocate

    try:
        msl, orders, lots = _parse(snapshot)
    except (KeyError, TypeError, ValueError) as error:
        raise CapacityRefused(f"snapshot is not a valid planning snapshot: {error}")
    if len({ship for ship, _, _ in orders}) != 1:
        raise CapacityRefused("snapshot must have exactly one ship_by")
    ship = orders[0][0]
    demand = {oid: need for _, oid, need in orders}
    order_ids = [oid for _, oid, _ in orders]           # snapshot order is the chronological tie-break
    lot_sku = {lid: s for _, lid, s, _, _ in lots}
    eligible = {lid for exp, lid, _, _, avail in lots if avail <= ship and (exp - ship).days > msl}
    if not isinstance(plan, list) or not plan:
        raise CapacityRefused("plan must be a non-empty list of lines")
    want = {oid: {} for oid in demand}
    for line in plan:
        if not isinstance(line, dict) or set(line) != {"order_id", "lot_id", "quantity"}:
            raise CapacityRefused("each plan line needs exactly order_id, lot_id and quantity")
        oid, lid, qty = line["order_id"], line["lot_id"], line["quantity"]
        if not isinstance(oid, str) or not isinstance(lid, str) or oid not in demand or lid not in lot_sku:
            raise CapacityRefused("plan names an unknown order or lot")
        if isinstance(qty, bool) or not isinstance(qty, int) or qty <= 0:
            raise CapacityRefused("plan quantities must be positive integers")
        if lid not in eligible:
            raise CapacityRefused(f"plan uses lot {lid}, not eligible on {ship}")
        want[oid][lid] = want[oid].get(lid, 0) + qty
    for oid, lines in want.items():
        got = Counter()
        for lid, q in lines.items():
            got[lot_sku[lid]] += q
        if dict(got) != demand[oid]:
            raise CapacityRefused(f"plan does not cover order {oid} exactly")
    fixed = None
    if sequence is not None:
        _ids(sequence, "sequence")
        if not isinstance(sku, str) or not sku.strip():
            raise CapacityRefused("fixed sequence requires a non-blank sku")
        consumers = [oid for oid in order_ids if sku in demand[oid]]
        if not consumers or sorted(sequence) != sorted(consumers):
            raise CapacityRefused("sequence must list exactly the baskets that consume sku")
        fixed = list(sequence)

    stock = {lid: q for _, lid, _, q, _ in lots}
    fefo = {}
    for exp, lid, s, _, _ in sorted(lots):
        if lid in eligible:
            fefo.setdefault(s, []).append(lid)
    totals = Counter()
    for lines in want.values():
        totals.update(lines)
    if any(totals[lid] > stock[lid] for lid in totals):
        raise CapacityRefused("plan takes more than a lot's stock")

    def picks(oid, left):
        out = {}
        for s, need in demand[oid].items():
            for lid in fefo.get(s, ()):
                if not need:
                    break
                t = min(need, left[lid])
                if t:
                    out[lid] = out.get(lid, 0) + t
                    need -= t
            if need:
                return None
        return out

    left, queue, pending, forced = dict(stock), [], list(order_ids), True
    while pending:
        apt = [oid for oid in pending if picks(oid, left) == want[oid]
               and (fixed is None or sku not in demand[oid] or fixed[0] == oid)]
        if not apt:
            raise CapacityRefused(f"no single FEFO queue reproduces the plan after {len(queue)} baskets "
                                  f"(conclusive: {forced})")
        forced = forced and len(apt) == 1
        oid = apt[0]
        for lid, q in want[oid].items():
            left[lid] -= q
        queue.append(oid)
        pending.remove(oid)
        if fixed is not None and sku in demand[oid]:
            fixed.pop(0)
    replay = allocate(snapshot, order_priority={oid: i for i, oid in enumerate(queue)})
    norm = lambda lines: sorted((l["order_id"], l["lot_id"], l["quantity"]) for l in lines)
    merged = [{"order_id": o, "lot_id": l, "quantity": q} for o, lines in want.items() for l, q in lines.items()]
    if norm(replay) != norm(merged) or {l["order_id"] for l in replay} != set(demand):
        raise CapacityRefused("the witness queue does not replay the plan with the allocator")
    return {"queue": queue, "unique_choice_at_every_step": forced}
