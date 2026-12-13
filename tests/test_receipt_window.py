"""receipt_window: synthetic cases and an independent max-flow brute force. No files, no network."""
import random
import unittest
from datetime import date, timedelta

from rushproof.receipt_window import MAX_POLICY_DAYS, MAX_SPAN_DAYS, WindowRefused, receipt_window

D0 = date(2026, 12, 11)
iso = lambda k: (D0 + timedelta(days=k)).isoformat()


def feasible(dem, lots, policy, extra=None):
    """Exact max-flow check. dem {offset: units}, lots [(expiry offset, qty, arrival offset)]."""
    all_lots = list(lots) + ([extra] if extra else [])
    days = sorted(dem)
    n = 2 + len(all_lots) + len(days)
    cap = [[0] * n for _ in range(n)]
    for i, (e, q, a) in enumerate(all_lots):
        cap[0][1 + i] = q
        for j, d in enumerate(days):
            if a <= d and e > d + policy:
                cap[1 + i][1 + len(all_lots) + j] = 10 ** 9
    for j, d in enumerate(days):
        cap[1 + len(all_lots) + j][n - 1] = dem[d]
    flow = 0
    while True:
        prev, stack = [-1] * n, [0]
        prev[0] = 0
        while stack:
            u = stack.pop()
            for v in range(n):
                if cap[u][v] > 0 and prev[v] < 0:
                    prev[v] = u
                    stack.append(v)
        if prev[n - 1] < 0:
            return flow == sum(dem.values())
        f, v = 10 ** 9, n - 1
        while v:
            f, v = min(f, cap[prev[v]][v]), prev[v]
        v = n - 1
        while v:
            cap[prev[v]][v] -= f
            cap[v][prev[v]] += f
            v = prev[v]
        flow += f


def brute(dem, lots, policy):
    base = [(e, q, 0) for e, q in lots]
    if feasible(dem, base, policy):
        return 0, []
    last = max(dem)
    for q in range(1, sum(dem.values()) + 1):
        wins = []
        for a in range(last + 1):
            for e in range(a + policy + 1, last + policy + 2):
                if feasible(dem, base, policy, (e, q, a)):
                    wins.append((a, e))
                    break
        if wins:
            return q, wins


class WindowTests(unittest.TestCase):
    def test_late_lot_cannot_serve_but_frees_originals(self):
        # Day 2 needs 3, day 6 needs 2. Original lot: 3 units, last serving day 7 (expiry 7 + 2 + 1).
        r = receipt_window({iso(2): 3, iso(6): 2}, [[iso(10), 3]], iso(0), 2)
        self.assertEqual(r["quantity"], 2)
        # A receipt arriving on day 5 never reaches day 2, but it takes day 6 and frees the original lot for day 2.
        self.assertIn({"arrival": iso(5), "min_expiry": iso(9)}, r["windows"])
        self.assertEqual(r["windows"][-1], {"arrival": iso(6), "min_expiry": iso(9)})
        self.assertEqual(len(r["windows"]), 7)

    def test_arrival_after_the_shortage_is_impossible(self):
        # The only shortage is on day 4 and nothing later can release stock: arrivals after day 4 are left out.
        r = receipt_window({iso(4): 5}, [[iso(30), 2]], iso(0), 0)
        self.assertEqual(r, {"quantity": 3, "windows": [{"arrival": iso(k), "min_expiry": iso(5)} for k in range(5)]})

    def test_nothing_missing_gives_empty_list(self):
        self.assertEqual(receipt_window({iso(3): 2}, [[iso(10), 2]], iso(0), 5), {"quantity": 0, "windows": []})
        self.assertEqual(receipt_window({}, [], iso(0), 21), {"quantity": 0, "windows": []})

    def test_expiry_is_strictly_after_day_plus_policy(self):
        # Expiry exactly day + policy does not serve that day.
        self.assertEqual(receipt_window({iso(1): 1}, [[iso(4), 1]], iso(0), 3)["quantity"], 1)
        self.assertEqual(receipt_window({iso(1): 1}, [[iso(5), 1]], iso(0), 3)["quantity"], 0)

    def test_insufficient_quantity_fails_every_window(self):
        dem, lots, policy = {1: 2, 3: 4, 5: 1}, [(7, 2), (12, 1)], 2
        q, wins = brute(dem, lots, policy)
        base = [(e, x, 0) for e, x in lots]
        self.assertTrue(q > 0 and wins)
        for a in range(6):
            for e in range(a + policy + 1, 40):
                self.assertFalse(feasible(dem, base, policy, (e, q - 1, a)))

    def test_matches_max_flow_brute_force(self):
        rng = random.Random(1050)
        for _ in range(150):
            policy = rng.randint(0, 3)
            dem = {k: rng.randint(1, 4) for k in rng.sample(range(8), rng.randint(1, 4))}
            lots = [(rng.randint(0, 14), rng.randint(1, 5)) for _ in range(rng.randint(0, 3))]
            r = receipt_window({iso(k): v for k, v in dem.items()}, [[iso(e), q] for e, q in lots], iso(0), policy)
            q, wins = brute(dem, lots, policy)
            self.assertEqual(r["quantity"], q)
            self.assertEqual(r["windows"], [{"arrival": iso(a), "min_expiry": iso(e)} for a, e in wins])

    def test_refusals(self):
        ok_d, ok_l, s = {iso(2): 1}, [[iso(9), 1]], iso(0)
        cases = [(None, ok_l, s, 1), ({iso(2): 0}, ok_l, s, 1), ({iso(2): True}, ok_l, s, 1),
                 ({iso(2): 1.5}, ok_l, s, 1), ({"2026-02-30": 1}, ok_l, s, 1), ({"2026-12-1": 1}, ok_l, s, 1),
                 ({iso(-1): 1}, ok_l, s, 1), (ok_d, "x", s, 1), (ok_d, [[iso(9)]], s, 1), (ok_d, [[iso(9), 0]], s, 1),
                 (ok_d, [[iso(9), -2]], s, 1), (ok_d, [["2027-13-01", 1]], s, 1), (ok_d, [[iso(9), 1]] * 1001, s, 1),
                 (ok_d, ok_l, "11/12/2026", 1), (ok_d, ok_l, s, -1), (ok_d, ok_l, s, True), (ok_d, ok_l, s, 1.0),
                 ({iso(MAX_SPAN_DAYS): 1}, ok_l, s, 1)]
        for args in cases:
            with self.subTest(args=str(args)[:70]):
                out = None
                with self.assertRaises(WindowRefused):
                    out = receipt_window(*args)
                self.assertIsNone(out)


class CalendarEdgeTests(unittest.TestCase):
    def test_no_overflow_error_at_calendar_end_or_huge_policy(self):
        cases = [({"9999-12-31": 1}, [], "9999-12-31", 1), ({"9999-12-30": 1}, [], "9999-12-30", 1),
                 ({"2026-12-12": 1}, [], "2026-12-11", 10 ** 12),
                 ({"2026-12-12": 1}, [], "2026-12-11", MAX_POLICY_DAYS + 1),
                 ({"9999-12-31": 1}, [["9999-12-31", 1]], "9999-12-31", 0)]
        for args in cases:
            with self.subTest(args=args):
                out = None
                with self.assertRaises(WindowRefused) as ctx:
                    out = receipt_window(*args)
                self.assertIsNone(out)
                self.assertNotIsInstance(ctx.exception, OverflowError)

    def test_calendar_end_still_works_when_representable(self):
        self.assertEqual(receipt_window({"9999-12-29": 1}, [], "9999-12-29", 1),
                         {"quantity": 1, "windows": [{"arrival": "9999-12-29", "min_expiry": "9999-12-31"}]})
        self.assertEqual(receipt_window({"9999-12-29": 1}, [["9999-12-31", 1]], "9999-12-29", 1),
                         {"quantity": 0, "windows": []})
        r = receipt_window({"2026-12-12": 1}, [], "2026-12-11", MAX_POLICY_DAYS)
        self.assertEqual(r["quantity"], 1)
        self.assertEqual(r["windows"][0]["min_expiry"], (date(2026, 12, 12) + timedelta(days=MAX_POLICY_DAYS + 1)).isoformat())

if __name__ == "__main__":
    unittest.main()
