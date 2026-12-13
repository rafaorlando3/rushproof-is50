"""dock_window: synthetic windows, negatives, brute force and the IS50 projection embedded. No files, no network."""
import copy
import itertools
import random
import unittest
from datetime import date, timedelta

from rushproof.dock_window import DockRefused, dock_window
from rushproof.receipt_window import WindowRefused

DONORS = [["12c0df08", "2026-12-20", 1], ["2bd26664", "2026-12-22", 1], ["2d98041d", "2026-12-17", 3],
          ["343face1", "2026-12-18", 1], ["50e1fd5c", "2026-12-22", 2], ["846732b0", "2026-12-19", 2],
          ["8b00bb2b", "2026-12-22", 1], ["8da4a9f0", "2026-12-19", 1], ["92082282", "2026-12-19", 1],
          ["928541d0", "2026-12-18", 1], ["9ad1f6cd", "2026-12-17", 1], ["b1a0589f", "2026-12-19", 2],
          ["c0e8da11", "2026-12-19", 1], ["c9929157", "2026-12-20", 1], ["cb2a2da5", "2026-12-22", 1],
          ["cf31c678", "2026-12-22", 1], ["d26ab285", "2026-12-17", 1], ["e2b16fbc", "2026-12-21", 1],
          ["ed886607", "2026-12-20", 1], ["f892a603", "2026-12-19", 1], ["fc94b526", "2026-12-18", 1]]
LOSSES = [["5dd8951b", "2026-12-17", 3], ["b6e91426", "2026-12-18", 4], ["f43b0052", "2026-12-19", 2]]
AVAILABLE = {"10596417": "2026-12-20", "30228a6f": "2026-12-19", "83cec37e": "2026-12-19",
             "99571a54": "2026-12-22", "deb80f67": "2026-12-18", "e9fc26e0": "2026-12-19"}
D0 = date(2026, 12, 11)
iso = lambda k: (D0 + timedelta(days=k)).isoformat()


def brute(donors, losses, arrival, expiry, qty, policy):
    """Min donors changed to recover every loss, by enumerating unit amounts. None if impossible."""
    a, e = date.fromisoformat(arrival), date.fromisoformat(expiry)
    ok = lambda d: a <= date.fromisoformat(d) and e > date.fromisoformat(d) + timedelta(days=policy)
    need = sum(q for _, _, q in losses)
    direct_ranges = [range(q + 1) if ok(d) else range(1) for _, d, q in losses]
    donor_ranges = [range(q + 1) if ok(d) else range(1) for _, d, q in donors]
    best = None
    for dv in itertools.product(*direct_ranges):
        for yv in itertools.product(*donor_ranges):
            if need - sum(dv) <= sum(yv) and sum(dv) + sum(yv) <= qty:
                k = sum(1 for y in yv if y)
                best = k if best is None else min(best, k)
    return best


def check_witness(r, donors, losses, arrival, expiry, qty, policy):
    a, e = date.fromisoformat(arrival), date.fromisoformat(expiry)
    ok = lambda d: a <= date.fromisoformat(d) and e > date.fromisoformat(d) + timedelta(days=policy)
    day = {i: d for i, d, _ in donors + losses}
    units = {i: q for i, _, q in donors + losses}
    direct = sum(q for _, q in r["direct"])
    moved = sum(s[2] for s in r["swaps"])
    assert all(ok(day[i]) and q <= units[i] for i, q in r["direct"])
    assert all(ok(day[s[0]]) and 0 < s[2] <= units[s[0]] and s[3] == (s[2] < units[s[0]]) for s in r["swaps"])
    assert direct + moved <= qty and sum(q for _, _, q in losses) - direct <= moved
    return True


class DockTests(unittest.TestCase):
    def test_scenario_planned_view(self):
        expected = {"deb80f67": (2, 3), "30228a6f": (5, 7), "83cec37e": (5, 7), "e9fc26e0": (5, 7),
                    "10596417": (None, None), "99571a54": (None, None)}
        for ship, arrival in AVAILABLE.items():
            with self.subTest(ship=ship):
                r = dock_window(DONORS, LOSSES, arrival, "2027-01-10", 9, 21)
                p = r["planned"]
                self.assertEqual((p["orders_changed"], p["units_moved"]), expected[ship])
                self.assertIn("not validated", r["basis"])
                if p["feasible"]:
                    self.assertTrue(check_witness(p, DONORS, LOSSES, arrival, "2027-01-10", 9, 21))
                    self.assertEqual(p["orders_changed"], p["lower_bound_orders"])
                    self.assertEqual((p["decide_by"], p["last_swap_day"]), ("2026-12-17", "2026-12-19"))
        p = dock_window(DONORS, LOSSES, "2026-12-18", "2027-01-10", 9, 21)["planned"]
        self.assertEqual(p["swaps"], [["846732b0", "2026-12-19", 2, False], ["8da4a9f0", "2026-12-19", 1, False]])
        self.assertEqual(p["direct"], [["b6e91426", 4], ["f43b0052", 2]])

    def test_scenario_wait_view(self):
        w = dock_window(DONORS, LOSSES, "2026-12-18", "2027-01-10", 9, 21)["wait_for_arrival"]
        self.assertEqual((w["lost_before_arrival"], w["remaining"], w["feasible"], w["all_still_possible"]),
                         (["5dd8951b"], ["b6e91426", "f43b0052"], True, False))
        self.assertEqual((w["orders_changed"], w["decision_day"]), (0, "2026-12-18"))
        w = dock_window(DONORS, LOSSES, "2026-12-19", "2027-01-10", 9, 21)["wait_for_arrival"]
        self.assertEqual((w["lost_before_arrival"], w["remaining"]), (["5dd8951b", "b6e91426"], ["f43b0052"]))
        w = dock_window(DONORS, LOSSES, "2026-12-20", "2027-01-10", 9, 21)["wait_for_arrival"]
        self.assertEqual((w["remaining"], w["all_still_possible"]), ([], False))

    def test_counterproof_10596417(self):
        p = dock_window(DONORS, LOSSES, "2026-12-20", "2027-01-10", 9, 21)["planned"]
        self.assertFalse(p["feasible"])
        self.assertEqual(p["eligible_donor_units"], 0)        # 10/01 > d + 21 needs d <= 19/12, arrival is 20/12
        p = dock_window(DONORS, LOSSES, "2026-12-20", "2027-01-13", 9, 21)["planned"]
        self.assertEqual((p["feasible"], p["orders_changed"]), (True, 8))

    def test_window_edges(self):
        donors, losses = [["d1", iso(6), 2]], [["l1", iso(4), 2]]
        self.assertEqual(dock_window(donors, losses, iso(4), iso(10), 2, 5)["planned"]["orders_changed"], 0)
        # Arrival after the loss: it must go through the donor, still feasible.
        p = dock_window(donors, losses, iso(5), iso(12), 2, 5)["planned"]
        self.assertEqual((p["feasible"], p["orders_changed"], p["decide_by"], p["last_swap_day"]), (True, 1, iso(4), iso(6)))
        # Strict expiry: expiry == donor day + policy is not enough.
        self.assertFalse(dock_window(donors, losses, iso(5), iso(11), 2, 5)["planned"]["feasible"])
        # Arrival after the donor too: impossible.
        self.assertFalse(dock_window(donors, losses, iso(7), iso(30), 2, 5)["planned"]["feasible"])

    def test_negatives(self):
        donors, losses = [["d1", iso(6), 5]], [["l1", iso(4), 3]]
        p = dock_window(donors, losses, iso(5), iso(30), 2, 0)["planned"]
        self.assertEqual((p["feasible"], p["reason"]), (False, "losses need 3 units, the extra lot has 2"))
        p = dock_window([["d1", iso(6), 1]], losses, iso(5), iso(30), 9, 0)["planned"]
        self.assertEqual((p["feasible"], p["reason"]), (False, "3 units must be freed, eligible donors hold 1"))
        self.assertEqual(dock_window(donors, [], iso(5), iso(30), 2, 0)["planned"]["orders_changed"], 0)

    def test_split_only_when_nothing_fits(self):
        p = dock_window([["a", iso(6), 3], ["b", iso(6), 2]], [["l", iso(4), 2]], iso(5), iso(30), 5, 0)["planned"]
        self.assertEqual(p["swaps"], [["b", iso(6), 2, False]])
        p = dock_window([["a", iso(6), 3]], [["l", iso(4), 2]], iso(5), iso(30), 5, 0)["planned"]
        self.assertEqual(p["swaps"], [["a", iso(6), 2, True]])

    def test_matches_brute_force(self):
        rng = random.Random(1120)
        for _ in range(200):
            donors = [[f"d{k}", iso(rng.randint(0, 6)), rng.randint(1, 3)] for k in range(rng.randint(0, 4))]
            losses = [[f"l{k}", iso(rng.randint(0, 6)), rng.randint(1, 3)] for k in range(rng.randint(1, 2))]
            arrival, expiry = iso(rng.randint(0, 6)), iso(rng.randint(3, 12))
            qty, policy = rng.randint(1, 8), rng.randint(0, 3)
            p = dock_window(donors, losses, arrival, expiry, qty, policy)["planned"]
            b = brute(donors, losses, arrival, expiry, qty, policy)
            self.assertEqual(p["feasible"], b is not None)
            if b is not None:
                self.assertEqual(p["orders_changed"], b)
                self.assertTrue(check_witness(p, donors, losses, arrival, expiry, qty, policy))

    def test_pure(self):
        args = (DONORS, LOSSES, "2026-12-18", "2027-01-10", 9, 21)
        before = copy.deepcopy(args)
        self.assertEqual(dock_window(*args), dock_window(*copy.deepcopy(args)))
        self.assertEqual(args, before)

    def test_refusals(self):
        L = [["l", "2026-12-17", 1]]
        cases = [("x", L, "2026-12-18", "2027-01-10", 9, 21), ([["d", "2026-12-17", 1]], "x", "2026-12-18", "2027-01-10", 9, 21),
                 ([["d", "2026-12-17"]], L, "2026-12-18", "2027-01-10", 9, 21),
                 ([["d", "2026-12-17", 0]], L, "2026-12-18", "2027-01-10", 9, 21),
                 ([["d", "2026-12-17", True]], L, "2026-12-18", "2027-01-10", 9, 21),
                 ([["d", "2026-02-30", 1]], L, "2026-12-18", "2027-01-10", 9, 21),
                 ([[" d", "2026-12-17", 1]], L, "2026-12-18", "2027-01-10", 9, 21),
                 ([["l", "2026-12-17", 1]], L, "2026-12-18", "2027-01-10", 9, 21),
                 ([["d", "2026-12-17", 1], ["d", "2026-12-18", 1]], L, "2026-12-18", "2027-01-10", 9, 21),
                 ([], L, "18/12/2026", "2027-01-10", 9, 21), ([], L, "2026-12-18", "2027-1-10", 9, 21),
                 ([], L, "2026-12-18", "2027-01-10", 0, 21), ([], L, "2026-12-18", "2027-01-10", 9, -1),
                 ([], L, "2026-12-18", "2027-01-10", 9, 10 ** 12), ([["d", "2026-12-17", 1]] * 501, L, "2026-12-18", "2027-01-10", 9, 21)]
        for args in cases:
            with self.subTest(args=str(args)[:60]):
                out = None
                with self.assertRaises(DockRefused) as ctx:
                    out = dock_window(*args)
                self.assertIsNone(out)
                self.assertIsInstance(ctx.exception, WindowRefused)


class ReviewTests(unittest.TestCase):
    def test_no_overflow_at_calendar_end(self):
        r = dock_window([], [["x", "9999-12-31", 1]], "2026-12-18", "2027-01-10", 9, 21)
        self.assertFalse(r["planned"]["feasible"])
        r = dock_window([["d", "9999-12-31", 1]], [["x", "9999-12-30", 1]], "9999-12-29", "9999-12-31", 1, 0)
        self.assertEqual((r["planned"]["feasible"], r["planned"]["orders_changed"]), (True, 0))

    def test_exact_pair_avoids_split(self):
        donors = [["a", iso(6), 5], ["b", iso(6), 4], ["c", iso(6), 3]]
        p = dock_window(donors, [["l", iso(4), 7]], iso(5), iso(30), 9, 0)["planned"]
        self.assertEqual(p["swaps"], [["b", iso(6), 4, False], ["c", iso(6), 3, False]])
        self.assertEqual((p["orders_changed"], p["units_moved"], p["splits"], p["split_search"]), (2, 7, 0, "exhaustive"))

    def test_split_proven_when_no_exact_set(self):
        p = dock_window([["a", iso(6), 5], ["b", iso(6), 4]], [["l", iso(4), 7]], iso(5), iso(30), 9, 0)["planned"]
        self.assertEqual((p["orders_changed"], p["splits"], p["split_search"]), (2, 1, "exhaustive"))

    def test_bounded_search_does_not_claim_minimal_split(self):
        donors = [[f"d{k:02d}", iso(6), 2] for k in range(30)]
        p = dock_window(donors, [["l", iso(4), 21]], iso(5), iso(30), 21, 0)["planned"]
        self.assertEqual((p["orders_changed"], p["splits"], p["split_search"]), (11, 1, "bounded"))
        self.assertTrue(check_witness(p, donors, [["l", iso(4), 21]], iso(5), iso(30), 21, 0))

    def test_decide_by_is_first_day_touched_by_the_witness(self):
        p = dock_window([["d", iso(6), 2]], [["l", iso(4), 2]], iso(5), iso(30), 2, 0)["planned"]
        self.assertEqual((p["decide_by"], p["last_swap_day"]), (iso(4), iso(6)))

if __name__ == "__main__":
    unittest.main()
