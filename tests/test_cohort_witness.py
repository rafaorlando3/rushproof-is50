import random
import unittest
from datetime import date, timedelta

from rushproof.cohort_witness import find_cohort_witness
from rushproof.ingredient_fit import build_ingredient_fit
from rushproof.report import plan_summary

BASE = date(2026, 12, 1)


def day(offset):
    return (BASE + timedelta(days=offset)).isoformat()


def snapshot(orders, lots, shelf=2):
    """orders: (id, due_offset, {sku: qty}); lots: (id, sku, qty, arrive, expire)."""
    return {
        "as_of": day(0),
        "risk_through": day(30),
        "min_shelf_life_days": shelf,
        "orders": [
            {"id": oid, "ship_by": day(due), "demand": dict(demand)}
            for oid, due, demand in orders
        ],
        "lots": [
            {"id": lid, "sku": sku, "quantity": qty,
             "available_on": day(arrive), "expires_on": day(expire)}
            for lid, sku, qty, arrive, expire in lots
        ],
    }


def brute_force_fits(snap):
    """Independent oracle: unit-by-unit exhaustive search, one SKU at a time."""
    shelf = snap["min_shelf_life_days"]
    skus = {sku for order in snap["orders"] for sku in order["demand"]}
    for sku in skus:
        tasks = []
        for order in snap["orders"]:
            due = date.fromisoformat(order["ship_by"])
            tasks += [(due, due + timedelta(days=shelf))] * order["demand"].get(sku, 0)
        stock = [
            [date.fromisoformat(lot["available_on"]), date.fromisoformat(lot["expires_on"]),
             lot["quantity"]]
            for lot in snap["lots"] if lot["sku"] == sku
        ]

        def search(index):
            if index == len(tasks):
                return True
            due, cutoff = tasks[index]
            for lot in stock:
                if lot[2] and lot[0] <= due and lot[1] > cutoff:
                    lot[2] -= 1
                    found = search(index + 1)
                    lot[2] += 1
                    if found:
                        return True
            return False

        if not search(0):
            return False
    return True


class CohortWitnessTests(unittest.TestCase):
    def assert_valid(self, snap, witness):
        summary = plan_summary(snap, witness)
        self.assertEqual(summary["complete_orders"], len(snap["orders"]))
        self.assertEqual(summary["rejected_order_ids"], [])

    def test_exchange_case_keeps_long_lot_for_later_order(self):
        snap = snapshot(
            [("X", 2, {"S": 1}), ("Y", 4, {"S": 1})],
            [("A", "S", 1, 1, 5), ("B", "S", 1, 1, 10)],
        )
        witness = find_cohort_witness(snap)
        self.assertEqual(witness, [
            {"order_id": "X", "lot_id": "A", "quantity": 1},
            {"order_id": "Y", "lot_id": "B", "quantity": 1},
        ])
        self.assert_valid(snap, witness)

    def test_multi_sku_orders_are_complete(self):
        snap = snapshot(
            [("o1", 3, {"flour": 5, "egg": 2}), ("o2", 4, {"flour": 4})],
            [("f1", "flour", 6, 0, 20), ("f2", "flour", 6, 2, 25), ("e1", "egg", 2, 1, 12)],
        )
        witness = find_cohort_witness(snap)
        self.assertIsNotNone(witness)
        self.assert_valid(snap, witness)

    def test_expiry_boundary(self):
        # due day 2, shelf 2 -> cutoff day 4; expiry must be strictly later.
        order = [("o", 2, {"S": 1})]
        self.assertIsNone(find_cohort_witness(snapshot(order, [("L", "S", 1, 0, 4)])))
        self.assertIsNotNone(find_cohort_witness(snapshot(order, [("L", "S", 1, 0, 5)])))

    def test_arrival_boundary(self):
        order = [("o", 2, {"S": 1})]
        self.assertIsNotNone(find_cohort_witness(snapshot(order, [("L", "S", 1, 2, 9)])))
        self.assertIsNone(find_cohort_witness(snapshot(order, [("L", "S", 1, 3, 9)])))

    def test_second_shipment_expires_one_day_early(self):
        # Grok control: a separate ingredient arrives but expires at the only
        # order's exclusive cutoff. Both ingredients must remain eligible.
        order = [("O1", 19, {"PART001": 1, "PART004": 2})]
        first = ("P1", "PART001", 58, 0, 62)
        for expiry, feasible in ((37, False), (38, True)):
            snap = snapshot(order, [first, ("P4", "PART004", 2, 12, expiry)], shelf=18)
            witness = find_cohort_witness(snap)
            self.assertEqual(witness is not None, feasible)
            if feasible:
                self.assert_valid(snap, witness)

    def test_quantity_shortage_and_missing_sku(self):
        order = [("o", 2, {"S": 3})]
        self.assertIsNone(find_cohort_witness(snapshot(order, [("L", "S", 2, 0, 9)])))
        self.assertIsNone(find_cohort_witness(snapshot(order, [("L", "T", 9, 0, 9)])))

    def test_one_failing_sku_rejects_the_whole_cohort(self):
        snap = snapshot(
            [("o", 2, {"S": 1, "T": 1})],
            [("L", "S", 1, 0, 9)],
        )
        self.assertIsNone(find_cohort_witness(snap))

    def test_high_quantities_do_not_expand(self):
        big = 10 ** 15
        snap = snapshot(
            [("a", 2, {"S": big}), ("b", 3, {"S": big})],
            [("L1", "S", big, 0, 20), ("L2", "S", big, 1, 30)],
        )
        witness = find_cohort_witness(snap)
        self.assertEqual(len(witness), 2)
        self.assert_valid(snap, witness)

    def test_ties_are_total_and_stable(self):
        orders = [("b", 2, {"S": 1}), ("a", 2, {"S": 1})]
        lots = [("L2", "S", 1, 0, 9), ("L1", "S", 1, 0, 9)]
        expected = [
            {"order_id": "a", "lot_id": "L1", "quantity": 1},
            {"order_id": "b", "lot_id": "L2", "quantity": 1},
        ]
        self.assertEqual(find_cohort_witness(snapshot(orders, lots)), expected)
        self.assertEqual(
            find_cohort_witness(snapshot(orders[::-1], lots[::-1])), expected
        )

    def test_witness_does_not_mutate_input(self):
        snap = snapshot([("o", 2, {"S": 2})], [("L", "S", 5, 0, 9)])
        before = repr(snap)
        find_cohort_witness(snap)
        self.assertEqual(repr(snap), before)

    def test_invalid_snapshot_raises(self):
        snap = snapshot([("o", 2, {"S": 0})], [("L", "S", 1, 0, 9)])
        with self.assertRaises(ValueError):
            find_cohort_witness(snap)

    def test_random_cases_match_oracle_and_shortage_report(self):
        rng = random.Random(50)
        skus = ["S1", "S2"]
        for case in range(200):
            orders = []
            for index in range(rng.randint(1, 3)):
                demand = {sku: rng.randint(1, 2) for sku in skus if rng.random() < 0.7}
                orders.append((f"o{index}", rng.randint(0, 4), demand or {"S1": 1}))
            lots = []
            for index in range(rng.randint(1, 5)):
                arrive = rng.randint(0, 4)
                lots.append((f"l{index}", rng.choice(skus), rng.randint(1, 2),
                             arrive, arrive + rng.randint(1, 7)))
            snap = snapshot(orders, lots, shelf=rng.randint(0, 3))
            witness = find_cohort_witness(snap)
            with self.subTest(case=case):
                self.assertEqual(witness is not None, brute_force_fits(snap))
                fit = build_ingredient_fit(snap, scenario_id="t", protected_count=0)
                self.assertEqual(witness is None, fit is not None)
                if witness is not None:
                    self.assert_valid(snap, witness)
                    shuffled = dict(snap, orders=snap["orders"][::-1], lots=snap["lots"][::-1])
                    self.assertEqual(find_cohort_witness(shuffled), witness)


if __name__ == "__main__":
    unittest.main()
