"""Tests for rushproof.dock_guarantee on synthetic data only."""
import itertools
import unittest
from datetime import date

from rushproof.dock_guarantee import MAX_QUANTITY_FLOOR, GuaranteeRefused, guarantee
from rushproof.dock_window import dock_window

D = [["d1", "2026-12-20", 3], ["d2", "2026-12-22", 4], ["d3", "2026-12-23", 2]]
L = [["l1", "2026-12-17", 3], ["l2", "2026-12-18", 4]]


def g(donors=D, losses=L, earliest="2026-12-18", latest="2026-12-19", expiry="2027-01-20", q=7, policy=21):
    return guarantee(donors, losses, earliest, latest, expiry, q, policy)


class Contract(unittest.TestCase):
    def test_feasible_fields_and_plan_from_worst_case(self):
        r = g()
        self.assertTrue(r["feasible"])
        self.assertEqual(r["needed"], 7)
        self.assertEqual(r["capacity"], 9)
        self.assertIs(r["simulation_only"], True)
        self.assertIs(r["release_allowed"], False)
        self.assertEqual(r["worst_case"], {"arrival": "2026-12-19", "expiry": "2027-01-20", "quantity": 7})
        expected = dock_window(D, L, "2026-12-19", "2027-01-20", 7, 21)["planned"]
        self.assertEqual(r["plan"], expected)
        self.assertEqual(r["plan"]["units_moved"], 7)
        self.assertEqual(r["stress"], {"one_unit_short": False, "one_day_late": True})

    def test_quantity_floor_zero_is_infeasible_with_reason(self):
        r = g(q=0)
        self.assertFalse(r["feasible"])
        self.assertIsNone(r["plan"])
        self.assertIsNone(r["stress"])
        self.assertEqual(r["needed"], 7)
        self.assertIn("losses need 7 units, the extra lot has 0", r["reason"])

    def test_capacity_limit_does_not_depend_on_quantity(self):
        donors = [["d1", "2026-12-20", 2], ["d2", "2026-12-17", 9]]       # d2 ships before any arrival
        r = g(donors=donors, q=100)
        self.assertFalse(r["feasible"])
        self.assertEqual(r["capacity"], 2)
        self.assertIn("7 units must be freed, eligible donors hold 2", r["reason"])

    def test_expiry_floor_strict_21_versus_inclusive_20(self):
        # donor on 2026-12-20, expiry 2027-01-10: 21 days exactly, strict refuses, inclusive (20) accepts.
        donors = [["d1", "2026-12-20", 7]]
        self.assertFalse(g(donors=donors, expiry="2027-01-10", policy=21)["feasible"])
        self.assertEqual(g(donors=donors, expiry="2027-01-10", policy=21)["capacity"], 0)
        r = g(donors=donors, expiry="2027-01-10", policy=20)
        self.assertTrue(r["feasible"])
        self.assertEqual(r["capacity"], 7)
        self.assertTrue(g(donors=donors, expiry="2027-01-11", policy=21)["feasible"])

    def test_latest_arrival_decides_and_window_change_matters(self):
        donors = [["d1", "2026-12-19", 7]]
        self.assertTrue(g(donors=donors, earliest="2026-12-18", latest="2026-12-19")["feasible"])
        r = g(donors=donors, earliest="2026-12-18", latest="2026-12-20")
        self.assertFalse(r["feasible"])
        self.assertEqual(r["worst_case"]["arrival"], "2026-12-20")
        self.assertIn("eligible donors hold 0", r["reason"])

    def test_direct_loss_after_latest_needs_no_donor(self):
        r = g(donors=[], losses=[["l9", "2026-12-21", 2]], q=2)
        self.assertTrue(r["feasible"])
        self.assertEqual(r["plan"]["direct"], [["l9", 2]])
        self.assertEqual(r["plan"]["swaps"], [])
        self.assertEqual(r["stress"]["one_unit_short"], False)

    def test_worst_case_equivalence_by_exhaustive_scenarios(self):
        """feasible iff every scenario in the box is feasible, and the worst plan is valid in each scenario."""
        days = ["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]
        expiries = ["2027-01-10", "2027-01-11", "2027-01-13", "2027-01-14"]
        for policy, (i, j), e, q in itertools.product((20, 21), itertools.combinations_with_replacement(range(4), 2),
                                                      expiries, range(0, 10)):
            r = g(earliest=days[i], latest=days[j], expiry=e, q=q, policy=policy)
            every = True
            for a, e2, q2 in itertools.product(days[i:j + 1], expiries[expiries.index(e):], range(max(q, 1), 11)):
                planned = dock_window(D, L, a, e2, q2, policy)["planned"]
                every = every and planned["feasible"]
                if r["feasible"]:
                    self.assertTrue(planned["feasible"])
                    ok = lambda d: a <= d and (date.fromisoformat(e2) - date.fromisoformat(d)).days > policy
                    for lid, _ in r["plan"]["direct"]:
                        self.assertTrue(ok(dict((x[0], x[1]) for x in L)[lid]))
                    for did, dday, _, _ in r["plan"]["swaps"]:
                        self.assertTrue(ok(dday))
            if q == 0:
                every = False
            self.assertEqual(r["feasible"], every, (policy, days[i], days[j], e, q))


class Refusals(unittest.TestCase):
    def test_invalid_inputs(self):
        bad = [
            dict(donors="x"), dict(losses=[]), dict(losses=[["l1", "2026-12-17", 0]]),
            dict(losses=[["d1", "2026-12-17", 1]]), dict(donors=[["d1", "2026-13-01", 1]]),
            dict(earliest="2026-12-20", latest="2026-12-19"), dict(earliest="18/12"),
            dict(expiry=None), dict(q=-1), dict(q=True), dict(q=1.0), dict(q=MAX_QUANTITY_FLOOR + 1),
            dict(policy=-1), dict(policy=3651), dict(earliest="2000-01-01", latest="2026-12-19"),
            dict(donors=[[" d1", "2026-12-20", 1]]), dict(donors=[["d1", "2026-12-20"]]),
        ]
        for kw in bad:
            with self.assertRaises(GuaranteeRefused, msg=kw):
                g(**kw)

    def test_calendar_end_does_not_overflow(self):
        r = g(donors=[], losses=[["l1", "9999-12-31", 1]], earliest="9999-12-31", latest="9999-12-31",
              expiry="9999-12-31", q=1, policy=0)
        self.assertFalse(r["feasible"])
        r = g(donors=[], losses=[["l1", "9999-12-30", 1]], earliest="9999-12-30", latest="9999-12-30",
              expiry="9999-12-31", q=1, policy=0)
        self.assertTrue(r["feasible"])
        self.assertIs(r["stress"]["one_day_late"], False)
        self.assertIs(r["stress"]["one_unit_short"], False)


if __name__ == "__main__":
    unittest.main()
