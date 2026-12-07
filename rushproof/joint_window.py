"""Compute exact expiry and arrival limits for a fixed order group."""
from bisect import bisect_left
from datetime import date, timedelta

from rushproof.cohort_witness import find_cohort_witness
from rushproof.report import validate_snapshot

_DAY = timedelta(days=1)


def find_second_lot_window(residual, second_lot_id):
    """Give the last arrival and first expiry, each fixing the other tested date."""
    orders, lots, deadlines, stock_dates, as_of, _ = validate_snapshot(residual)
    if second_lot_id not in lots:
        raise ValueError("The second lot is missing from the residual snapshot")
    arrival, expiry = stock_dates[second_lot_id]
    if not as_of <= arrival < expiry or find_cohort_witness(residual) is None:
        return None

    lot = lots[second_lot_id]
    sku = lot["sku"]
    demand = [order for order in orders.values() if sku in order["demand"]]
    scope = {
        **residual,
        "orders": [{**order, "demand": {sku: order["demand"][sku]}} for order in demand],
        "lots": [row for row in lots.values() if row["sku"] == sku and row["id"] != second_lot_id],
    }
    if find_cohort_witness(scope) is not None:
        return None

    def fits(arrives, expires):
        proposed = {**lot, "available_on": arrives.isoformat(), "expires_on": expires.isoformat()}
        return find_cohort_witness({**scope, "lots": [*scope["lots"], proposed]}) is not None

    if not fits(arrival, expiry):
        raise RuntimeError("The projected second-receipt stock did not preserve feasibility")

    # Earlier arrival and later expiry only add eligibility. An arrival loses
    # eligibility after a dispatch day. An expiry earns it after the cutoff.
    dates = [deadlines[order["id"]] for order in demand]
    candidate_arrivals = sorted({arrival, *(due for due, _ in dates if arrival < due < expiry)})
    candidate_expiries = sorted({expiry, arrival + _DAY, *(
        cutoff + _DAY for _, cutoff in dates if arrival <= cutoff < expiry
    )})
    latest = candidate_arrivals[bisect_left(candidate_arrivals, True, key=lambda day: not fits(day, expiry)) - 1]
    earliest = candidate_expiries[bisect_left(candidate_expiries, True, key=lambda day: fits(arrival, day))]
    return {
        "latest_arrival_at_fixed_expiry": {"anchor_day": expiry.isoformat(), "limit_day": latest.isoformat()},
        "earliest_expiry_at_fixed_arrival": {"anchor_day": arrival.isoformat(), "limit_day": earliest.isoformat()},
    }


def find_later_second_expiry(residual, second_lot_id):
    """Find the first later expiry that completes an already-short order group."""
    orders, lots, deadlines, stock_dates, _, _ = validate_snapshot(residual)
    lot = lots[second_lot_id]
    arrival, tested_expiry = stock_dates[second_lot_id]
    sku = lot["sku"]
    # Advancing expiry changes eligibility only on the day after an eligible
    # dispatch cutoff. Units, availability and the rest of the stock stay fixed.
    dates = sorted({
        cutoff + _DAY for order_id, (due, cutoff) in deadlines.items()
        if sku in orders[order_id]["demand"] and arrival <= due and tested_expiry <= cutoff < date.max
    })
    if not dates:
        return None
    other_lots = [row for key, row in lots.items() if key != second_lot_id]

    def fits(expiry):
        revised = {**lot, "expires_on": expiry.isoformat()}
        return find_cohort_witness({**residual, "lots": [*other_lots, revised]}) is not None

    first = bisect_left(dates, True, key=fits)
    if first == len(dates):
        return None
    return {
        "tested_expiry_day": tested_expiry.isoformat(),
        "earliest_completing_expiry_day": dates[first].isoformat(),
    }
