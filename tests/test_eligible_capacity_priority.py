from fractions import Fraction
import unittest

from rushproof import baseline
from rushproof.recovery_coverage import eligible_capacity_priority, scarcity_priority


def _stock():
    return {
        "as_of": "2027-01-01",
        "min_shelf_life_days": 21,
        "orders": [
            {"id": "later", "ship_by": "2027-01-11", "demand": {"A": 2, "B": 3}},
            {"id": "earlier", "ship_by": "2027-01-10", "demand": {"A": 2, "B": 3}},
            {"id": "exact", "ship_by": "2027-01-10", "demand": {"A": 5}},
            {"id": "short", "ship_by": "2027-01-10", "demand": {"A": 6}},
            {"id": "missing", "ship_by": "2027-01-10", "demand": {"A": 1, "C": 1}},
        ],
        "lots": [
            {"id": "same-day", "sku": "A", "quantity": 2,
             "available_on": "2027-01-10", "expires_on": "2027-02-01"},
            {"id": "longer", "sku": "A", "quantity": 3,
             "available_on": "2027-01-01", "expires_on": "2027-02-05"},
            {"id": "next-day", "sku": "A", "quantity": 11,
             "available_on": "2027-01-11", "expires_on": "2027-02-12"},
            {"id": "at-cutoff", "sku": "A", "quantity": 50,
             "available_on": "2027-01-01", "expires_on": "2027-01-31"},
            {"id": "ingredient-b", "sku": "B", "quantity": 6,
             "available_on": "2027-01-04", "expires_on": "2027-02-04"},
        ],
    }


class EligibleCapacityPriorityTests(unittest.TestCase):
    def test_counts_same_day_arrival_but_excludes_cutoff_and_future_arrivals(self):
        result = eligible_capacity_priority(_stock())
        self.assertEqual(result, {
            "earlier": Fraction(2, 5) + Fraction(3, 6),
            "exact": Fraction(1),
            "later": Fraction(2, 14) + Fraction(3, 6),
        })
        self.assertTrue(all(isinstance(score, Fraction) for score in result.values()))

    def test_reordered_inputs_keep_same_scores_and_allocation(self):
        stock = _stock()
        reversed_stock = {
            **stock,
            "orders": [
                {**order, "demand": dict(reversed(tuple(order["demand"].items())))}
                for order in reversed(stock["orders"])
            ],
            "lots": list(reversed(stock["lots"])),
        }
        original = eligible_capacity_priority(stock)
        reordered = eligible_capacity_priority(reversed_stock)
        self.assertEqual(list(original.items()), list(reordered.items()))
        self.assertEqual(
            baseline.allocate(stock, order_priority=original),
            baseline.allocate(reversed_stock, order_priority=reordered),
        )

    def test_existing_scarcity_keeps_its_total_supply_denominator(self):
        weight_a = Fraction(9, 66**2)
        weight_b = Fraction(6, 6**2)
        self.assertEqual(scarcity_priority(_stock()), {
            "earlier": 2 * weight_a + 3 * weight_b,
            "exact": 5 * weight_a,
            "later": 2 * weight_a + 3 * weight_b,
        })


if __name__ == "__main__":
    unittest.main()
