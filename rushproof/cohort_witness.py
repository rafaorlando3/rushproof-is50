"""Build an exact, reproducible witness that two shipments fit the residual stock."""
from collections import defaultdict
from heapq import heappop, heappush

from rushproof.report import validate_snapshot


def _assign_sku(requirements, supply):
    """Return (order_id, lot_id, quantity) rows for one SKU, or None if it cannot fit.

    Orders are served by dispatch deadline, ties by order_id. Each order takes
    from the earliest-expiring lot that has already arrived and still lasts
    past its cutoff. Because the snapshot has a single minimum shelf life,
    cutoffs grow with deadlines, so a lot that is too short for one order is
    too short for every later one and can be discarded for good. Taking the
    earliest-expiring eligible unit is optimal by the same exchange argument
    used for the shortage count: any later use of that unit can be swapped with
    the longer-lasting unit used now. Lots are consumed in blocks, never
    expanded per unit.
    """
    arrivals = sorted(supply)  # (arrival, expiry, lot_id, quantity); lot_id is unique
    position = 0
    heap = []  # (expiry, arrival, lot_id): total order, so ties are stable
    remaining = {}
    rows = []
    for due, order_id, cutoff, units in sorted(requirements):
        while position < len(arrivals) and arrivals[position][0] <= due:
            arrival, expiry, lot_id, quantity = arrivals[position]
            heappush(heap, (expiry, arrival, lot_id))
            remaining[lot_id] = quantity
            position += 1
        need = units
        while need and heap:
            expiry, _, lot_id = heap[0]
            if expiry <= cutoff:
                heappop(heap)
                continue
            take = min(need, remaining[lot_id])
            rows.append((order_id, lot_id, take))
            remaining[lot_id] -= take
            need -= take
            if not remaining[lot_id]:
                heappop(heap)
        if need:
            return None
    return rows


def find_cohort_witness(residual):
    """Return allocation rows covering every residual order, or None.

    The residual snapshot already carries fixed orders and net stock, so each
    SKU is independent: orders are complete exactly when every SKU of the
    cohort fits. Rows are {order_id, lot_id, quantity}, sorted by
    (order_id, lot_id), and are accepted by plan_summary for the same snapshot.
    Cost is O((orders * SKUs + lots) log lots), independent of quantities.
    Invalid snapshots raise ValueError through validate_snapshot.
    """
    orders, lots, deadlines, stock_dates, _, _ = validate_snapshot(residual)
    demand = defaultdict(list)
    for order_id, order in orders.items():
        due, cutoff = deadlines[order_id]
        for sku, units in order["demand"].items():
            demand[sku].append((due, order_id, cutoff, units))
    supply = defaultdict(list)
    for lot_id, lot in lots.items():
        if lot["sku"] in demand:
            arrival, expiry = stock_dates[lot_id]
            supply[lot["sku"]].append((arrival, expiry, lot_id, lot["quantity"]))

    witness = []
    for sku in sorted(demand):
        rows = _assign_sku(demand[sku], supply[sku])
        if rows is None:
            return None
        witness.extend(rows)
    witness.sort(key=lambda row: (row[0], row[1]))
    return [
        {"order_id": order_id, "lot_id": lot_id, "quantity": quantity}
        for order_id, lot_id, quantity in witness
    ]
