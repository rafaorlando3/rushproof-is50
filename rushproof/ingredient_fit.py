"""Find exact ingredient shortfalls for a fixed group of dispatch deadlines."""
from collections import Counter, defaultdict
from datetime import date
from heapq import heappop, heappush

from rushproof.report import validate_snapshot


def _match_sku(demand, supply):
    """Assign each date's units from the earliest-expiring eligible lot."""
    arrivals = iter(sorted(supply))
    next_lot = next(arrivals, None)
    available = []
    assigned = 0
    first_short = None
    for (due, cutoff), units in sorted(demand.items()):
        while next_lot is not None and next_lot[0] <= due:
            _, expiry, quantity = next_lot
            heappush(available, (expiry, quantity))
            next_lot = next(arrivals, None)
        remaining = units
        while remaining and available:
            expiry, quantity = heappop(available)
            # The snapshot uses one shelf-life duration, so cutoffs increase
            # with due dates and expired lots never become eligible again.
            if expiry <= cutoff:
                continue
            take = min(remaining, quantity)
            assigned += take
            remaining -= take
            if quantity > take:
                heappush(available, (expiry, quantity - take))
        if remaining and first_short is None:
            first_short = due
    return assigned, first_short


def build_ingredient_fit(residual, *, scenario_id, protected_count):
    """Return the exact shortfall per ingredient after preserving fixed reservations.

    At each due date, an optimal assignment can use the earliest-expiring
    eligible unit. If that unit was assigned later, swap it with the longer-
    lasting unit used now. That replacement already arrived and still lasts
    long enough for the later demand. This exchange also holds for a prefix
    of dates. Batching the same choices avoids expanding inventory into units.
    """
    orders, lots, deadlines, stock_dates, _, _ = validate_snapshot(residual)
    demand = defaultdict(Counter)
    supply = defaultdict(list)
    for order_id, order in orders.items():
        for sku, quantity in order["demand"].items():
            demand[sku][deadlines[order_id]] += quantity
    for lot_id, lot in lots.items():
        if lot["sku"] in demand:
            supply[lot["sku"]].append((*stock_dates[lot_id], lot["quantity"]))

    shortages = []
    for sku, requirements in sorted(demand.items()):
        required = sum(requirements.values())
        assigned, first_short = _match_sku(requirements, supply[sku])
        if first_short is not None:
            shortages.append({
                "sku": sku, "required_units": required, "assignable_units": assigned,
                "shortfall_units": required - assigned, "first_short_date": first_short.isoformat(),
            })
    if not shortages:
        return None
    return {
        "scenario_id": scenario_id, "cohort_order_count": len(orders),
        "protected_count": protected_count, "ingredients": shortages,
    }


def _canonical_day(value):
    parsed = date.fromisoformat(value)
    if parsed.isoformat() != value:
        raise ValueError("Expected a canonical ingredient shortage date")
    return parsed


def valid_ingredient_fit(fit, *, scenario_id, as_of, ship_by, protected_count, fefo_count):
    """Check shape and scope. Replay recomputes each shortfall and date."""
    keys = {"scenario_id", "cohort_order_count", "protected_count", "ingredients"}
    if not isinstance(fit, dict) or fit.keys() != keys or fit["scenario_id"] != scenario_id:
        return False
    cohort, protected, ingredients = fit["cohort_order_count"], fit["protected_count"], fit["ingredients"]
    if (
        type(cohort) is not int or type(protected) is not int or protected != protected_count
        or type(fefo_count) is not int or not 1 <= cohort <= fefo_count - protected + 1
        or not isinstance(ingredients, list) or not ingredients
    ):
        return False
    fields = {"sku", "required_units", "assignable_units", "shortfall_units", "first_short_date"}
    last_sku = ""
    try:
        start, end = _canonical_day(as_of), _canonical_day(ship_by)
        for row in ingredients:
            if not isinstance(row, dict) or row.keys() != fields:
                return False
            sku = row["sku"]
            if not isinstance(sku, str) or sku <= last_sku or sku != sku.strip() or not sku.isprintable():
                return False
            need, assigned, shortage = row["required_units"], row["assignable_units"], row["shortfall_units"]
            if not all(type(count) is int for count in (need, assigned, shortage)):
                return False
            if not (0 <= assigned < need and shortage == need - assigned):
                return False
            if not start <= _canonical_day(row["first_short_date"]) <= end:
                return False
            last_sku = sku
    except (TypeError, ValueError):
        return False
    return True
