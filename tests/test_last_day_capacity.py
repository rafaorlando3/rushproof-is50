"""Kits buildable today from stock left after the fixed RushProof allocations. Simulation only.

Question: without changing any reservation and without a receipt, how many more PROD002 or PROD003 kits could be
assembled from lots still eligible to ship on 2026-12-11, drawing PART002 from lot 1c9129bd first? Capacity, not demand:
no order exists for these kits and none is recovered. Reuses the independent CSV FEFO of tests/test_lot_rule.py.
"""
from collections import defaultdict
from datetime import date
import unittest

from tests.test_lot_rule import CUTOFFS, DATASET, load_case, picks, read, reservation_queue, run

SHIP = date(2026, 12, 11)
LAST_DAY_LOT = "1c9129bd-4003-4e36-a232-46e49e7400e1"
# (fixed allocation, cutoff) -> extra kits. PROD002 is stopped by PART001, PROD003 by PART008.
EXPECTED = {
    ("id_queue_95", "strict"): {"PROD002": 0, "PROD003": 60},
    ("reservations_96", "strict"): {"PROD002": 0, "PROD003": 61},
    ("reservations_96", "inclusive"): {"PROD002": 0, "PROD003": 61},
}
LIMIT = {"PROD002": "PART001", "PROD003": "PART008"}


def bill(dataset):
    kits = defaultdict(dict)
    for row in read(dataset, "BOM"):
        kits[row["ProductId"]][row["ItemId"]] = kits[row["ProductId"]].get(row["ItemId"], 0) + int(row["Quantity"])
    return kits


def build(case, left, cutoff, kit, count, ship=SHIP):
    """Draw `count` kits FEFO from eligible leftovers. Returns the draws, or None if any part runs short."""
    eligible = CUTOFFS[cutoff]
    stock = dict(left)
    lots = sorted((l for l in case["lots"] if eligible((l["day"] - ship).days)), key=lambda l: (l["day"], l["id"]))
    draws = []
    for part, per in sorted(kit.items()):
        need = per * count
        for lot in (l for l in lots if l["sku"] == part):
            take = min(need, stock[lot["id"]])
            if take:
                stock[lot["id"]] -= take
                draws.append((part, lot["id"], take))
                need -= take
            if not need:
                break
        if need:
            return None
    return draws


@unittest.skipUnless(DATASET, "Needs the pinned contest CSVs in IS50_DATASET")
class LastDayCapacityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.case = load_case(DATASET)
        cls.kits = bill(DATASET)
        strict, left = run(reservation_queue(cls.case), "strict", "day")
        cls.fixed = {
            ("id_queue_95", "strict"): run(cls.case, "strict", "day"),
            ("reservations_96", "strict"): (strict, left),
            # Inclusive reallocates the same 96 reserved orders, as the reservations do.
            ("reservations_96", "inclusive"): run(reservation_queue(cls.case, set(strict)), "inclusive", "day"),
        }

    def test_fixed_allocations_are_the_three_scenarios(self):
        self.assertEqual([len(self.fixed[key][0]) for key in EXPECTED], [95, 96, 96])

    def test_every_kit_using_part002_is_covered(self):
        self.assertEqual(sorted(p for p, parts in self.kits.items() if "PART002" in parts), ["PROD002", "PROD003"])
        self.assertEqual(self.kits["PROD002"], {"PART001": 2, "PART002": 1, "PART009": 1, "PART016": 1})
        self.assertEqual(self.kits["PROD003"], {"PART002": 1, "PART007": 2, "PART008": 3, "PART015": 1, "PART016": 1})

    def test_capacity_is_exact_and_one_more_is_refused(self):
        for key, expected in EXPECTED.items():
            draws_left = self.fixed[key][1]
            for product, count in expected.items():
                with self.subTest(key=key, product=product):
                    kit = self.kits[product]
                    if count:
                        draws = build(self.case, draws_left, key[1], kit, count)
                        self.assertIsNotNone(draws)
                        used = defaultdict(int)
                        for part, lot_id, take in draws:
                            used[part] += take
                            self.assertLessEqual(take, draws_left[lot_id])
                        self.assertEqual(dict(used), {part: per * count for part, per in kit.items()})
                        first = next(lot_id for part, lot_id, _ in draws if part == "PART002")
                        self.assertEqual(first, LAST_DAY_LOT)
                    self.assertIsNone(build(self.case, draws_left, key[1], kit, count + 1))
                    # The binding part is the one named, not PART002.
                    eligible = CUTOFFS[key[1]]
                    on_hand = sum(draws_left[l["id"]] for l in self.case["lots"]
                                  if l["sku"] == LIMIT[product] and eligible((l["day"] - SHIP).days))
                    self.assertEqual(on_hand // kit[LIMIT[product]], count)

    def test_last_day_lot_stays_mostly_unused(self):
        for key in EXPECTED:
            left = self.fixed[key][1][LAST_DAY_LOT]
            extra = EXPECTED[key]["PROD003"]
            self.assertGreater(left - extra, 1400, key)    # even the best extra build leaves most of the lot
        lot = next(l for l in self.case["lots"] if l["id"] == LAST_DAY_LOT)
        self.assertEqual((lot["day"] - SHIP).days, 22)      # Strict: last shipping day today
        self.assertTrue(CUTOFFS["inclusive"]((lot["day"] - date(2026, 12, 12)).days))   # Inclusive: also tomorrow
        self.assertFalse(CUTOFFS["strict"]((lot["day"] - date(2026, 12, 12)).days))

    def test_broken_controls_fail(self):
        left = self.fixed["reservations_96", "strict"][1]
        empty = {lot_id: 0 for lot_id in left}
        self.assertIsNone(build(self.case, empty, "strict", self.kits["PROD003"], 1))
        no_part008 = {lot_id: (0 if lot["sku"] == "PART008" else left[lot_id])
                      for lot_id, lot in ((l["id"], l) for l in self.case["lots"])}
        self.assertIsNone(build(self.case, no_part008, "strict", self.kits["PROD003"], 1))
        self.assertIsNone(build(self.case, left, "strict", {"PART002": 10 ** 6}, 1))



# Exact balances left by the same 96 reserved orders (not the free 101-order queue) under each rule, on 2026-12-11.
BALANCES_96 = {
    "strict": {"last_day_lot": 1557, "PART008": 185, "PART001": 0},
    "inclusive": {"last_day_lot": 1556, "PART008": 185, "PART001": 0},
}


@unittest.skipUnless(DATASET, "Needs the pinned contest CSVs in IS50_DATASET")
class LastDayBoundaryTests(unittest.TestCase):
    """Minimal variations around the published limit: one PART008 unit, one shipping day."""

    @classmethod
    def setUpClass(cls):
        cls.case = load_case(DATASET)
        cls.kits = bill(DATASET)
        strict, left = run(reservation_queue(cls.case), "strict", "day")
        inclusive, left_inclusive = run(reservation_queue(cls.case, set(strict)), "inclusive", "day")
        cls.reserved = set(strict)
        cls.left = {"strict": left, "inclusive": left_inclusive}
        cls.orders = {"strict": set(strict), "inclusive": set(inclusive)}

    def eligible_units(self, cutoff, sku, ship=SHIP):
        rule = CUTOFFS[cutoff]
        return sum(self.left[cutoff][l["id"]] for l in self.case["lots"]
                   if l["sku"] == sku and rule((l["day"] - ship).days))

    def test_exact_balances_for_the_same_96(self):
        self.assertEqual(len(self.reserved), 96)
        for cutoff, expected in BALANCES_96.items():
            with self.subTest(cutoff=cutoff):
                self.assertEqual(self.orders[cutoff], self.reserved)
                self.assertEqual(self.left[cutoff][LAST_DAY_LOT], expected["last_day_lot"])
                self.assertEqual(self.eligible_units(cutoff, "PART008"), expected["PART008"])
                self.assertEqual(self.eligible_units(cutoff, "PART001"), expected["PART001"])
                self.assertEqual(expected["PART008"] // self.kits["PROD003"]["PART008"], 61)

    def test_one_more_part008_unit_allows_62_and_one_less_keeps_61(self):
        kit = self.kits["PROD003"]
        for cutoff in BALANCES_96:
            rule = CUTOFFS[cutoff]
            first = next(l["id"] for l in sorted(self.case["lots"], key=lambda l: (l["day"], l["id"]))
                         if l["sku"] == "PART008" and rule((l["day"] - SHIP).days) and self.left[cutoff][l["id"]])
            with self.subTest(cutoff=cutoff):
                plus = {**self.left[cutoff], first: self.left[cutoff][first] + 1}
                self.assertIsNotNone(build(self.case, plus, cutoff, kit, 62))
                self.assertIsNone(build(self.case, plus, cutoff, kit, 63))
                minus = {**self.left[cutoff], first: self.left[cutoff][first] - 1}
                self.assertIsNotNone(build(self.case, minus, cutoff, kit, 61))
                self.assertIsNone(build(self.case, minus, cutoff, kit, 62))
                three_less = {**self.left[cutoff], first: self.left[cutoff][first] - 3}
                self.assertIsNone(build(self.case, three_less, cutoff, kit, 61))

    def test_moving_to_dec_12_drops_the_last_day_lot_only_under_strict(self):
        kit = self.kits["PROD003"]
        tomorrow = date(2026, 12, 12)
        for cutoff, usable in (("strict", False), ("inclusive", True)):
            with self.subTest(cutoff=cutoff):
                draws = build(self.case, self.left[cutoff], cutoff, kit, 1, ship=tomorrow)
                self.assertIsNotNone(draws)
                first = next(lot_id for part, lot_id, _ in draws if part == "PART002")
                self.assertEqual(first == LAST_DAY_LOT, usable)
                today = build(self.case, self.left[cutoff], cutoff, kit, 1)
                self.assertEqual(next(lot_id for part, lot_id, _ in today if part == "PART002"), LAST_DAY_LOT)

    def test_shared_anchor_7e794f03_explains_the_one_unit_gap(self):
        # Reserved order shipping Dec 12 with one PART002: Strict must skip the Jan 2 lot (21 days) for a19888ce
        # (Jan 9), Inclusive may take it. That single unit is the 1557 against 1556 difference.
        order = "7e794f03-e6cc-460f-9b90-50519840aaa2"
        self.assertIn(order, self.reserved)
        strict, _ = run(reservation_queue(self.case), "strict", "day")
        inclusive, _ = run(reservation_queue(self.case, self.reserved), "inclusive", "day")
        self.assertEqual(picks(strict, order)["PART002"], ["a19888ce-e9a9-4f0a-8783-a5829e81bd03"])
        self.assertEqual(picks(inclusive, order)["PART002"], [LAST_DAY_LOT])
        used = lambda draws: sum(t for taken in draws.values() for part, lot_id, t in taken if lot_id == LAST_DAY_LOT)
        self.assertEqual(used(inclusive) - used(strict), 1)

    def test_prod002_stays_blocked_by_part001_under_both_rules(self):
        for cutoff in BALANCES_96:
            with self.subTest(cutoff=cutoff):
                self.assertIsNone(build(self.case, self.left[cutoff], cutoff, self.kits["PROD002"], 1))


if __name__ == "__main__":
    unittest.main()
