"""Same daily lot consumption as chronological FEFO, fewer changed baskets. Pure, standard library.

Domain: one SKU with initial on-hand lots, no reserved picks or in-day receipts, every basket keeps its day, each day's units come from the FEFO stream of that day (lots by expiry,
then id, with the exact per-lot totals of chronological FEFO) cut into contiguous blocks in sequence order. A basket is
unchanged when its block equals its previous lot map. A basket may not end with an earlier minimum expiry than in
previous. solve() returns a plan only when it meets a per-day upper bound on unchanged baskets, otherwise it refuses.

Cost: the bound and the construction are polynomial in the number of baskets, except the exact filler, a subset-sum
dynamic program that is pseudo-polynomial in the day's units. Sizes are capped (MAX_UNITS, MAX_ORDERS, MULTI per day)
and larger inputs are refused instead of searched. If a bound cannot be attained by the construction, days of
up to daily_fefo.MAX_PER_DAY orders (12) can be certified by the exact O(n * 2**n) subset search instead.
The optimal flag refers to minimum changes under these constraints only. It certifies a capacity bound reached
by a concrete plan or an exact search for the day. It does not certify the shortest pick path or on-time shipping.
Use only when all same-day orders may be picked in any order and the full dispatch fits the day's capacity.
The input does not express original commitment priority within a dispatch day.
"""
from collections import Counter
from datetime import date
import re

from . import daily_fefo

__all__ = ["solve", "Refused"]
MULTI = 4
MAX_UNITS = 100_000
MAX_ORDERS = 5_000
RULES = {"strict": lambda d: d > 21, "inclusive": lambda d: d >= 21}


class Refused(ValueError):
    """Inconsistent input, or no proof of optimality. The message names the cause."""


def _civil(value, what):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise Refused(f"{what} must be a YYYY-MM-DD date")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise Refused(f"{what} is not a valid date")


def _units(value, what, positive=True):
    if isinstance(value, bool) or not isinstance(value, int) or value < (1 if positive else 0):
        raise Refused(f"{what} must be a {'positive' if positive else 'non-negative'} integer")
    return value


def _text(value, what):
    if not isinstance(value, str) or not value.strip() or value != value.strip():
        raise Refused(f"{what} must be non-blank text")
    return value


def _check(case):
    if not isinstance(case, dict) or set(case) != {"orders", "lots", "held", "policy"}:
        raise Refused("case must have exactly orders, lots, held and policy")
    if not isinstance(case["policy"], str) or case["policy"] not in RULES:
        raise Refused("policy must be strict or inclusive")
    rule = RULES[case["policy"]]
    if not isinstance(case["lots"], list) or not case["lots"]:
        raise Refused("lots must be a non-empty list")
    if not isinstance(case["orders"], list) or not case["orders"]:
        raise Refused("orders must be a non-empty list")
    lots = {}
    for lot in case["lots"]:
        if not isinstance(lot, dict) or set(lot) != {"id", "qty", "expiry"}:
            raise Refused("each lot needs exactly id, qty and expiry")
        lot_id = _text(lot["id"], "lot id")
        if lot_id in lots:
            raise Refused(f"lot {lot_id} repeats")
        lots[lot_id] = (_civil(lot["expiry"], f"expiry of {lot_id}"), _units(lot["qty"], f"stock of {lot_id}", False))
    if sum(q for _, q in lots.values()) > MAX_UNITS:
        raise Refused(f"more than {MAX_UNITS} units, outside the demonstrated size")
    held = case["held"]
    if not isinstance(held, dict):
        raise Refused("held must be a mapping")
    for k, v in held.items():
        if k not in lots:
            raise Refused(f"held names unknown lot {k}")
        if _units(v, f"hold of {k}", False) > lots[k][1]:
            raise Refused(f"hold of {k} exceeds its stock")
    if len(case["orders"]) > MAX_ORDERS:
        raise Refused(f"more than {MAX_ORDERS} orders, outside the demonstrated size")
    seen, orders, booked = set(), [], {k: 0 for k in lots}
    for o in case["orders"]:
        if not isinstance(o, dict) or set(o) != {"id", "day", "qty", "previous", "fefo"}:
            raise Refused("each order needs exactly id, day, qty, previous and fefo")
        oid = _text(o["id"], "order id")
        if oid in seen:
            raise Refused(f"order {oid} repeats")
        seen.add(oid)
        day = _civil(o["day"], f"day of {oid}")
        qty = _units(o["qty"], f"quantity of {oid}")
        for name in ("previous", "fefo"):
            m = o[name]
            if not isinstance(m, dict) or not m:
                raise Refused(f"order {oid} {name} must be a non-empty mapping")
            for k, v in m.items():
                if k not in lots:
                    raise Refused(f"order {oid} {name} names unknown lot {k}")
                _units(v, f"order {oid} {name} units of {k}")
            if sum(m.values()) != qty:
                raise Refused(f"order {oid} {name} must sum to its quantity")
        for k, v in o["previous"].items():
            if not rule((lots[k][0] - day).days):
                raise Refused(f"order {oid} previous uses lot {k}, not eligible on {day} under {case['policy']}")
            booked[k] += v
        orders.append((oid, day, qty, dict(o["previous"]), dict(o["fefo"])))
    for k, n in booked.items():
        if n > lots[k][1]:   # original stock, before any hold
            raise Refused(f"previous plan uses {n} units of {k}, more than its stock of {lots[k][1]}")
    if [d for _, d, *_ in orders] != sorted(d for _, d, *_ in orders):
        raise Refused("orders must be listed in chronological order")
    return lots, held, orders


def _fefo(lots, held, orders, policy):
    left = {k: q - held.get(k, 0) for k, (_, q) in lots.items()}
    order = sorted(lots, key=lambda k: (lots[k][0], k))
    out = {}
    for oid, day, qty, _, _ in orders:
        take, need = {}, qty
        for k in order:
            if need and left[k] and RULES[policy]((lots[k][0] - day).days):
                t = min(need, left[k])
                left[k] -= t
                take[k] = t
                need -= t
        if need:
            raise Refused(f"order {oid} cannot be covered by chronological FEFO with this stock")
        out[oid] = take
    return out


def _subset_fill(items, room):
    """Pick items (id, qty) whose total is exactly `room` if possible, else the largest total below it. DP on room."""
    if not room:
        return []
    # Each sum is visited once for reconstruction. No list of picked IDs per state.
    reachable = 1
    mask = (1 << (room + 1)) - 1
    parent = {}
    for oid, qty in items:
        new = ((reachable << qty) & mask) & ~reachable
        reachable |= new
        while new:
            bit = new & -new
            total = bit.bit_length() - 1
            parent[total] = (total - qty, oid)
            new ^= bit
        if reachable.bit_length() == room + 1:
            break
    total = reachable.bit_length() - 1
    picked = []
    while total:
        total, oid = parent[total]
        picked.append(oid)
    return picked[::-1]


def solve(case):
    lots, held, orders = _check(case)
    policy = case["policy"]
    canonical = _fefo(lots, held, orders, policy)
    for oid, *_, fefo in orders:
        if canonical[oid] != fefo:
            raise Refused(f"order {oid} fefo differs from chronological FEFO")
    lot_order = sorted(lots, key=lambda k: (lots[k][0], k))
    rank = {o[0]: index for index, o in enumerate(orders)}

    def minexp(m):
        return min(lots[k][0] for k in m)

    sequence, picks, bound_total, unchanged_total, proof = [], {}, 0, 0, []
    for day in sorted({d for _, d, *_ in orders}):
        todays = [o for o in orders if o[1] == day]
        totals = Counter()
        for *_, fefo in todays:
            totals.update(fefo)
        stream = [(k, totals[k]) for k in lot_order if totals[k]]
        cap = dict(stream)
        # Upper bound: an unchanged single-lot basket lies inside its lot's segment, so per lot at most the most
        # baskets whose quantities fit. A kept multi-lot basket uses its previous units of each lot. Take the best
        # over every subset of multi-lot baskets (at most MULTI per day, refused above that).
        multi = [o for o in todays if len(o[3]) > 1 and set(o[3]) <= set(cap)]
        if len(multi) > MULTI:
            raise Refused(f"{day}: {len(multi)} multi-lot previous baskets, outside the demonstrated domain")

        def fit_count(caps):
            n = 0
            for k, c in caps.items():
                s = 0
                for q in sorted(q for _, _, q, prev, _ in todays if list(prev) == [k]):
                    if s + q <= c:
                        s, n = s + q, n + 1
            return n
        bound = 0
        for mask in range(1 << len(multi)):
            caps = dict(cap)
            kept = [multi[i] for i in range(len(multi)) if mask >> i & 1]
            for o in kept:
                for k, v in o[3].items():
                    caps[k] -= v
            if all(v >= 0 for v in caps.values()):
                bound = max(bound, len(kept) + fit_count(caps))
        # Construction segment by segment: unchanged baskets first, an exact filler next, one straddler only when
        # no subset fills the gap. Multi-lot baskets are not kept, so a proof needs the bound reached without them.
        remaining = {o[0]: o for o in todays}
        seq, carry = [], 0
        for k, c in stream:
            room = max(0, c - carry)
            carry = max(0, carry - c)
            keep = sorted(((oid, o[2]) for oid, o in remaining.items() if list(o[3]) == [k]), key=lambda t: (t[1], rank[t[0]]))
            chosen, s = [], 0
            for oid, q in keep:
                if s + q <= room:
                    chosen.append(oid)
                    s += q
            for oid in chosen:
                del remaining[oid]
            eligible = sorted(((oid, o[2]) for oid, o in remaining.items() if minexp(o[3]) <= lots[k][0]),
                              key=lambda t: (minexp(remaining[t[0]][3]), rank[t[0]]))
            fill = _subset_fill(eligible, room - s)
            used = s + sum(remaining[oid][2] for oid in fill)
            for oid in fill:
                del remaining[oid]
            # Every complete block here uses the same lot. Keep the input queue order
            # within it, and leave a straddling block at the boundary.
            seq.extend(sorted(chosen + fill, key=rank.__getitem__))
            if used < room and remaining:
                o = min(remaining.values(), key=lambda o: (minexp(o[3]), o[2], rank[o[0]]))
                del remaining[o[0]]
                seq.append(o[0])
                carry += o[2] - (room - used)
        seq += [o[0] for o in sorted(remaining.values(), key=lambda o: (minexp(o[3]), rank[o[0]]))]
        qty = {o[0]: o[2] for o in todays}
        if sum(qty.values()) != sum(c for _, c in stream):
            raise Refused(f"{day} demand differs from FEFO consumption")

        def realize(order_ids):
            """Cut the day's stream into contiguous blocks without expanding units."""
            got, i, offset = {}, 0, 0
            for oid in order_ids:
                need, block = qty[oid], {}
                while need:
                    k, c = stream[i]
                    t = min(need, c - offset)
                    block[k] = block.get(k, 0) + t
                    need -= t
                    offset += t
                    if offset == c:
                        i, offset = i + 1, 0
                got[oid] = block
            return got

        def valid(got):
            return all(minexp(got[oid]) >= minexp(prev) and all(RULES[policy]((lots[k][0] - d).days) for k in got[oid])
                       for oid, d, q, prev, _ in todays)

        # A chronological plan meeting the bound needs no reorder at all.
        if sum(o[3] == o[4] for o in todays) == bound and valid(canonical):
            seq = [o[0] for o in todays]
        got = realize(seq)
        method = "capacity"
        capacity_bound = bound
        kept = sum(got[o[0]] == o[3] for o in todays)
        if not valid(got) or kept != bound:
            n = len(todays)
            if n > daily_fefo.MAX_PER_DAY:
                raise Refused(f"{day}: no certified sequence within the daily search limit")
            # The relaxed capacity bound can be unreachable for contiguous blocks.
            # The exact solver minimizes changes over all feasible sequences here.
            starts, names = [0], []
            for k, amount in stream:
                names.append(k)
                starts.append(starts[-1] + amount)

            def score(index, offset):
                _, _, amount, prior, _ = todays[index]
                split = daily_fefo._picks(starts, names, offset, amount)
                if minexp(split) < minexp(prior):
                    return n + 1
                return int(split != prior)

            size = daily_fefo._sizes([(rank[i], i, d, q, prev) for i, d, q, prev, _ in todays])
            try:
                indices = daily_fefo._search(n, size, score, limit=n + 1)
            except ValueError as exc:
                raise Refused(f"{day}: cannot maintain the previous expiry floor") from exc
            seq = [todays[j][0] for j in indices]
            got = realize(seq)
            kept = sum(got[o[0]] == o[3] for o in todays)
            if not valid(got) or kept > capacity_bound:
                raise Refused(f"{day}: exact witness and eligibility checks disagree")
            bound = kept
            method = "exact_subset"
        proof.append({"day": day.isoformat(), "baskets": len(todays), "unchanged": kept, "upper_bound": bound,
                      "capacity_bound": capacity_bound, "method": method, "stream": stream})
        bound_total += bound
        unchanged_total += kept
        sequence += seq
        picks.update(got)
    fefo_changed = sum(canonical[o[0]] != o[3] for o in orders)
    return {"sequence": sequence, "picks": picks, "changed": len(orders) - unchanged_total,
            "fefo_changed": fefo_changed, "proof": {"per_day": proof, "unchanged": unchanged_total,
                                                    "upper_bound": bound_total, "optimal": unchanged_total == bound_total}}
