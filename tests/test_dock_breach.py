"""Tests for rushproof.dock_breach on synthetic data, with an exhaustive brute-force oracle."""
import itertools
import random
import unittest
from datetime import date

from rushproof.dock_breach import MAX_ROWS, MAX_UNITS, BreachRefused, breach


def row(i, day, units, a=True, c=True, baskets=2):
    return [i, day, units, a, c, baskets]


def brute(rows, old, arrival, expiry, qty, policy):
    """Independent oracle: every subset, greedy two-lot serving, loss, then the documented tie-break."""
    a, e = date.fromisoformat(arrival), date.fromisoformat(expiry)
    fits = lambda r: qty > 0 and a <= date.fromisoformat(r[1]) and (e - date.fromisoformat(r[1])).days > policy
    order = sorted(rows, key=lambda r: (r[1], r[0]))
    best = None
    for mask in range(1 << len(order)):
        kept = [r for k, r in enumerate(order) if not mask >> k & 1]
        plain = sum(r[2] for r in kept if not fits(r))
        left_old = old - plain
        if left_old < 0:
            continue
        extra_need = max(0, sum(r[2] for r in kept if fits(r)) - left_old)
        if extra_need > qty:
            continue
        dropped = [r for k, r in enumerate(order) if mask >> k & 1]
        loss = [sum(int(r[3]) for r in dropped), len(dropped), sum(int(r[4]) for r in dropped), sum(r[5] for r in dropped)]
        keep_vector = [0 if mask >> k & 1 else 1 for k in range(len(order))]
        key = (loss, [-x for x in keep_vector])
        if best is None or key < best[0]:
            best = (key, [r[0] for r in dropped])
    return best[0][0], best[1]


class Contract(unittest.TestCase):
    def test_empty_rows(self):
        r = breach([], 0, "2026-12-19", "2027-01-10", 0, 21)
        self.assertEqual(r["dropped"], [])
        self.assertEqual(r["loss"], [0, 0, 0, 0])
        self.assertEqual(r["new_units"], {})
        self.assertIs(r["simulation_only"], True)
        self.assertIs(r["release_allowed"], False)

    def test_enough_old_stock_drops_nothing_and_uses_no_extra(self):
        rows = [row("a", "2026-12-19", 2), row("b", "2026-12-20", 3)]
        r = breach(rows, 5, "2026-12-19", "2027-01-20", 9, 21)
        self.assertEqual((r["dropped"], r["new_units"], r["old_used"]), ([], {}, 5))

    def test_quantity_zero_drops_by_lexicographic_loss(self):
        rows = [row("a", "2026-12-19", 2, a=True), row("b", "2026-12-20", 2, a=False, c=False, baskets=1),
                row("c", "2026-12-21", 2, a=False, c=True)]
        r = breach(rows, 4, "2026-12-19", "2027-01-20", 0, 21)
        self.assertEqual(r["dropped"], ["b"])                   # not in A, not in C, fewest baskets
        self.assertEqual(r["loss"], [0, 1, 0, 1])

    def test_new_units_minimal_and_latest_first(self):
        rows = [row("a", "2026-12-19", 2), row("b", "2026-12-20", 2), row("c", "2026-12-21", 2)]
        r = breach(rows, 3, "2026-12-19", "2027-01-20", 9, 21)
        self.assertEqual(r["dropped"], [])
        self.assertEqual(r["new_units"], {"c": 2, "b": 1})
        self.assertEqual((r["old_used"], r["new_used"]), (3, 3))

    def test_strict_21_versus_inclusive_20(self):
        rows = [row("a", "2026-12-20", 3)]                       # 2027-01-10 is exactly 21 days later
        self.assertEqual(breach(rows, 0, "2026-12-19", "2027-01-10", 3, 21)["dropped"], ["a"])
        self.assertEqual(breach(rows, 0, "2026-12-19", "2027-01-10", 3, 20)["dropped"], [])

    def test_late_arrival_cannot_serve_earlier_day(self):
        rows = [row("a", "2026-12-19", 2), row("b", "2026-12-20", 2)]
        r = breach(rows, 2, "2026-12-20", "2027-01-31", 9, 21)
        self.assertEqual(r["dropped"], [])
        self.assertEqual(r["new_units"], {"b": 2})
        r = breach([row("a", "2026-12-19", 2), row("b", "2026-12-19", 2)], 2, "2026-12-20", "2027-01-31", 9, 21)
        self.assertEqual(r["dropped"], ["b"])                     # tie: keep the earliest id, drop the later

    def test_tie_break_drops_later_day_first(self):
        rows = [row("z", "2026-12-19", 1), row("a", "2026-12-22", 1)]
        self.assertEqual(breach(rows, 1, "2026-12-19", "2027-01-31", 0, 21)["dropped"], ["a"])

    def test_matches_brute_force_oracle(self):
        rng = random.Random(1252)
        days = ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"]
        for _ in range(400):
            n = rng.randint(0, 8)
            rows = [row(f"o{k}", rng.choice(days), rng.randint(1, 4), rng.random() < .6, rng.random() < .5,
                        rng.randint(1, 3)) for k in range(n)]
            old, qty = rng.randint(0, 8), rng.randint(0, 9)
            arrival = rng.choice(days)
            expiry = rng.choice(["2027-01-09", "2027-01-10", "2027-01-11", "2027-01-13"])
            policy = rng.choice([20, 21])
            r = breach(rows, old, arrival, expiry, qty, policy)
            loss, dropped = brute(rows, old, arrival, expiry, qty, policy)
            self.assertEqual((r["loss"], sorted(r["dropped"])), (loss, sorted(dropped)), (rows, old, arrival, expiry, qty))
            self.assertEqual(r, breach(rows, old, arrival, expiry, qty, policy))

    def test_input_order_does_not_matter(self):
        rows = [row("a", "2026-12-21", 2, a=False), row("b", "2026-12-19", 3), row("c", "2026-12-20", 1, c=False)]
        r1 = breach(rows, 2, "2026-12-19", "2027-01-20", 1, 21)
        r2 = breach(list(reversed(rows)), 2, "2026-12-19", "2027-01-20", 1, 21)
        self.assertEqual(r1, r2)


class Refusals(unittest.TestCase):
    def test_invalid(self):
        ok = [row("a", "2026-12-19", 1)]
        bad = [
            ("x", 0, "2026-12-19", "2027-01-10", 0, 21),
            ([["a", "2026-12-19", 1, True, True]], 0, "2026-12-19", "2027-01-10", 0, 21),
            ([row("a", "2026-12-19", 0)], 0, "2026-12-19", "2027-01-10", 0, 21),
            ([row("a", "2026-12-19", True)], 0, "2026-12-19", "2027-01-10", 0, 21),
            ([row("a", "2026-12-19", 1, a=1)], 0, "2026-12-19", "2027-01-10", 0, 21),
            ([row("a", "2026-12-19", 1, baskets=0)], 0, "2026-12-19", "2027-01-10", 0, 21),
            ([row("a", "2026-02-30", 1)], 0, "2026-12-19", "2027-01-10", 0, 21),
            ([row(" a", "2026-12-19", 1)], 0, "2026-12-19", "2027-01-10", 0, 21),
            (ok + ok, 0, "2026-12-19", "2027-01-10", 0, 21),
            (ok, -1, "2026-12-19", "2027-01-10", 0, 21),
            (ok, 0, "19/12/2026", "2027-01-10", 0, 21),
            (ok, 0, "2026-12-19", None, 0, 21),
            (ok, 0, "2026-12-19", "2027-01-10", -1, 21),
            (ok, 0, "2026-12-19", "2027-01-10", MAX_UNITS + 1, 21),
            (ok, 0, "2026-12-19", "2027-01-10", 0, -1),
            (ok, 0, "2026-12-19", "2027-01-10", 0, 3651),
            (ok, 0, "2026-12-19", "2027-01-10", 0, True),
            ([row(f"o{k}", "2026-12-19", 1) for k in range(MAX_ROWS + 1)], 0, "2026-12-19", "2027-01-10", 0, 21),
            ([row(f"o{k}", "2026-12-19", 1000) for k in range(400)], 0, "2026-12-19", "2027-01-10", 0, 21),
        ]
        for args in bad:
            with self.assertRaises(BreachRefused, msg=str(args)[:120]):
                breach(*args)

    def test_calendar_end(self):
        r = breach([row("a", "9999-12-31", 1)], 0, "9999-12-31", "9999-12-31", 1, 0)
        self.assertEqual(r["dropped"], ["a"])


class PriorNew(unittest.TestCase):
    def test_feasible_prior_moves_nothing(self):
        rows = [row("a", "2026-12-19", 2), row("b", "2026-12-20", 2), row("c", "2026-12-21", 2)]
        r = breach(rows, 3, "2026-12-19", "2027-01-20", 9, 21, prior_new={"a": 2, "b": 1})
        self.assertEqual((r["dropped"], r["new_units"], r["reallocated"], r["reallocated_units"]), ([], {"a": 2, "b": 1}, [], 0))
        self.assertNotIn("reallocated", breach(rows, 3, "2026-12-19", "2027-01-20", 9, 21))

    def test_shortfall_reduces_fewest_orders_and_ignores_dropped_prior(self):
        rows = [row("a", "2026-12-19", 3), row("b", "2026-12-20", 1), row("c", "2026-12-21", 2, a=False, c=False)]
        prior = {"a": 3, "b": 1, "c": 2}
        r = breach(rows, 1, "2026-12-19", "2027-01-20", 3, 21, prior_new=prior)
        self.assertEqual(r["dropped"], breach(rows, 1, "2026-12-19", "2027-01-20", 3, 21)["dropped"])
        self.assertEqual(r["dropped"], ["c"])
        # P = 4 > Hi = 3: one order, one unit. Largest room first: a (3) gives 1 back, b stays.
        self.assertEqual((r["new_units"], r["reallocated"], r["reallocated_units"]), ({"a": 2, "b": 1}, ["a"], 1))

    def test_ineligible_prior_is_forced_back_to_old(self):
        rows = [row("a", "2026-12-19", 2), row("b", "2026-12-21", 2)]
        r = breach(rows, 2, "2026-12-20", "2027-01-31", 9, 21, prior_new={"a": 2})        # arrival late for a
        self.assertEqual((r["dropped"], r["new_units"], r["reallocated"], r["reallocated_units"]), ([], {"b": 2}, ["a", "b"], 4))

    def test_allocation_matches_exhaustive_minimum(self):
        rng = random.Random(1258)
        days = ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"]
        for _ in range(400):
            n = rng.randint(0, 6)
            rows = [row(f"o{k}", rng.choice(days), rng.randint(1, 3), rng.random() < .6, rng.random() < .5,
                        rng.randint(1, 3)) for k in range(n)]
            old, qty, arrival = rng.randint(0, 8), rng.randint(0, 9), rng.choice(days)
            expiry, policy = rng.choice(["2027-01-10", "2027-01-11", "2027-01-13"]), rng.choice([20, 21])
            prior = {r[0]: rng.randint(0, r[2]) for r in rows if rng.random() < .7}
            base = breach(rows, old, arrival, expiry, qty, policy)
            r = breach(rows, old, arrival, expiry, qty, policy, prior_new=prior)
            self.assertEqual((r["dropped"], r["loss"], r["kept"]), (base["dropped"], base["loss"], base["kept"]))
            a, e = date.fromisoformat(arrival), date.fromisoformat(expiry)
            kept = [x for x in rows if x[0] not in r["dropped"]]
            fit = lambda x: qty > 0 and a <= date.fromisoformat(x[1]) and (e - date.fromisoformat(x[1])).days > policy
            best = None
            for xs in itertools.product(*[range(x[2] + 1) if fit(x) else (0,) for x in kept]):
                if sum(xs) > qty or sum(x[2] for x in kept) - sum(xs) > old:
                    continue
                cost = (sum(1 for x, v in zip(kept, xs) if v != prior.get(x[0], 0)),
                        sum(abs(v - prior.get(x[0], 0)) for x, v in zip(kept, xs)))
                best = cost if best is None or cost < best else best
            self.assertEqual((len(r["reallocated"]), r["reallocated_units"]), best, (rows, old, arrival, expiry, qty, prior))
            got = [r["new_units"].get(x[0], 0) for x in kept]
            self.assertTrue(all(v > 0 for v in r["new_units"].values()))
            self.assertTrue(sum(got) <= qty and sum(x[2] for x in kept) - sum(got) <= old)
            self.assertTrue(all(fit(x) or v == 0 for x, v in zip(kept, got)))
            self.assertEqual(r, breach(rows, old, arrival, expiry, qty, policy, prior_new=dict(reversed(list(prior.items())))))

    def test_prior_refusals(self):
        rows = [row("a", "2026-12-19", 2)]
        for prior in ([], {"z": 1}, {1: 1}, {"a": True}, {"a": -1}, {"a": 3}, {"a": 1.0}):
            with self.assertRaises(BreachRefused, msg=str(prior)):
                breach(rows, 0, "2026-12-19", "2027-01-20", 9, 21, prior_new=prior)
        with self.assertRaises(TypeError):
            breach(rows, 0, "2026-12-19", "2027-01-20", 9, 21, {"a": 1})


if __name__ == "__main__":
    unittest.main()
