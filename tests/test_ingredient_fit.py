"""Check the production sweep against independent unit matching."""
from collections import Counter
from copy import deepcopy
from datetime import date, timedelta
from random import Random
import unittest

from rushproof.ingredient_fit import build_ingredient_fit, valid_ingredient_fit


def day(offset):
    return (date(2026, 12, 11) + timedelta(days=offset)).isoformat()


def residual(orders, lots, shelf_life=0):
    return {
        "as_of": day(0), "risk_through": day(20), "min_shelf_life_days": shelf_life,
        "orders": [
            {"id": f"O{index}", "ship_by": day(due), "demand": demand}
            for index, (due, demand) in enumerate(orders)
        ],
        "lots": [
            {"id": f"L{index}", "sku": sku, "quantity": units,
             "available_on": day(arrival), "expires_on": day(expiry)}
            for index, (sku, arrival, expiry, units) in enumerate(lots)
        ],
    }


def maximum_matching(requests, lots, shelf_life):
    """Match individual units by augmenting paths with no deadline sweep."""
    stock = [(arrival, expiry) for arrival, expiry, units in lots for _ in range(units)]
    assigned = {}

    def extend(slot, seen):
        due = requests[slot]
        for index, (arrival, expiry) in enumerate(stock):
            if index in seen or arrival > due or expiry <= due + shelf_life:
                continue
            seen.add(index)
            if index not in assigned or extend(assigned[index], seen):
                assigned[index] = slot
                return True
        return False

    return sum(extend(slot, set()) for slot in range(len(requests)))


def assess(data):
    return build_ingredient_fit(data, scenario_id="operator_receipt", protected_count=96)


class IngredientFitTests(unittest.TestCase):
    def test_union_bound_overcounts_when_an_early_lot_expires(self):
        report = assess(residual(
            [(1, {"A": 1}), (2, {"A": 2})],
            [("A", 0, 2, 2), ("A", 2, 3, 1)],
        ))
        self.assertEqual(report, {
            "scenario_id": "operator_receipt", "cohort_order_count": 2, "protected_count": 96,
            "ingredients": [{"sku": "A", "required_units": 3, "assignable_units": 2,
                             "shortfall_units": 1, "first_short_date": day(2)}],
        })

    def test_arrival_inclusive_strict_expiry_and_sorted_skus(self):
        report = assess(residual(
            [(1, {"B": 2, "A": 2})],
            [("A", 2, 10, 1), ("A", 0, 4, 2), ("A", 1, 5, 1), ("B", 0, 7, 1)],
            shelf_life=3,
        ))
        self.assertEqual(
            [(row["sku"], row["assignable_units"], row["first_short_date"]) for row in report["ingredients"]],
            [("A", 1, day(1)), ("B", 1, day(1))],
        )

    def test_large_lot_split_across_dates_and_no_shortfall(self):
        units = 10**9
        report = assess(residual(
            [(1, {"A": units}), (2, {"A": units})],
            [("A", 1, 5, 2 * units)],
        ))
        self.assertIsNone(report)

    def test_reject_malformed_rows_or_scope(self):
        fit = assess(residual([(1, {"A": 2})], [("A", 0, 5, 1)]))
        kwargs = {"scenario_id": "operator_receipt", "as_of": day(0), "ship_by": day(2),
                  "protected_count": 96, "fefo_count": 96}
        self.assertTrue(valid_ingredient_fit(fit, **kwargs))
        self.assertFalse(valid_ingredient_fit({**fit, "cohort_order_count": 2}, **kwargs))
        self.assertFalse(valid_ingredient_fit({**fit, "ingredients": fit["ingredients"] * 2}, **kwargs))
        for field, value in (("assignable_units", True), ("shortfall_units", 2), ("first_short_date", day(3))):
            broken = deepcopy(fit)
            broken["ingredients"][0][field] = value
            self.assertFalse(valid_ingredient_fit(broken, **kwargs), field)

    def test_randomized_prefixes_match_independent_unit_oracle(self):
        rng = Random(20261129)
        for case in range(5_000):
            orders = [(rng.randrange(8), {"A": rng.randrange(1, 4)}) for _ in range(rng.randrange(1, 8))]
            lots = [(arrival, arrival + rng.randrange(1, 9), rng.randrange(1, 5))
                    for arrival in (rng.randrange(9) for _ in range(rng.randrange(9)))]
            shelf_life = rng.randrange(6)
            demand = Counter()
            for due, items in orders:
                demand[due] += items["A"]
            requests = [due for due in sorted(demand) for _ in range(demand[due])]
            assigned = maximum_matching(requests, lots, shelf_life)
            report = assess(residual(orders, [("A", *lot) for lot in lots], shelf_life))
            if assigned == len(requests):
                self.assertIsNone(report, case)
                continue
            for due in sorted(demand):
                prefix = [value for value in requests if value <= due]
                if maximum_matching(prefix, lots, shelf_life) < len(prefix):
                    first_short = due
                    break
            self.assertEqual(report["ingredients"], [{
                "sku": "A", "required_units": len(requests), "assignable_units": assigned,
                "shortfall_units": len(requests) - assigned, "first_short_date": day(first_short),
            }], case)


if __name__ == "__main__":
    unittest.main()
