"""Exact selection for a bounded warehouse cohort."""

from itertools import combinations

from rushproof import baseline
from rushproof.report import plan_summary


MAX_ORDERS = 14


def allocate(snapshot, *, max_displaced=None):
    """Search by decreasing cardinality, then minimize stock at risk.

    For a fixed selected set, process ship dates in order and consume the
    earliest eligible expiry per component. Exchanging that lot with any
    later-expiring eligible lot leaves the latter available for any later
    demand the former could meet. This exchange also cannot increase the
    unconsumed stock at risk. The order-set search remains combinatorial.
    An optional displacement cap protects orders already covered by FEFO.
    """
    orders = sorted(snapshot["orders"], key=lambda order: order["id"])
    if len(orders) > MAX_ORDERS:
        raise ValueError(f"Select at most {MAX_ORDERS} orders for the exact comparison")
    baseline_ids = set()
    if max_displaced is not None:
        if type(max_displaced) is not int or max_displaced < 0:
            raise ValueError("max_displaced must be a nonnegative integer")
        baseline_ids = {row["order_id"] for row in baseline.allocate(snapshot)}
    minimum = max(0, len(baseline_ids) - (max_displaced or 0))
    for count in range(len(orders), minimum - 1, -1):
        best = None
        best_remaining = None
        for selected in combinations(orders, count):
            if max_displaced is not None:
                selected_ids = {order["id"] for order in selected}
                if len(baseline_ids - selected_ids) > max_displaced:
                    continue
            subset = {**snapshot, "orders": list(selected)}
            plan = baseline.allocate(subset)
            score = plan_summary(subset, plan)
            if score["complete_orders"] != count:
                continue
            remaining = score["remaining_at_risk"]
            if best_remaining is None or remaining < best_remaining:
                best = plan
                best_remaining = remaining
        if best is not None:
            return best
    return []
