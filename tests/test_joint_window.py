"""Test independent conditions, exact bounds and large integral quantities."""
from copy import deepcopy
from datetime import date, timedelta
from random import Random
import unittest
from unittest.mock import patch

from rushproof.cohort_witness import find_cohort_witness
from rushproof.joint_window import find_later_second_expiry, find_second_lot_window

ANCHOR = date(2026, 12, 1)


def day(offset):
    return (ANCHOR + timedelta(days=offset)).isoformat()


def order(identifier, due, quantity, sku="A"):
    return {"id": identifier, "ship_by": day(due), "demand": {sku: quantity}}


def lot(identifier, arrival, expiry, quantity, sku="A"):
    return {"id": identifier, "sku": sku, "quantity": quantity,
            "available_on": day(arrival), "expires_on": day(expiry)}


def snapshot(orders, lots, shelf=20):
    return {"as_of": day(0), "risk_through": day(400), "min_shelf_life_days": shelf,
            "orders": orders, "lots": lots}


def staircase(arrival, expiry):
    return snapshot(
        [order("early", 5, 10), order("late", 10, 10)],
        [lot("original", 0, 50, 10), lot("second", arrival, expiry, 10)],
    )


def fits(data):
    return find_cohort_witness(data) is not None


def unit_oracle(data):
    """Match individual units by augmenting paths. Only used for small fixtures."""
    shelf = data["min_shelf_life_days"]
    skus = {sku for row in data["orders"] for sku in row["demand"]}
    for sku in skus:
        due_dates = [date.fromisoformat(row["ship_by"]) for row in data["orders"]
                     for _ in range(row["demand"].get(sku, 0))]
        stock = [(date.fromisoformat(row["available_on"]), date.fromisoformat(row["expires_on"]))
                 for row in data["lots"] if row["sku"] == sku for _ in range(row["quantity"])]
        matching = {}

        def assign(request, seen):
            due = due_dates[request]
            for unit, (arrival, expiry) in enumerate(stock):
                if unit in seen or arrival > due or expiry <= due + timedelta(days=shelf):
                    continue
                seen.add(unit)
                if unit not in matching or assign(matching[unit], seen):
                    matching[unit] = request
                    return True
            return False

        if not all(assign(index, set()) for index in range(len(due_dates))):
            return False
    return True


class JointWindowTests(unittest.TestCase):
    def test_limits_hold_separately_but_not_in_combination(self):
        same_receipt = staircase(0, 40)
        before = deepcopy(same_receipt)
        self.assertEqual(find_second_lot_window(same_receipt, "second"), {
            "latest_arrival_at_fixed_expiry": {"anchor_day": day(40), "limit_day": day(10)},
            "earliest_expiry_at_fixed_arrival": {"anchor_day": day(0), "limit_day": day(26)},
        })
        self.assertEqual(same_receipt, before)
        self.assertTrue(fits(staircase(10, 40)) and fits(staircase(0, 26)))
        self.assertFalse(fits(staircase(11, 40)) or fits(staircase(0, 25)) or fits(staircase(10, 26)))

    def test_exclusive_expiry_and_inclusive_arrival(self):
        data = snapshot([order("only", 5, 1)], [lot("second", 0, 9, 1)], shelf=0)
        bound = find_second_lot_window(data, "second")
        self.assertEqual(bound["latest_arrival_at_fixed_expiry"]["limit_day"], day(5))
        self.assertEqual(bound["earliest_expiry_at_fixed_arrival"]["limit_day"], day(6))

    def test_no_window_for_an_unusable_or_redundant_second_lot(self):
        data = staircase(0, 40)
        data["lots"][1]["quantity"] -= 1
        self.assertIsNone(find_second_lot_window(data, "second"))
        data["lots"][0]["quantity"] = 20
        self.assertIsNone(find_second_lot_window(data, "second"))
        self.assertIsNone(find_second_lot_window(staircase(20, 20), "second"))
        with self.assertRaises(ValueError):
            find_second_lot_window(data, "unknown")

    def test_other_ingredients_must_fit(self):
        data = staircase(0, 40)
        data["orders"][0]["demand"]["B"] = 2
        self.assertIsNone(find_second_lot_window(data, "second"))
        data["lots"].append(lot("b", 0, 40, 2, "B"))
        self.assertEqual(find_second_lot_window(data, "second"), find_second_lot_window(staircase(0, 40), "second"))

    def test_random_windows_equal_daily_search_with_independent_matching(self):
        rng = Random(20261129)
        observed_windows = 0
        for case in range(800):
            orders = [order("O" + str(i), rng.randint(1, 7), rng.randint(1, 3), rng.choice("AAAB"))
                      for i in range(rng.randint(1, 5))]
            reserve = [lot("L" + str(i), start, start + rng.randint(1, 10), rng.randint(1, 3), rng.choice("AAAB"))
                       for i, start in enumerate(rng.randint(0, 6) for _ in range(rng.randint(0, 6)))]
            anchor = rng.randint(0, 5)
            expiry = anchor + rng.randint(1, 10)
            quantity = rng.randint(1, 4)
            shelf = rng.randint(0, 4)
            scope = snapshot(orders, reserve, shelf=shelf)

            def check(arrives, expires):
                return snapshot(orders, reserve + [lot("second", arrives, expires, quantity)], shelf=shelf)

            original = check(anchor, expiry)
            actual = find_second_lot_window(original, "second")
            if unit_oracle(scope) or not unit_oracle(original):
                self.assertIsNone(actual, case)
                continue
            latest = max(a for a in range(anchor, expiry) if unit_oracle(check(a, expiry)))
            earliest = min(e for e in range(anchor + 1, expiry + 1) if unit_oracle(check(anchor, e)))
            self.assertEqual(actual, {
                "latest_arrival_at_fixed_expiry": {"anchor_day": day(expiry), "limit_day": day(latest)},
                "earliest_expiry_at_fixed_arrival": {"anchor_day": day(anchor), "limit_day": day(earliest)},
            }, case)
            observed_windows += 1
        self.assertGreater(observed_windows, 40)

    def test_inconsistent_projection_stops_instead_of_selecting_the_last_day(self):
        with patch("rushproof.joint_window.find_cohort_witness", side_effect=[[], None, None]):
            with self.assertRaisesRegex(RuntimeError, "preserve feasibility"):
                find_second_lot_window(staircase(0, 40), "second")

    def test_lot_probes_are_logarithmic_and_do_not_expand_quantities(self):
        billion = 10**9
        data = snapshot(
            [order(str(i), i, billion) for i in range(1, 201)],
            [lot("original", 0, 400, 199 * billion), lot("second", 0, 300, billion)], shelf=0,
        )
        with patch("rushproof.joint_window.find_cohort_witness", wraps=find_cohort_witness) as calculation:
            bound = find_second_lot_window(data, "second")
        self.assertEqual(bound["latest_arrival_at_fixed_expiry"]["limit_day"], day(200))
        self.assertEqual(bound["earliest_expiry_at_fixed_arrival"]["limit_day"], day(2))
        self.assertLess(calculation.call_count, 25)


class LaterSecondExpiryTests(unittest.TestCase):
    def test_only_the_expiry_moves_and_its_predecessor_fails(self):
        original = staircase(8, 30)
        before = deepcopy(original)
        self.assertFalse(unit_oracle(original))
        self.assertEqual(find_later_second_expiry(original, "second"), {
            "tested_expiry_day": day(30), "earliest_completing_expiry_day": day(31),
        })
        self.assertTrue(unit_oracle(staircase(8, 31)))
        self.assertEqual(original, before)

    def test_expiry_cannot_repair_a_late_arrival_low_units_or_a_different_sku(self):
        late = staircase(11, 30)
        low_quantity = staircase(8, 30)
        low_quantity["lots"][1]["quantity"] -= 1
        missing_sku = staircase(8, 30)
        missing_sku["orders"][0]["demand"]["B"] = 1
        for data in (late, low_quantity, missing_sku):
            with self.subTest(data=data):
                self.assertIsNone(find_later_second_expiry(data, "second"))

    def test_daily_independent_matching_agrees_on_mixed_boms(self):
        rng = Random(20261207)
        repairs = 0
        for case in range(400):
            orders = [order("O" + str(i), rng.randint(1, 7), rng.randint(1, 3))
                      for i in range(rng.randint(1, 4))]
            for row in orders:
                if rng.choice((False, True)):
                    row["demand"]["B"] = rng.randint(1, 2)
            reserve = [lot("A", 0, rng.randint(4, 13), rng.randint(1, 8)),
                       lot("B", 0, rng.randint(4, 13), rng.randint(1, 6), sku="B")]
            arrival = rng.randint(0, 7)
            expiry = arrival + rng.randint(1, 5)
            qty = rng.randint(1, 7)
            shelf = rng.randint(0, 4)

            def scenario(day_index):
                return snapshot(orders, [*reserve, lot("second", arrival, day_index, qty)], shelf=shelf)

            original = scenario(expiry)
            if unit_oracle(original):
                continue
            expected = next((day(k) for k in range(expiry + 1, 13) if unit_oracle(scenario(k))), None)
            actual = find_later_second_expiry(original, "second")
            self.assertEqual(actual, None if expected is None else {
                "tested_expiry_day": day(expiry), "earliest_completing_expiry_day": expected,
            }, case)
            repairs += expected is not None
        self.assertGreater(repairs, 15)


if __name__ == "__main__":
    unittest.main()
