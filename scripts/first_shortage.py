"""Build a recovery scenario from residual SCO stock at the first FEFO rejection."""

import argparse
from collections import Counter
from datetime import date, timedelta
from fractions import Fraction
import json
from pathlib import Path

from rushproof import baseline, decision, oracle
from rushproof.report import plan_summary


def residual_lots(lots, plan):
    consumed = Counter()
    for line in plan:
        consumed[line["lot_id"]] += line["quantity"]
    return [
        {**lot, "quantity": lot["quantity"] - consumed[lot["id"]]}
        for lot in lots
        if lot["quantity"] > consumed[lot["id"]]
    ]


def make_scenario(snapshot, window_size=12, look_back=0):
    if not 1 <= window_size <= decision.MAX_ORDERS:
        raise ValueError(f"window size must be between 1 and {decision.MAX_ORDERS}")
    if not 0 <= look_back < window_size:
        raise ValueError("look-back must be less than the window size")
    orders = sorted(snapshot["orders"], key=lambda order: (order["ship_by"], order["id"]))
    plan = baseline.allocate(snapshot)
    result = plan_summary(snapshot, plan)
    rejected = set(result["rejected_order_ids"])
    first = next((index for index, order in enumerate(orders) if order["id"] in rejected), None)
    if first is None:
        raise ValueError("FEFO fulfilled all orders in the native snapshot")
    start = max(0, first - look_back)
    previous = {order["id"] for order in orders[:start]}
    residual = residual_lots(snapshot["lots"], (
        line for line in plan if line["order_id"] in previous
    ))
    window = orders[start:start + window_size]
    return {
        **snapshot,
        "orders": window,
        "lots": residual,
        "source": {
            **snapshot.get("source", {}),
            "cohort": {
                "selection": "window around first FEFO rejection in promise/ID order",
                "look_back": look_back,
                "available_orders": len(orders),
                "selected_orders": len(window),
                "first_rejection_id": orders[first]["id"],
                "first_rejection_ship_by": orders[first]["ship_by"],
                "prior_order_allocations_frozen": len(previous),
                "orders_after_window": len(orders) - start - len(window),
                "full_fefo_complete_orders": result["complete_orders"],
            },
        },
    }


def bottleneck_sku(snapshot):
    required_by = {}
    demand = Counter()
    shelf = timedelta(days=snapshot["min_shelf_life_days"])
    for order in snapshot["orders"]:
        demand.update(order["demand"])
        ship_by = date.fromisoformat(order["ship_by"])
        for sku in order["demand"]:
            required_by.setdefault(sku, set()).add(ship_by)

    eligible = Counter()
    for lot in snapshot["lots"]:
        arrival = date.fromisoformat(lot["available_on"])
        expiry = date.fromisoformat(lot["expires_on"])
        if any(arrival <= ship_by and expiry > ship_by + shelf
               for ship_by in required_by.get(lot["sku"], ())):
            eligible[lot["sku"]] += lot["quantity"]
    return max(demand, key=lambda sku: (Fraction(demand[sku], max(eligible[sku], 1)), sku))


def evaluate_horizon(snapshot, scenario, *, max_displaced=None):
    """Replay one optimized window and allocate the later queue with FEFO."""
    ordered = sorted(snapshot["orders"], key=lambda order: (order["ship_by"], order["id"]))
    prefix_count = scenario["source"]["cohort"]["prior_order_allocations_frozen"]
    frozen = {order["id"] for order in ordered[:prefix_count]}
    baseline_plan = baseline.allocate(snapshot)
    prior = [line for line in baseline_plan if line["order_id"] in frozen]
    selected = decision.allocate(scenario, max_displaced=max_displaced)
    suffix = baseline.allocate({
        **snapshot,
        "orders": ordered[prefix_count + len(scenario["orders"]):],
        "lots": residual_lots(scenario["lots"], selected),
    })
    combined = prior + selected + suffix
    violations = oracle.check_plan(snapshot, combined)
    if violations:
        raise ValueError(f"Horizon replay violates the independent checker: {violations}")
    original = plan_summary(snapshot, baseline_plan)
    optimized = plan_summary(snapshot, combined)
    sku = bottleneck_sku(snapshot)
    scarcity = plan_summary(snapshot, baseline.allocate(snapshot, priority_sku=sku))
    fields = ("complete_orders", "remaining_at_risk")
    return {
        "baseline": {key: original[key] for key in fields},
        "scarcity_tiebreak_fefo": {"bottleneck_sku": sku, **{key: scarcity[key] for key in fields}},
        "one_optimized_window_then_fefo": {key: optimized[key] for key in fields},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--orders", type=int, default=12)
    parser.add_argument("--look-back", type=int, default=0)
    parser.add_argument("--horizon-check", type=Path, help="Write the full follow-on FEFO comparison")
    parser.add_argument("--max-displaced", type=int, help="Limit wave displacements in the horizon replay")
    args = parser.parse_args()
    snapshot = json.loads(args.snapshot.read_text(encoding="utf-8"))
    scenario = make_scenario(snapshot, args.orders, args.look_back)
    if args.horizon_check:
        horizon = evaluate_horizon(snapshot, scenario, max_displaced=args.max_displaced)
        args.horizon_check.write_text(json.dumps(horizon, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(scenario, indent=2))


if __name__ == "__main__":
    main()
