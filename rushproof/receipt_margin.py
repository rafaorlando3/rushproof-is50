"""Margins of one dedicated, already sized receipt for one SKU, with no reallocation. Pure, standard library.

receipt_margin(demand, arrival, expiry, policy_days)
* demand: {ISO day: positive units}, the orders this receipt alone must serve. The receipt is sized to their sum and
  counted once: no other lot is reassigned and no unit is shared with another receipt.
* arrival: ISO day the units are available for picking (not ship date, not ETA in transit unless the caller decides
  that ETA means available). A unit serves day d when arrival <= d.
* expiry: ISO expiry of the receipt. Strict rule: it serves day d when expiry > d + policy_days.
* policy_days: non-negative int, at most MAX_POLICY_DAYS.
Returns
* units: total units the receipt must carry.
* availability_slack_days = min over d of (d - arrival): how many days arrival may slip. Negative means a current
  failure on the earliest day.
* expiry_slack_days = min over d of (expiry - d - policy_days - 1): how many days expiry may move earlier.
  Negative means a current failure.
* latest_arrival and min_expiry: the thresholds that keep every day served.
* status: "fails" (some day fails now), "fragile" (all served now, some day fails under a 1-day shock) or "robust"
  (every day survives +1 day arrival and -1 day expiry together).
* current_failures, vulnerable_arrival_plus_1, vulnerable_expiry_minus_1, vulnerable_both: lists of days, each day
  once. The vulnerable lists hold only days served now, so fragility is never confused with a current failure.
  vulnerable_both is the simultaneous shock (+1 arrival and -1 expiry), the union of the two single shocks.
* days: per demand day, units and both slacks.
The two conditions are independent per day, so the simultaneous shock fails a day exactly when one single shock does.
Planning only: it does not authorize stock, a purchase or a dispatch, and a hypothetical receipt is not stock.
"""
from datetime import timedelta

from rushproof.receipt_window import MAX_POLICY_DAYS, WindowRefused, _day, _positive

__all__ = ["receipt_margin", "MarginRefused", "MAX_DAYS"]
MAX_DAYS = 400


class MarginRefused(WindowRefused):
    """Invalid input. The message names the cause."""


def receipt_margin(demand, arrival, expiry, policy_days):
    try:
        a = _day(arrival, "arrival")
        e = _day(expiry, "expiry")
        policy = _positive(policy_days, "policy_days", zero=True)
        if not isinstance(demand, dict) or not demand:
            raise MarginRefused("demand must be a non-empty mapping of ISO days to positive units")
        if len(demand) > MAX_DAYS:
            raise MarginRefused(f"more than {MAX_DAYS} demand days")
        rows = sorted((_day(k, f"demand day {k!r}"), _positive(v, f"demand on {k}")) for k, v in demand.items())
    except MarginRefused:
        raise
    except WindowRefused as exc:
        raise MarginRefused(str(exc)) from None
    if policy > MAX_POLICY_DAYS:
        raise MarginRefused(f"policy_days above {MAX_POLICY_DAYS}")
    days = [{"day": d.isoformat(), "units": q, "availability_slack": (d - a).days,
             "expiry_slack": (e - d).days - policy - 1} for d, q in rows]
    avail = min(x["availability_slack"] for x in days)
    keep = min(x["expiry_slack"] for x in days)
    failing = [x["day"] for x in days if x["availability_slack"] < 0 or x["expiry_slack"] < 0]
    served = [x for x in days if x["day"] not in failing]
    plus = [x["day"] for x in served if x["availability_slack"] < 1]
    minus = [x["day"] for x in served if x["expiry_slack"] < 1]
    both = [x["day"] for x in served if x["availability_slack"] < 1 or x["expiry_slack"] < 1]
    latest = rows[0][0]
    status = "fails" if failing else ("fragile" if both else "robust")
    return {"units": sum(q for _, q in rows), "availability_slack_days": avail, "expiry_slack_days": keep,
            "latest_arrival": latest.isoformat(),
            "min_expiry": _min_expiry(rows[-1][0], policy),
            "status": status, "current_failures": failing, "vulnerable_arrival_plus_1": plus,
            "vulnerable_expiry_minus_1": minus, "vulnerable_both": both, "days": days}


def _min_expiry(last, policy):
    try:
        return (last + timedelta(days=policy + 1)).isoformat()
    except OverflowError:
        raise MarginRefused("minimum expiry falls after 9999-12-31") from None
