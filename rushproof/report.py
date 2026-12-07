"""Validate complete-order allocation and compare plans under one objective."""

from collections import Counter, defaultdict
from datetime import date, timedelta

from rushproof.explain import explain


def _identifier(value, description):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{description} must be a nonempty string")
    return value


def _units(value, description, minimum=1):
    if type(value) is not int or value < minimum:
        raise ValueError(f"{description} must be an integer >= {minimum}")
    return value


def _day(value, description):
    if not isinstance(value, str):
        raise ValueError(f"{description} must use YYYY-MM-DD")
    parsed = date.fromisoformat(value)
    if parsed.isoformat() != value:
        raise ValueError(f"{description} must use YYYY-MM-DD")
    return parsed


def _index(rows, description):
    if not isinstance(rows, list):
        raise ValueError(f"{description} must be a list")
    entries = {}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError(f"{description} entries must be objects")
        key = _identifier(row["id"], f"{description} ID")
        if key in entries:
            raise ValueError(f"duplicate {description} ID: {key}")
        entries[key] = row
    return entries


def validate_snapshot(snapshot):
    """Validate the shared contract before invoking independent solvers."""
    as_of = _day(snapshot["as_of"], "as_of")
    risk_through = _day(snapshot["risk_through"], "risk_through")
    if risk_through < as_of:
        raise ValueError("risk_through precedes as_of")
    shelf_life = _units(snapshot["min_shelf_life_days"], "min_shelf_life_days", 0)
    orders = _index(snapshot["orders"], "order")
    lots = _index(snapshot["lots"], "lot")
    deadlines = {}
    for key, order in orders.items():
        ship_by = _day(order["ship_by"], f"ship_by for {key}")
        demand = order["demand"]
        if ship_by < as_of or not isinstance(demand, dict) or not demand:
            raise ValueError(f"invalid dispatch date or empty demand for {key}")
        for sku, quantity in demand.items():
            _identifier(sku, "demand SKU")
            _units(quantity, f"{key}/{sku} demand")
        deadlines[key] = (ship_by, ship_by + timedelta(days=shelf_life))
    stock_dates = {}
    for key, lot in lots.items():
        _identifier(lot["sku"], "lot SKU")
        _units(lot["quantity"], f"{key} stock")
        available = _day(lot["available_on"], f"available_on for {key}")
        expires = _day(lot["expires_on"], f"expires_on for {key}")
        stock_dates[key] = (available, expires)
    return orders, lots, deadlines, stock_dates, as_of, risk_through


def plan_summary(snapshot, plan):
    """Reconcile inventory and demands from the raw allocation lines."""
    orders, lots, deadlines, stock_dates, as_of, risk_through = validate_snapshot(snapshot)
    if not isinstance(plan, list):
        raise ValueError("plan must be a list")
    usage = Counter()
    allocations = defaultdict(Counter)
    seen_pairs = set()
    for row in plan:
        if not isinstance(row, dict) or set(row) != {"order_id", "lot_id", "quantity"}:
            raise ValueError("allocation must contain order_id, lot_id and quantity")
        order_id = row["order_id"]
        lot_id = row["lot_id"]
        quantity = _units(row["quantity"], "allocation")
        pair = (order_id, lot_id)
        if pair in seen_pairs:
            raise ValueError(f"duplicate allocation pair: {order_id}/{lot_id}")
        seen_pairs.add(pair)
        if order_id not in orders or lot_id not in lots:
            raise ValueError(f"unknown order or lot in allocation: {order_id}/{lot_id}")
        available, expires = stock_dates[lot_id]
        ship_by, expiry_cutoff = deadlines[order_id]
        if available > ship_by or expires <= expiry_cutoff:
            raise ValueError(f"ineligible lot for order: {order_id}/{lot_id}")
        usage[lot_id] += quantity
        if usage[lot_id] > lots[lot_id]["quantity"]:
            raise ValueError(f"lot oversubscribed: {lot_id}")
        allocations[order_id][lots[lot_id]["sku"]] += quantity
    for order_id, demand in allocations.items():
        if dict(demand) != orders[order_id]["demand"]:
            raise ValueError(f"allocation is not exactly the full order: {order_id}")

    risk_lots = [
        key for key, (_, expiry) in stock_dates.items() if as_of <= expiry <= risk_through
    ]
    return {
        "complete_orders": len(allocations),
        "remaining_at_risk": sum(lots[key]["quantity"] - usage[key] for key in risk_lots),
        "accepted_order_ids": sorted(allocations),
        "rejected_order_ids": sorted(orders.keys() - allocations.keys()),
        "allocations": plan,
    }


def compare(snapshot, baseline_plan, candidate_plan, optimum, source):
    baseline = plan_summary(snapshot, baseline_plan)
    candidate = plan_summary(snapshot, candidate_plan)
    comparison = {
        "additional_complete_orders": candidate["complete_orders"] - baseline["complete_orders"],
        "fewer_units_remaining_at_risk": baseline["remaining_at_risk"] - candidate["remaining_at_risk"],
    }
    comparison["improved"] = (
        comparison["additional_complete_orders"], comparison["fewer_units_remaining_at_risk"]
    ) > (0, 0)
    oracle = None
    if optimum is not None:
        oracle = {
            "complete_orders": optimum[0],
            "remaining_at_risk": optimum[1],
            "candidate_matches": (
                candidate["complete_orders"], candidate["remaining_at_risk"]
            ) == tuple(optimum),
        }
    return {
        "source": source,
        "baseline": baseline,
        "candidate": candidate,
        "oracle": oracle,
        "comparison": comparison,
        "explanation": explain(snapshot, baseline_plan, candidate_plan),
    }
