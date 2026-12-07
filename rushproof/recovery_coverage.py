"""Prioritize whole baskets by their claim on scarce residual supply."""

from collections import Counter, defaultdict
from datetime import date, timedelta
from fractions import Fraction


def _lots_by_sku(snapshot):
    lots_by_sku = defaultdict(list)
    for lot in snapshot["lots"]:
        available = date.fromisoformat(lot["available_on"])
        expires = date.fromisoformat(lot["expires_on"])
        lots_by_sku[lot["sku"]].append((available, expires, lot["quantity"]))
    return lots_by_sku


def _eligible_units(lots, due, cutoff):
    return sum(units for available, expires, units in lots
               if available <= due and expires > cutoff)


def scarcity_priority(snapshot):
    """Return a deterministic order priority for the eligible residual pool."""
    lots_by_sku = _lots_by_sku(snapshot)
    shelf = timedelta(days=snapshot["min_shelf_life_days"])
    demand_by_sku = Counter()
    eligible = []
    for order in snapshot["orders"]:
        due = date.fromisoformat(order["ship_by"])
        cutoff = due + shelf
        demand = order["demand"]
        if all(_eligible_units(lots_by_sku[sku], due, cutoff) >= required
               for sku, required in demand.items()):
            demand_by_sku.update(demand)
            eligible.append(order)

    weights = {
        sku: Fraction(demand, sum(units for _, _, units in lots_by_sku[sku]) ** 2)
        for sku, demand in demand_by_sku.items()
    }
    # Orders excluded here fail atomically under the allocator, leaving stock untouched.
    return {
        order["id"]: sum(required * weights[sku] for sku, required in order["demand"].items())
        for order in eligible
    }


def eligible_capacity_priority(snapshot):
    """Score each feasible basket by the fraction it needs of each ingredient."""
    lots_by_sku = _lots_by_sku(snapshot)
    shelf = timedelta(days=snapshot["min_shelf_life_days"])
    priorities = {}
    for order in sorted(snapshot["orders"], key=lambda order: order["id"]):
        due = date.fromisoformat(order["ship_by"])
        cutoff = due + shelf
        demand = order["demand"]
        supply = {sku: _eligible_units(lots_by_sku[sku], due, cutoff) for sku in demand}
        if all(supply[sku] >= required for sku, required in demand.items()):
            priorities[order["id"]] = sum(Fraction(required, supply[sku])
                                          for sku, required in demand.items())
    return priorities
