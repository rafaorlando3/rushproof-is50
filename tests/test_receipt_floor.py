"""receipt_floor: PART004 boundary lot under quality holds, protected lines, both cutoffs, and refusals."""
from datetime import date, datetime, timedelta
from itertools import permutations
import random
import unittest

from rushproof.receipt_floor import FloorRefused, HoldCollision, receipt_floor

DAYS = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]
CUMULATIVE = [109, 128, 137, 155, 168]
DEMAND = {d: c - (CUMULATIVE[i - 1] if i else 0) for i, (d, c) in enumerate(zip(DAYS, CUMULATIVE))}
EDGE = "7c6c1fec-05e8-4c04-864c-c1be8d6d942e"
LOTS = [{"id": "long", "quantity": 140, "expires": "2027-03-01"}, {"id": EDGE, "quantity": 93, "expires": "2027-01-04"}]
EXTRA = "2027-01-09"


def floor(policy, hold=0, reserved=None, **kw):
    return receipt_floor(DEMAND, LOTS, policy=policy, held={EDGE: hold} if hold else None, reserved=reserved,
                         extra_expires=EXTRA, **kw)


class Part004Tests(unittest.TestCase):
    def test_demand_is_the_daily_difference(self):
        self.assertEqual(list(DEMAND.values()), [109, 19, 9, 18, 13])

    def test_strict_never_uses_the_boundary_lot(self):
        for hold in (0, 40, 93):
            r = floor("strict", hold)
            self.assertEqual(r["cumulative_extra"], [0, 0, 0, 15, 28])
            self.assertEqual(r["deliver_before_dispatch_of"], "2026-12-17")
            self.assertTrue(all(EDGE not in day for day in r["lot_use"]))

    def test_inclusive_uses_it_only_on_monday_and_holds_above_65_need_supply(self):
        for hold in range(0, 94):
            r = floor("inclusive", hold)
            self.assertEqual(r["total_extra"], max(0, hold - 65), hold)
            self.assertEqual(r["lot_use"][0].get(EDGE, 0), 93 - hold)
            self.assertTrue(all(EDGE not in day for day in r["lot_use"][1:]))
            self.assertEqual(r["cumulative_extra"], sorted(r["cumulative_extra"]))
        self.assertEqual(floor("inclusive", 93)["cumulative_extra"], floor("strict")["cumulative_extra"])
        self.assertEqual(floor("inclusive", 66)["deliver_before_dispatch_of"], "2026-12-18")

    def test_protected_lines_come_first_and_collide_with_holds(self):
        reserved = {EDGE: {"2026-12-14": 30}}
        r = floor("inclusive", 63, reserved)
        self.assertEqual(r["lot_use"][0][EDGE], 30)
        self.assertEqual(r["total_extra"], 0)
        with self.assertRaises(HoldCollision) as caught:
            floor("inclusive", 64, reserved)
        self.assertIn("Release the reservation explicitly", str(caught.exception))
        with self.assertRaisesRegex(FloorRefused, "ineligible lot under strict"):
            floor("strict", 0, reserved)
        with self.assertRaisesRegex(FloorRefused, "ineligible lot under inclusive"):
            floor("inclusive", 0, {EDGE: {"2026-12-15": 1}})
        with self.assertRaisesRegex(FloorRefused, "exceed that day's demand"):
            floor("inclusive", 0, {"long": {"2026-12-16": 10}})

    def test_extra_supply_must_last_to_friday(self):
        with self.assertRaisesRegex(FloorRefused, "cannot ship on 2026-12-18 under strict"):
            receipt_floor(DEMAND, LOTS, policy="strict", extra_expires="2027-01-08")
        self.assertEqual(receipt_floor(DEMAND, LOTS, policy="inclusive", extra_expires="2027-01-08")["total_extra"], 0)

    def test_inconsistent_inputs_are_refused(self):
        bad = [
            dict(demand={}, lots=LOTS),
            dict(demand={"2026-12-14": -1}, lots=LOTS),
            dict(demand={"14/12": 1}, lots=LOTS),
            dict(demand=DEMAND, lots=LOTS + [LOTS[0]]),
            dict(demand=DEMAND, lots=[{"id": "x", "quantity": 1.5, "expires": "2027-01-09"}]),
            dict(demand=DEMAND, lots=LOTS, held={"ghost": 1}),
            dict(demand=DEMAND, lots=LOTS, held={EDGE: 94}),
            dict(demand=DEMAND, lots=LOTS, reserved={"long": {"2026-12-20": 1}}),
            dict(demand=DEMAND, lots=LOTS, policy="loose"),
        ]
        for kwargs in bad:
            with self.subTest(kwargs=str(kwargs)[:80]), self.assertRaises(FloorRefused):
                receipt_floor(**kwargs)


class FutureReservationTests(unittest.TestCase):
    LOTS = [{"id": "p", "quantity": 1, "expires": "2027-01-09"}, {"id": "r", "quantity": 1, "expires": "2027-01-12"}]

    def test_future_line_is_set_aside_before_monday_fefo(self):
        r = receipt_floor({"2026-12-14": 1, "2026-12-15": 1}, self.LOTS, reserved={"p": {"2026-12-15": 1}})
        self.assertEqual(r["lot_use"], [{"r": 1}, {"p": 1}])
        self.assertEqual(r["left"], {"p": 0, "r": 0})
        self.assertEqual(r["total_extra"], 0)

    def test_without_a_substitute_the_shortfall_moves_to_monday(self):
        r = receipt_floor({"2026-12-14": 1, "2026-12-15": 1}, self.LOTS[:1], reserved={"p": {"2026-12-15": 1}})
        self.assertEqual(r["shortfall"], [1, 0])
        self.assertEqual(r["deliver_before_dispatch_of"], "2026-12-14")
        self.assertEqual(r["lot_use"], [{}, {"p": 1}])
        self.assertEqual(r["left"], {"p": 0})

    def test_random_reservations_never_overdraw_a_lot(self):
        rng = random.Random(920)
        start = date(2026, 12, 14)
        for _ in range(300):
            days = [(start + timedelta(i)).isoformat() for i in range(4)]
            lots = [{"id": f"l{i}", "quantity": rng.randint(0, 6),
                     "expires": (start + timedelta(rng.randint(26, 30))).isoformat()} for i in range(3)]  # valid all 4 days
            demand = {d: rng.randint(0, 6) for d in days}
            reserved, booked = {}, {d: 0 for d in days}
            for lot in lots:
                room = lot["quantity"]
                for d in days:
                    n = min(rng.randint(0, 2), room, demand[d] - booked[d])
                    if n:
                        reserved.setdefault(lot["id"], {})[d] = n
                        booked[d] += n
                        room -= n
            hold = {lot["id"]: rng.randint(0, lot["quantity"] - sum(reserved.get(lot["id"], {}).values())) for lot in lots}
            r = receipt_floor(demand, lots, reserved=reserved, held=hold)
            used = {lot["id"]: sum(day.get(lot["id"], 0) for day in r["lot_use"]) for lot in lots}
            for lot in lots:
                self.assertGreaterEqual(r["left"][lot["id"]], 0)
                self.assertEqual(used[lot["id"]] + r["left"][lot["id"]] + hold[lot["id"]], lot["quantity"])
            for day, need, short in zip(r["lot_use"], demand.values(), r["shortfall"]):
                self.assertEqual(sum(day.values()) + short, need)


class StrictInputTests(unittest.TestCase):
    def test_shelf_is_checked_even_without_stock(self):
        for shelf in (-1, "21", True, 21.0):
            with self.subTest(shelf=shelf), self.assertRaisesRegex(FloorRefused, "shelf"):
                receipt_floor({"2026-12-14": 0}, [], shelf=shelf)

    def test_dates_must_be_civil_and_unique(self):
        for day in (datetime(2026, 12, 14, 8), "2026-12-14T00:00", "20261214", "2026-02-30", 20261214):
            with self.subTest(day=day), self.assertRaises(FloorRefused):
                receipt_floor({day: 1}, LOTS)
        with self.assertRaisesRegex(FloorRefused, "repeats"):
            receipt_floor({"2026-12-14": 1, date(2026, 12, 14): 1}, LOTS)
        with self.assertRaisesRegex(FloorRefused, "repeat"):
            receipt_floor(DEMAND, LOTS, reserved={"long": {"2026-12-14": 1, date(2026, 12, 14): 1}})
        with self.assertRaises(FloorRefused):
            receipt_floor(DEMAND, [{"id": "x", "quantity": 1, "expires": datetime(2027, 1, 9)}])

    def test_invalid_hold_is_not_a_reservation_collision(self):
        with self.assertRaisesRegex(FloorRefused, "exceeds its stock") as caught:
            floor("inclusive", 94, {EDGE: {}})
        self.assertNotIsInstance(caught.exception, HoldCollision)

    def test_structures_are_validated(self):
        for kwargs in (dict(demand=[("2026-12-14", 1)], lots=LOTS), dict(demand=DEMAND, lots={"id": "x"}),
                       dict(demand=DEMAND, lots=["x"]), dict(demand=DEMAND, lots=LOTS, held=[]),
                       dict(demand=DEMAND, lots=LOTS, reserved={"long": []}),
                       dict(demand=DEMAND, lots=LOTS, policy=[]),
                       dict(demand=DEMAND, lots=LOTS, reserved={"long": None}),
                       dict(demand=DEMAND, lots=LOTS, reserved=[])):
            with self.subTest(kwargs=str(kwargs)[:70]), self.assertRaises(FloorRefused):
                receipt_floor(**kwargs)


class OptimalityTests(unittest.TestCase):
    def test_fefo_matches_the_best_lot_priority_on_small_cases(self):
        rng = random.Random(50)
        start = date(2026, 12, 14)
        for _ in range(150):
            days = {(start + timedelta(i)).isoformat(): rng.randint(0, 6) for i in range(4)}
            lots = [{"id": f"l{i}", "quantity": rng.randint(0, 8),
                     "expires": (start + timedelta(rng.randint(19, 27))).isoformat()} for i in range(3)]
            for policy in ("strict", "inclusive"):
                fefo = receipt_floor(days, lots, policy=policy)["total_extra"]
                best = min(self.priority_shortfall(days, lots, policy, order) for order in permutations(lots))
                self.assertEqual(fefo, best)

    @staticmethod
    def priority_shortfall(days, lots, policy, order):
        left = {l["id"]: l["quantity"] for l in lots}
        short = 0
        for d, need in sorted(days.items()):
            for lot in order:
                gap = (date.fromisoformat(lot["expires"]) - date.fromisoformat(d)).days
                if (gap > 21 if policy == "strict" else gap >= 21) and need:
                    t = min(need, left[lot["id"]])
                    left[lot["id"]] -= t
                    need -= t
            short += need
        return short


if __name__ == "__main__":
    unittest.main()
