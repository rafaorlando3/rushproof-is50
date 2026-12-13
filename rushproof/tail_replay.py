"""Re-sequence the residual Monday baskets so the ones that need no PART004 ship first, changing as few lot
instructions as possible. Pure, standard library, dynamic programming over subsets.

Contract (shape of qa/tail.json):
* rows: list of {sku: units} in the initial (tied) order, units positive integers, sku a non-blank string.
* lots: {sku: [quantities of the eligible lots still on hand, in FEFO order]}, non-negative integers.
* customers: one non-blank customer id per row.
* sku: the component whose picking capacity is exhausted. Rows that need it ("consumers") wait.
Output ready_before_stop counts the baskets that can be picked before the stop. It does not claim shipment.
A single atomic FEFO queue serves every SKU: each basket takes, per SKU, the next units of that SKU's lot stream.
The new order must place every non-consumer before every consumer. A basket is changed when its lot split (lot index
and units for every SKU) differs from the split it gets in the initial order. Objective, lexicographic: fewest changed
baskets, then fewest distinct customers with a changed basket, then the smallest index sequence.

Proof: a basket's split depends only on which baskets precede it (the stream position of each SKU is the sum of their
demand), so the cost of appending a basket depends on the set already placed. The exact optimum is a shortest path on
subsets (with the set of affected customers carried in the state), and the lexicographic order is rebuilt greedily
along optimal moves. Cost O(2^n * customers states * n), refused above MAX_ROWS rows or MAX_STATES explored states, never with a partial
result. When the initial order already respects the partition it is returned at once: zero changes, and the identity is
the smallest index sequence of all.
"""
__all__ = ["solve", "TailRefused"]
MAX_ROWS = 16
MAX_STATES = 200_000   # explored (placed set, affected customers) states, refusal above it


class TailRefused(ValueError):
    """Invalid input or no feasible queue. The message names the cause."""


def _units(value, what, positive=True):
    if isinstance(value, bool) or not isinstance(value, int) or value < (1 if positive else 0):
        raise TailRefused(f"{what} must be a {'positive' if positive else 'non-negative'} integer")
    return value


def _check(rows, lots, customers, sku):
    if not isinstance(sku, str) or not sku.strip():
        raise TailRefused("sku must be non-blank text")
    if not isinstance(rows, list) or not rows:
        raise TailRefused("rows must be a non-empty list")
    if len(rows) > MAX_ROWS:
        raise TailRefused(f"more than {MAX_ROWS} rows, outside the exact subset search")
    if not isinstance(lots, dict) or not lots:
        raise TailRefused("lots must be a non-empty mapping")
    if not isinstance(customers, list) or len(customers) != len(rows):
        raise TailRefused("customers must list one id per row")
    for c in customers:
        if not isinstance(c, str) or not c.strip():
            raise TailRefused("customer ids must be non-blank text")
    stream = {}
    for s, qs in lots.items():
        if not isinstance(s, str) or not s.strip() or not isinstance(qs, list) or len(qs) > 1000:
            raise TailRefused("each lot entry must map a sku to a list of at most 1000 quantities")
        stream[s] = [_units(q, f"lot quantity of {s}", False) for q in qs]
    need = {}
    for i, row in enumerate(rows):
        if not isinstance(row, dict) or not row:
            raise TailRefused(f"row {i} must be a non-empty mapping of sku to units")
        for s, q in row.items():
            if s not in stream:
                raise TailRefused(f"row {i} needs {s}, which has no lots")
            need[s] = need.get(s, 0) + _units(q, f"row {i} units of {s}")
    for s, total in need.items():
        if total > sum(stream[s]):
            raise TailRefused(f"stock of {s} is insufficient: {total} needed, {sum(stream[s])} on hand")
    return stream


def _split(stream, start, qty):
    """Lot indices and units for the block [start, start + qty) of one SKU's stream."""
    out, pos, end = [], 0, start + qty
    for k, q in enumerate(stream):
        lo, hi = max(start, pos), min(end, pos + q)
        if hi > lo:
            out.append((k, hi - lo))
        pos += q
    return tuple(out)


def solve(rows, lots, customers, sku="04", max_states=MAX_STATES):
    stream = _check(rows, lots, customers, sku)
    _units(max_states, "max_states")
    if max_states > MAX_STATES:
        raise TailRefused(f"max_states cannot exceed {MAX_STATES}")
    n = len(rows)
    rows = [dict(r) for r in rows]
    consumers = {i for i in range(n) if sku in rows[i]}
    first = [i for i in range(n) if i not in consumers]

    def result(order, changed, explored):
        waiting = [i for i in order if i in consumers]
        changed_customers = sorted({customers[i] for i in changed})
        waiting_customers = sorted({customers[i] for i in waiting})
        return {"order": order, "changed": sorted(changed), "waiting": waiting,
                "ready_before_stop": len(first), "changed_customers": changed_customers,
                "waiting_customers": waiting_customers, "explored_states": explored,
                "counts": {"changed": len(changed), "changed_customers": len(changed_customers),
                           "waiting": len(waiting), "waiting_customers": len(waiting_customers)}}

    if all(i < j for i in first for j in consumers):
        return result(list(range(n)), [], 0)

    def picks(i, placed):
        return tuple(sorted((s, _split(stream[s], sum(rows[j].get(s, 0) for j in range(n) if placed >> j & 1), q))
                            for s, q in rows[i].items()))

    initial, mask = [], 0
    for i in range(n):
        initial.append(picks(i, mask))
        mask |= 1 << i
    cbit = {c: 1 << k for k, c in enumerate(sorted(set(customers)))}
    full = (1 << n) - 1
    first_mask = sum(1 << i for i in first)
    memo, explored = {}, [0]

    def allowed(placed):
        pool = [i for i in first if not placed >> i & 1] or [i for i in consumers if not placed >> i & 1]
        return sorted(pool)

    def best(placed, cm):
        """(changes still to come, distinct customers at the end) for the best completion."""
        key = (placed, cm)
        if key in memo:
            return memo[key]
        explored[0] += 1
        if explored[0] > max_states:
            raise TailRefused(f"more than {max_states} states explored, no result returned")
        if placed == full:
            value = (0, bin(cm).count("1"))
        else:
            options = []
            for i in allowed(placed):
                c = int(picks(i, placed) != initial[i])
                rest = best(placed | 1 << i, cm | (cbit[customers[i]] if c else 0))
                options.append((c + rest[0], rest[1]))
            value = min(options)
        memo[key] = value
        return value

    target = best(0, 0)
    order, changed, placed, cm, spent = [], [], 0, 0, 0
    while placed != full:
        for i in allowed(placed):
            c = int(picks(i, placed) != initial[i])
            nxt = cm | (cbit[customers[i]] if c else 0)
            rest = best(placed | 1 << i, nxt)
            if (spent + c + rest[0], rest[1]) == target:
                order.append(i)
                if c:
                    changed.append(i)
                placed, cm, spent = placed | 1 << i, nxt, spent + c
                break
    if placed & first_mask != first_mask or len(order) != n:
        raise TailRefused("internal reconstruction failed, no result returned")
    return result(order, changed, explored[0])
