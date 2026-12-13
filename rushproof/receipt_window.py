"""Minimum single-SKU replenishment and its arrival/expiry windows. Pure, standard library.

receipt_window(demand, lots, start, policy_days) -> {"quantity": int, "windows": [{"arrival", "min_expiry"}, ...]}
* demand: {ISO day: positive units}, every day on or after start. It already includes the orders to restore.
* lots: [[ISO expiry, positive qty], ...], all on hand from start.
* policy_days: non-negative int. A unit with expiry e serves demand on day d when e > d + policy_days.
* A new lot of Q units arriving on day a with expiry e serves day d when a <= d and e > d + policy_days.
Every eligible reallocation is allowed (any unit of any lot may serve any eligible day).

Proof. Write L(e) = e - policy_days - 1 for the last day a unit can serve. Original lots serve the day interval
[start, L(e)], the new one [a, L(e_new)] = W. Supply and demand form a transportation problem, feasible iff Hall holds:
for every set T of demand days, demand(T) <= supply of the lots eligible for some day of T. Originals are eligible for
T exactly when L(e) >= min T, so with S(x) = original units with L(e) >= x the conditions reduce to
 (i) demand(days >= x) <= S(x) + Q, for every x (T meets W; the worst T for a given min is every day >= x)
 (ii) demand(days >= x outside W) <= S(x), for every x (T avoids W).
(i) gives the minimum quantity Q* = max(0, max_x demand(>= x) - S(x)). No window can do with less, and arrival on
start with an unbounded expiry meets (ii). (ii) does not involve Q, so for each arrival a the minimum expiry is the
smallest L with (ii) true for W = [a, L]. It is monotone in L, so it is found by bisection over [a, last demand day].
Arrivals for which even L = last day fails are impossible and left out. min_expiry = L + policy_days + 1.
Arrival and expiry are separate: arrival limits from below, expiry from above. Only days from start to the last demand
day are scanned, refused above MAX_SPAN_DAYS. policy_days above MAX_POLICY_DAYS is refused, and any arrival or
minimum expiry that falls outside the calendar (after 9999-12-31) is refused with WindowRefused, never OverflowError.
Planning windows are technical: an arrival in the past is not a dispatch.
"""
import re
from datetime import date, timedelta

__all__ = ["receipt_window", "WindowRefused", "MAX_SPAN_DAYS", "MAX_LOTS", "MAX_POLICY_DAYS"]
MAX_SPAN_DAYS = 400
MAX_LOTS = 1000
MAX_POLICY_DAYS = 3650
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


class WindowRefused(ValueError):
    """Invalid input. The message names the cause."""


def _day(value, what):
    if not isinstance(value, str) or not _DAY.fullmatch(value):
        raise WindowRefused(f"{what} must be a YYYY-MM-DD date")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise WindowRefused(f"{what} is not a real calendar date") from None


def _positive(value, what, zero=False):
    if isinstance(value, bool) or not isinstance(value, int) or value < (0 if zero else 1):
        raise WindowRefused(f"{what} must be a {'non-negative' if zero else 'positive'} integer")
    return value


def _shift(first, days, what):
    try:
        return (first + timedelta(days=days)).isoformat()
    except OverflowError:
        raise WindowRefused(f"{what} falls after 9999-12-31") from None


def receipt_window(demand, lots, start, policy_days):
    first = _day(start, "start")
    policy = _positive(policy_days, "policy_days", zero=True)
    if policy > MAX_POLICY_DAYS:
        raise WindowRefused(f"policy_days above {MAX_POLICY_DAYS}")
    if not isinstance(demand, dict):
        raise WindowRefused("demand must map ISO days to positive units")
    need = {}
    for k, v in demand.items():
        d = _day(k, f"demand day {k!r}")
        if d < first:
            raise WindowRefused(f"demand day {k} precedes start {start}: no retroactive dispatch")
        need[(d - first).days] = _positive(v, f"demand on {k}")
    if not isinstance(lots, list) or len(lots) > MAX_LOTS:
        raise WindowRefused(f"lots must be a list of at most {MAX_LOTS} [expiry, quantity] pairs")
    last_serve = []
    for k, lot in enumerate(lots):
        if not isinstance(lot, (list, tuple)) or len(lot) != 2:
            raise WindowRefused(f"lot {k} must be [expiry, quantity]")
        e = _day(lot[0], f"lot {k} expiry")
        last_serve.append(((e - first).days - policy - 1, _positive(lot[1], f"lot {k} quantity")))
    if not need:
        return {"quantity": 0, "windows": []}
    span = max(need) + 1
    if span > MAX_SPAN_DAYS:
        raise WindowRefused(f"demand spans {span} days, above {MAX_SPAN_DAYS}")
    dem = [need.get(i, 0) for i in range(span)]
    supply = [sum(q for L, q in last_serve if L >= x) for x in range(span)]
    tail = [0] * (span + 1)
    for x in range(span - 1, -1, -1):
        tail[x] = tail[x + 1] + dem[x]
    quantity = max(0, max(tail[x] - supply[x] for x in range(span)))
    if quantity == 0:
        return {"quantity": 0, "windows": []}

    def covered(a, L):
        """Condition (ii) for W = [a, L]."""
        outside = 0
        for x in range(span - 1, -1, -1):
            if not a <= x <= L:
                outside += dem[x]
            if outside > supply[x]:
                return False
        return True

    windows = []
    for a in range(span):
        if not covered(a, span - 1):
            continue
        lo, hi = a, span - 1
        while lo < hi:
            mid = (lo + hi) // 2
            if covered(a, mid):
                hi = mid
            else:
                lo = mid + 1
        windows.append({"arrival": _shift(first, a, "arrival"),
                        "min_expiry": _shift(first, lo + policy + 1, "minimum expiry")})
    return {"quantity": quantity, "windows": windows}
