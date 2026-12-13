"""Frontier refinement for an individual receipt: keep more FEFO promises at the same total.

After the exchange selection, a dynamic program over the scarce SKUs proposes the plan that restores
the most FEFO-only orders (earliest due date first), with the fewest swaps, then the fewest units at
risk, then giving up the latest plan-only baskets. Its scope is the same request: no IDs or SKUs are
fixed, the scarce SKUs are derived from the residual stock. The program only proposes. Every proposal
is re-run through the native exact-set simulation and must pass the same guards as an exchange. When
a precondition of the stock model fails, the state bound is exceeded or no proposal passes, the
exchange selection is returned unchanged.
"""

from collections import Counter
from datetime import date, timedelta
from itertools import accumulate

# Deterministic bounds per request, independent of the clock.
FRONTIER_STATE_LIMIT = 8_192
FRONTIER_MAX_SKUS = 3
FRONTIER_REPLAYS = 4
FRONTIER_WORK_LIMIT = 120_000
# Bound preparation too. The suffix table needs quadratic space in the pool.
FRONTIER_POOL_LIMIT = 128
FRONTIER_INPUT_LIMIT = 1_024


def _scarce_skus(orders, eligible, caps, dues):
    """SKUs whose eligible demand due on or after some date exceeds the stock eligible on that date."""
    scarce = set()
    for day in sorted(caps):
        need = Counter()
        for oid in eligible:
            if dues[oid] >= day:
                need.update(orders[oid]["demand"])
        scarce |= {sku for sku, units in need.items() if units > caps[day][sku]}
    return sorted(scarce)


def frontier_proposals(inputs, selected, order_id, ship_by):
    """Ranked candidate order sets (extras without the target), or [] when the model does not apply."""
    if inputs is None or not selected["covered_by_same_input_fefo_only"]:
        return []
    lots, orders, free, days = inputs["lots"], inputs["orders"], inputs["free"], inputs["days"]
    if len(lots) + len(free) > FRONTIER_INPUT_LIMIT:
        return []
    as_of, through = date.fromisoformat(inputs["as_of"]), date.fromisoformat(inputs["risk_through"])
    current = set(selected["recovered_order_ids"])
    lost = set(selected["covered_by_same_input_fefo_only"])
    fefo = (current - set(selected["covered_by_candidate_only"])) | lost
    mandatory = (current & fefo) | {order_id}
    if not ((current | lost) - {order_id}) <= free:
        return []
    if any(ship_by.get(i) != orders[i]["ship_by"] for i in free | {order_id}):
        return []
    dues = {oid: date.fromisoformat(orders[oid]["ship_by"]) for oid in free | {order_id}}
    first = min(dues.values())
    # Model preconditions: every lot an order could use is on hand by the first date and expires inside
    # the risk window, so eligibility pools are nested by date and risk falls by exactly the units shipped.
    shelf = timedelta(days=days)
    usable = [l for l in lots if date.fromisoformat(l["expires_on"]) > first + shelf]
    if any(date.fromisoformat(l["available_on"]) > first for l in usable):
        return []
    if any(not as_of <= date.fromisoformat(l["expires_on"]) <= through for l in usable):
        return []
    caps = {}
    for day in sorted(set(dues.values())):
        stock = Counter()
        for lot in lots:
            if date.fromisoformat(lot["expires_on"]) > day + shelf:
                stock[lot["sku"]] += lot["quantity"]
        caps[day] = stock
    demand = {oid: Counter(orders[oid]["demand"]) for oid in dues}
    eligible = {oid for oid in free if not demand[oid] - caps[dues[oid]]}
    if not ((current | lost) - {order_id}) <= eligible:
        return []
    if len(eligible - mandatory) > FRONTIER_POOL_LIMIT:
        return []
    scarce = _scarce_skus(orders, eligible | {order_id}, caps, dues)
    last = max(dues[oid] for oid in eligible | {order_id})
    if len(scarce) > FRONTIER_MAX_SKUS or any(caps[d][s] != caps[first][s] for d in caps if d <= last for s in scarce):
        return []
    limits = tuple(caps[first][s] - sum(demand[o][s] for o in mandatory) for s in scarce)
    if min(limits, default=0) < 0:
        return []
    others = current - mandatory
    slots = len(others)
    earliest_lost = min((dues[o] for o in lost), default=None)
    pool = sorted(eligible - mandatory, key=lambda o: (dues[o], o))
    total_units = sum(l["quantity"] for l in lots if as_of <= date.fromisoformat(l["expires_on"]) <= through)
    fixed_units = sum(sum(demand[o].values()) for o in mandatory)
    risk_now = selected["after"]["remaining_at_risk"]

    # Capacity pruning (a necessary bound, never a relaxation of the guards): for every suffix of the pool
    # and every number of open slots, the least scarce units those slots could use, per SKU and summed.
    uses = [tuple(demand[o][s] for s in scarce) for o in pool]
    cheapest = []
    for start in range(len(pool) + 1):
        rows = [sorted(u[k] for u in uses[start:]) for k in range(len(scarce))]
        rows.append(sorted(sum(u) for u in uses[start:]))
        cheapest.append([list(accumulate(r, initial=0)) for r in rows])
    total_limit = sum(limits)

    def can_finish(state, start):
        open_slots = slots - state[1]
        table = cheapest[start]
        if open_slots >= len(table[-1]):
            return False
        return (all(state[0][k] + table[k][open_slots] <= limits[k] for k in range(len(scarce)))
                and sum(state[0]) + table[-1][open_slots] <= total_limit)

    # State: scarce usage, count, FEFO restored, earliest-day restored, swaps.
    # Value: (units shipped, -sum of ordinals of kept plan-only baskets, bit mask): heavier first, then the
    # plan that keeps earlier baskets, then a fixed bit order.
    dp = {(tuple(0 for _ in scarce), 0, 0, 0, 0): (0, 0, 0)}
    work = 0
    for pos, oid in enumerate(pool):
        if pos and dues[oid] != dues[pool[pos - 1]]:
            least = sum(dues[o] <= dues[pool[pos - 1]] for o in others)
            dp = {k: v for k, v in dp.items() if k[1] >= least}
        dp = {k: v for k, v in dp.items() if k[1] == slots or can_finish(k, pos)}
        use = uses[pos]
        weight = sum(demand[oid].values())
        restored, early = int(oid in lost), int(oid in lost and dues[oid] == earliest_lost)
        added = int(oid not in current)
        kept_late = dues[oid].toordinal() if oid in others else 0
        for (u, n, g, h, z), (heavy, late, mask) in list(dp.items()):
            work += 1
            nu = tuple(a + b for a, b in zip(u, use))
            if n + 1 > slots or any(a > b for a, b in zip(nu, limits)):
                continue
            key = (nu, n + 1, g + restored, h + early, z + added)
            value = (heavy + weight, late - kept_late, mask | (1 << pos))
            if value > dp.get(key, (-1, 0, 0)):
                dp[key] = value
        if len(dp) > FRONTIER_STATE_LIMIT or work > FRONTIER_WORK_LIMIT:
            return []
    if pool:
        least = sum(dues[o] <= dues[pool[-1]] for o in others)
        dp = {k: v for k, v in dp.items() if k[1] >= least}

    ranked = []
    for (u, n, g, h, z), (weight, late, mask) in dp.items():
        if n != slots or g == 0:
            continue
        risk = total_units - fixed_units - weight
        if risk < risk_now:
            ids = frozenset(pool[i] for i in range(len(pool)) if mask >> i & 1)
            removed_dates = sorted((dues[o] for o in others - ids), reverse=True)
            ranked.append(((-g, -h, z, risk, [-d.toordinal() for d in removed_dates], sorted(ids)),
                           frozenset((mandatory - {order_id}) | ids)))
    ranked.sort(key=lambda item: item[0])
    seen, out = set(), []
    for _, extras in ranked:
        if len(out) == FRONTIER_REPLAYS:
            break
        if extras not in seen:
            seen.add(extras)
            out.append(extras)
    return out
