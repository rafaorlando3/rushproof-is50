"""receipt_margin: synthetic limits and the IS50 scenario, embedded. No files, no network."""
import copy
import unittest
from datetime import date, timedelta

from rushproof.receipt_margin import MarginRefused, receipt_margin
from rushproof.receipt_window import WindowRefused

LOSSES = {"2026-12-17": 3, "2026-12-18": 4, "2026-12-19": 2}     # 5dd8951b, b6e91426, f43b0052


def brute(demand, arrival, expiry, policy):
    a, e = date.fromisoformat(arrival), date.fromisoformat(expiry)
    ok = lambda da, de: all(a + timedelta(days=da) <= date.fromisoformat(d)
                            and e - timedelta(days=de) > date.fromisoformat(d) + timedelta(days=policy) for d in demand)
    return ok(0, 0), ok(1, 0), ok(0, 1), ok(1, 1)


class MarginTests(unittest.TestCase):
    def test_scenario_eta_17_expiry_10_jan_is_fragile_on_two_days(self):
        r = receipt_margin(LOSSES, "2026-12-17", "2027-01-10", 21)
        self.assertEqual((r["units"], r["availability_slack_days"], r["expiry_slack_days"]), (9, 0, 0))
        self.assertEqual((r["status"], r["current_failures"]), ("fragile", []))
        self.assertEqual(r["vulnerable_arrival_plus_1"], ["2026-12-17"])
        self.assertEqual(r["vulnerable_expiry_minus_1"], ["2026-12-19"])
        self.assertEqual(r["vulnerable_both"], ["2026-12-17", "2026-12-19"])
        self.assertEqual((r["latest_arrival"], r["min_expiry"]), ("2026-12-17", "2027-01-10"))

    def test_earlier_arrival_still_fragile_on_expiry(self):
        r = receipt_margin(LOSSES, "2026-12-13", "2027-01-10", 21)
        self.assertEqual((r["availability_slack_days"], r["expiry_slack_days"], r["status"]), (4, 0, "fragile"))
        self.assertEqual(r["vulnerable_both"], ["2026-12-19"])

    def test_robust_needs_one_day_on_both_sides(self):
        r = receipt_margin(LOSSES, "2026-12-16", "2027-01-11", 21)
        self.assertEqual((r["availability_slack_days"], r["expiry_slack_days"], r["status"]), (1, 1, "robust"))
        self.assertEqual(r["vulnerable_both"], [])

    def test_negative_slack_is_current_failure_not_fragility(self):
        r = receipt_margin(LOSSES, "2026-12-18", "2027-01-09", 21)
        self.assertEqual((r["availability_slack_days"], r["expiry_slack_days"], r["status"]), (-1, -1, "fails"))
        self.assertEqual(r["current_failures"], ["2026-12-17", "2026-12-19"])
        self.assertEqual(r["vulnerable_both"], ["2026-12-18"])          # only the day still served now
        self.assertFalse(set(r["current_failures"]) & set(r["vulnerable_both"]))

    def test_strict_expiry_boundary(self):
        # expiry == day + policy fails, one day later passes with zero slack.
        self.assertEqual(receipt_margin({"2026-12-19": 1}, "2026-12-19", "2027-01-09", 21)["expiry_slack_days"], -1)
        self.assertEqual(receipt_margin({"2026-12-19": 1}, "2026-12-19", "2027-01-10", 21)["expiry_slack_days"], 0)
        self.assertEqual(receipt_margin({"2026-12-19": 1}, "2026-12-19", "2026-12-20", 0)["status"], "fragile")

    def test_simultaneous_shock_lists_each_day_once(self):
        r = receipt_margin({"2026-12-17": 1}, "2026-12-17", "2026-12-18", 0)
        self.assertEqual(r["vulnerable_arrival_plus_1"], ["2026-12-17"])
        self.assertEqual(r["vulnerable_expiry_minus_1"], ["2026-12-17"])
        self.assertEqual(r["vulnerable_both"], ["2026-12-17"])

    def test_matches_direct_shock_replay(self):
        for a in ("2026-12-12", "2026-12-16", "2026-12-17", "2026-12-18"):
            for e in ("2027-01-08", "2027-01-09", "2027-01-10", "2027-01-11", "2027-01-12"):
                for policy in (0, 20, 21):
                    r = receipt_margin(LOSSES, a, e, policy)
                    now, plus, minus, both = brute(LOSSES, a, e, policy)
                    self.assertEqual(r["status"] != "fails", now)
                    if now:
                        self.assertEqual(not r["vulnerable_arrival_plus_1"], plus)
                        self.assertEqual(not r["vulnerable_expiry_minus_1"], minus)
                        self.assertEqual(r["status"] == "robust", both)

    def test_pure(self):
        d = copy.deepcopy(LOSSES)
        self.assertEqual(receipt_margin(d, "2026-12-16", "2027-01-10", 21),
                         receipt_margin(dict(reversed(list(d.items()))), "2026-12-16", "2027-01-10", 21))
        self.assertEqual(d, LOSSES)

    def test_refusals(self):
        cases = [({}, "2026-12-16", "2027-01-10", 21), (None, "2026-12-16", "2027-01-10", 21),
                 ({"2026-12-17": 0}, "2026-12-16", "2027-01-10", 21), ({"2026-12-17": True}, "2026-12-16", "2027-01-10", 21),
                 ({"2026-12-17": 1.0}, "2026-12-16", "2027-01-10", 21), ({"2026-02-30": 1}, "2026-12-16", "2027-01-10", 21),
                 (LOSSES, "16/12/2026", "2027-01-10", 21), (LOSSES, "2026-12-16", "2027-1-10", 21),
                 (LOSSES, "2026-12-16", "2027-01-10", -1), (LOSSES, "2026-12-16", "2027-01-10", True),
                 (LOSSES, "2026-12-16", "2027-01-10", 10 ** 12), ({"9999-12-31": 1}, "9999-12-31", "9999-12-31", 1),
                 ({(date(2027, 1, 1) + timedelta(days=k)).isoformat(): 1 for k in range(401)}, "2027-01-01", "2030-01-01", 0)]
        for args in cases:
            with self.subTest(args=str(args)[:60]):
                out = None
                with self.assertRaises(MarginRefused) as ctx:
                    out = receipt_margin(*args)
                self.assertIsNone(out)
                self.assertIsInstance(ctx.exception, WindowRefused)
        with self.assertRaises(MarginRefused) as ctx:
            receipt_margin(*cases[-1])
        self.assertIn("more than 400", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
