"""A sufficient stock shortage proof for a fixed set of dispatch deadlines."""
from collections import Counter, defaultdict
from datetime import date
from unicodedata import normalize

from rushproof.report import validate_snapshot


def find_dispatch_constraint(residual, required_order_ids):
    """Return one verified deficit, or None when this bound offers no proof.

    Residual uses the normalized snapshot after existing lot reservations.
    Order demands are fixed and components cannot substitute for one another.
    A lot is eligible if it can serve any date in a component's deadline prefix.
    Summing each eligible lot only once can overestimate supply for those orders.
    A required quantity above that sum therefore proves infeasibility.
    """
    if isinstance(required_order_ids, (str, bytes)):
        return None
    try:
        required = set(required_order_ids)
        if not required:
            return None
        orders, lots, deadlines, stock_dates, _, _ = validate_snapshot(residual)
        if not required <= orders.keys():
            return None
        demand = defaultdict(Counter)
        counts = defaultdict(Counter)
        cutoffs = {}
        for order_id in required:
            order = orders[order_id]
            due, cutoff = deadlines[order_id]
            cutoffs[due] = cutoff
            for sku, units in order["demand"].items():
                demand[sku][due] += units
                counts[sku][due] += 1

        eligible_stock = defaultdict(list)
        for lot_id, lot in lots.items():
            if lot["sku"] in demand:
                available, expires = stock_dates[lot_id]
                eligible_stock[lot["sku"]].append((available, expires, lot["quantity"]))

        best, best_key = None, None
        for sku, due_units in demand.items():
            stock = eligible_stock[sku]
            counted = set()
            capacity = units = cohort = 0
            for due, quantity in sorted(due_units.items()):
                cutoff = cutoffs[due]
                for index, (available, expires, stock_units) in enumerate(stock):
                    if index not in counted and available <= due and expires > cutoff:
                        counted.add(index)
                        capacity += stock_units
                units += quantity
                cohort += counts[sku][due]
                if units <= capacity:
                    continue
                key = (capacity - units, due, sku)
                if best_key is None or key < best_key:
                    best_key = key
                    best = {
                        "scenario_id": "coverage_repair", "sku": sku, "demand_units": units,
                        "capacity_upper_bound": capacity, "cohort_order_count": cohort,
                        "ship_by_through": due.isoformat(),
                    }
        return best
    except (AttributeError, KeyError, TypeError, ValueError, OverflowError):
        # This optional certificate must never interfere with the simulation receipt.
        return None


def _canonical_date(value):
    if not isinstance(value, str):
        raise ValueError("Expected a canonical dispatch date")
    parsed = date.fromisoformat(value)
    if parsed.isoformat() != value:
        raise ValueError("Expected a canonical dispatch date")
    return parsed


def valid_dispatch_constraint(proof, *, scenario_id, as_of, ship_by):
    """Check the certificate shape and date scope before replaying its stock bound."""
    fields = {"scenario_id", "sku", "demand_units", "capacity_upper_bound", "cohort_order_count", "ship_by_through"}
    if not isinstance(proof, dict) or proof.keys() != fields or proof["scenario_id"] != scenario_id:
        return False
    sku = proof["sku"]
    if not isinstance(sku, str) or not sku or sku != sku.strip() or not sku.isprintable() or normalize("NFC", sku) != sku:
        return False
    demand, capacity, cohort = (proof[key] for key in ("demand_units", "capacity_upper_bound", "cohort_order_count"))
    if not all(type(value) is int for value in (demand, capacity, cohort)):
        return False
    if not (demand > capacity >= 0 and 1 <= cohort <= demand):
        return False
    try:
        return _canonical_date(as_of) <= _canonical_date(proof["ship_by_through"]) <= _canonical_date(ship_by)
    except ValueError:
        return False
