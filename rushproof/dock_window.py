"""Recover lost orders of one SKU with one extra lot by swapping lots, never days. Pure, standard library.

dock_window(donors, losses, arrival, expiry, quantity, policy_days)
* donors: [[id, ISO ship day, units], ...] orders that hold the whole original lot. The caller guarantees that this
  lot is fully reserved to them and eligible for every day of the horizon, so freeing a donor unit frees one unit for
  any loss.
* losses: [[id, ISO ship day, units], ...] orders to recover. Ids are unique across both lists, lists are small.
* arrival, expiry, quantity: the extra lot, available for dispatch from the start of arrival (transit and dock delay
  already included by the caller), strict rule expiry > day + policy_days.
Ship days never move. A unit of the extra lot can go to an order on day d when arrival <= d and expiry > d + policy.

Planned view (decide from the start, knowing the future arrival): recover ALL losses. A loss either takes the extra
lot directly (if eligible) or takes original units freed by donors that switch to the extra lot. With D = loss units
that can take the extra lot directly and N = total loss units, every feasible plan uses N extra units, so it needs
N <= quantity, and donors must free N - D' units where D' <= D is the direct part. Freed units can only come from
donors eligible for the extra lot. Hence: feasible iff N <= quantity and N - D <= eligible donor units. The fewest
donors is reached by taking D' = D and k donors, k the smallest count whose k largest eligible quantities cover
N - D (a lower bound by ordered capacity, met by construction). Splits: the witness first looks for k eligible donors
whose quantities add up exactly to N - D, so no line is split. That search is exhaustive up to MAX_SPLIT_SEARCH
combinations (split_search "exhaustive"), then one line is split only if no such k-set exists. Above the cap the
witness takes the k - 1 largest and the smallest donor that covers the rest (split_search "bounded"), and a split there
is not proven necessary. Minimizing splits never raises the number of orders or of moved units.
decide_by is the first ship day touched by this witness: the decision must be taken at the start of that day, before
its dispatch. It is a deadline for this plan, not an authorization and not a globally optimal date. last_swap_day is
the last ship day at which a donor switches. Freed units are consumed before the extra lot arrives whenever a loss
ships before arrival: that is a conditional commitment, valid only if the extra lot really arrives.

Wait view (no anticipation): nothing changes before arrival. Losses and donors with ship day < arrival follow the
paired plan, so those losses are gone. At the start of arrival day, before dispatch, the remaining losses are checked
with the remaining donors under the same rule.

Both views are conditional projections on hypothetical dates and expiry. They do not validate stock, reservations or
receipt. Refusals raise DockRefused (a WindowRefused) with the cause.
"""
from itertools import combinations

from rushproof.receipt_window import MAX_POLICY_DAYS, WindowRefused, _day, _positive

__all__ = ["dock_window", "DockRefused", "MAX_RECORDS", "MAX_SPLIT_SEARCH"]
MAX_RECORDS = 500
MAX_SPLIT_SEARCH = 200_000


class DockRefused(WindowRefused):
    """Invalid input. The message names the cause."""


def _records(rows, name, seen):
    if not isinstance(rows, list) or len(rows) > MAX_RECORDS:
        raise DockRefused(f"{name} must be a list of at most {MAX_RECORDS} [id, day, units] records")
    out = []
    for k, row in enumerate(rows):
        if not isinstance(row, (list, tuple)) or len(row) != 3:
            raise DockRefused(f"{name} record {k} must be [id, ISO day, units]")
        rid = row[0]
        if not isinstance(rid, str) or not rid.strip() or rid != rid.strip():
            raise DockRefused(f"{name} record {k} id must be non-blank text without surrounding spaces")
        if rid in seen:
            raise DockRefused(f"id {rid} appears twice")
        seen.add(rid)
        out.append((rid, _day(row[1], f"day of {rid}"), _positive(row[2], f"units of {rid}")))
    return out


def _plan(donors, losses, arrival, expiry, quantity, policy):
    ok = lambda d: arrival <= d and (expiry - d).days > policy      # day difference, no calendar overflow
    need = sum(q for _, _, q in losses)
    direct = [(i, q) for i, d, q in losses if ok(d)]
    through = need - sum(q for _, q in direct)
    eligible = sorted(((i, d, q) for i, d, q in donors if ok(d)), key=lambda x: (-x[2], -x[1].toordinal(), x[0]))
    capacity = sum(q for _, _, q in eligible)
    if not losses:
        return {"feasible": True, "reason": None, "units_needed": 0, "direct": [], "swaps": [],
                "orders_changed": 0, "units_moved": 0, "lower_bound_orders": 0, "decide_by": None,
                "last_swap_day": None, "eligible_donor_units": capacity, "splits": 0, "split_search": "not_needed"}
    reason = None
    if need > quantity:
        reason = f"losses need {need} units, the extra lot has {quantity}"
    elif through > capacity:
        reason = f"{through} units must be freed, eligible donors hold {capacity}"
    if reason:
        return {"feasible": False, "reason": reason, "units_needed": need, "direct": [], "swaps": [],
                "orders_changed": None, "units_moved": None, "lower_bound_orders": None, "decide_by": None,
                "last_swap_day": None, "eligible_donor_units": capacity, "splits": None, "split_search": None}
    caps = [q for _, _, q in eligible]
    bound = next(k for k in range(len(caps) + 1) if sum(caps[:k]) >= through)
    chosen, search = None, "not_needed"
    if bound:
        search, tried = "exhaustive", 0
        for combo in combinations(eligible, bound):
            tried += 1
            if tried > MAX_SPLIT_SEARCH:
                search = "bounded"
                break
            if sum(q for _, _, q in combo) == through:
                chosen = list(combo)
                break
    if chosen is None:
        chosen = list(eligible[:max(0, bound - 1)])
        left = through - sum(q for _, _, q in chosen)
        if left > 0:
            rest = [x for x in eligible[len(chosen):] if x[2] >= left]
            chosen.append(min(rest, key=lambda x: (x[2], -x[1].toordinal(), x[0])))
    swaps = []
    for k, (i, d, q) in enumerate(chosen):
        take = q if k < len(chosen) - 1 else through - sum(x[2] for x in chosen[:-1])
        swaps.append([i, d.isoformat(), take, take < q])
    touched = [d for _, d, _ in losses] + [d for _, d, _ in chosen]
    return {"feasible": True, "reason": None, "units_needed": need,
            "direct": [[i, q] for i, q in direct], "swaps": swaps, "orders_changed": len(swaps),
            "units_moved": through, "lower_bound_orders": bound,
            "decide_by": min(touched).isoformat(),
            "last_swap_day": max(d for _, d, _ in chosen).isoformat() if chosen else None,
            "eligible_donor_units": capacity, "splits": sum(1 for s in swaps if s[3]), "split_search": search}


def dock_window(donors, losses, arrival, expiry, quantity, policy_days):
    seen = set()
    try:
        dn = _records(donors, "donors", seen)
        ls = _records(losses, "losses", seen)
        a = _day(arrival, "arrival")
        e = _day(expiry, "expiry")
        qty = _positive(quantity, "quantity")
        policy = _positive(policy_days, "policy_days", zero=True)
    except DockRefused:
        raise
    except WindowRefused as exc:
        raise DockRefused(str(exc)) from None
    if policy > MAX_POLICY_DAYS:
        raise DockRefused(f"policy_days above {MAX_POLICY_DAYS}")
    planned = _plan(dn, ls, a, e, qty, policy)
    gone = sorted(i for i, d, _ in ls if d < a)
    rest = [x for x in ls if x[1] >= a]
    waiting = _plan([x for x in dn if x[1] >= a], rest, a, e, qty, policy)
    waiting.update({"decision_day": arrival, "lost_before_arrival": gone,
                    "remaining": sorted(i for i, _, _ in rest), "all_still_possible": not gone and waiting["feasible"]})
    return {"basis": "conditional projection on hypothetical arrival and expiry, stock not validated",
            "planned": planned, "wait_for_arrival": waiting}
