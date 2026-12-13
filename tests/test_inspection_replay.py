"""Synthetic tests for rushproof.inspection_replay. No external files, standard library only."""
import copy
import itertools
import random
import unittest
from datetime import date, timedelta

from rushproof.inspection_replay import replay


def lot(lid, exp, qty, sku="PART004", avail="2026-12-11"):
    return {"id": lid, "sku": sku, "quantity": qty, "available_on": avail, "expires_on": exp}


def order(oid, ship, need, **other):
    demand = dict(other)
    if need is not None:
        demand["PART004"] = need
    return {"id": oid, "ship_by": ship, "demand": demand}


def base():
    # A: Dec 11 -> Jan 1 is exactly 21 days (inclusive yes, strict no). B: Dec 20 -> Jan 10 is exactly 21 days.
    return {
        "as_of": "2026-12-11", "min_shelf_life_days": 21,
        "orders": [order("o1", "2026-12-11", 2, PART001=1), order("o2", "2026-12-11", None, PART001=5),
                   order("o3", "2026-12-15", 3), order("o4", "2026-12-18", 2), order("o5", "2026-12-20", 1),
                   order("zz", "2026-12-11", 9)],                       # outside the portfolio, never drawn
        "lots": [lot("B", "2027-01-10", 4), lot("H", "2027-01-20", 5), lot("A", "2027-01-01", 3),
                 lot("X", "2027-03-01", 100, sku="PART001")],
    }


IDS = {"o1", "o2", "o3", "o4", "o5"}
PROT = {"o1", "o3"}


class Rows(unittest.TestCase):
    def test_inclusive_hold_h_partial_and_greedy_undo(self):
        rows = replay(base(), "inclusive", IDS, PROT, {"o1", "o2", "o3", "o5"}, {"o1", "o2", "o3", "o5"}, "H")
        self.assertEqual(rows, [["o1", "2026-12-11", 2, 0, True], ["o2", "2026-12-11", 0, 0, True],
                                ["o3", "2026-12-15", 3, 0, True], ["o4", "2026-12-18", 2, 1, False],
                                ["o5", "2026-12-20", 1, 1, True]])           # o4 gives back 1 unit, o5 takes it

    def test_strict_boundary_excludes_exactly_21_days(self):
        rows = replay(base(), "strict", IDS, PROT, {"o1", "o2", "o4"}, {"o1", "o2", "o4"}, "H")
        self.assertEqual([r[3:] for r in rows], [[0, True], [0, True], [1, False], [2, True], [1, False]])

    def test_withheld_lot_changes_the_outcome(self):
        rows = replay(base(), "strict", IDS, PROT, IDS, IDS, "A")
        self.assertEqual([r[3:] for r in rows], [[0, True]] * 5)

    def test_types_are_exact(self):
        row = replay(base(), "inclusive", IDS, PROT, {"o2"}, {"o2"}, "H")[0]
        self.assertEqual([type(v) for v in row], [str, str, int, int, bool])

    def test_lot_not_yet_available_is_not_eligible(self):
        snap = {"orders": [order("a", "2026-12-15", 4), order("b", "2026-12-18", 4)],
                "lots": [lot("L", "2027-02-01", 10, avail="2026-12-16"), lot("M", "2027-02-01", 1)]}
        rows = replay(snap, "strict", {"a", "b"}, set(), {"b"}, {"b"}, "M")
        self.assertEqual([r[3:] for r in rows], [[4, False], [0, True]])

    def test_same_day_orders_follow_id_and_fefo_by_expiry_then_id(self):
        snap = {"orders": [order("b", "2026-12-11", 2), order("a", "2026-12-11", 2)],
                "lots": [lot("L2", "2027-02-01", 2), lot("L1", "2027-02-01", 1), lot("E", "2027-01-15", 1),
                         lot("Z", "2027-05-01", 1)]}
        rows = replay(snap, "strict", {"a", "b"}, set(), {"a"}, {"a"}, "Z")
        self.assertEqual([r[0] for r in rows], ["a", "b"])
        self.assertEqual([r[3:] for r in rows], [[0, True], [0, True]])

    def test_pure_and_deterministic(self):
        snap = base()
        frozen = copy.deepcopy(snap)
        args = ("inclusive", set(IDS), set(PROT), {"o1", "o2", "o3"}, {"o1", "o2", "o3"}, "H")
        first = replay(snap, *args)
        self.assertEqual(replay(snap, *args), first)
        self.assertEqual(snap, frozen)
        self.assertEqual(args[1], IDS)


class Rejects(unittest.TestCase):
    def check(self, *args, snap=None):
        with self.assertRaises(ValueError):
            replay(base() if snap is None else snap, *args)

    def test_infeasible_plans(self):
        self.check("inclusive", IDS, PROT, IDS, {"o1", "o2"}, "H")           # protect short
        self.check("inclusive", IDS, PROT, {"o1", "o2"}, IDS, "H")           # volume short

    def test_omits_order_without_part004(self):
        self.check("inclusive", IDS, PROT, {"o1", "o3"}, {"o1", "o2", "o3"}, "H")
        self.check("inclusive", IDS, PROT, {"o1", "o2", "o3"}, {"o1", "o3"}, "H")

    def test_stray_ids(self):
        self.check("inclusive", IDS, PROT, {"o2", "zz"}, {"o2"}, "H")       # in snapshot, not in portfolio
        self.check("inclusive", IDS, PROT, {"o2"}, {"o2", "ghost"}, "H")
        self.check("inclusive", IDS, {"o1", "zz"}, {"o2"}, {"o2"}, "H")
        self.check("inclusive", IDS | {"ghost"}, PROT, {"o2"}, {"o2"}, "H")

    def test_not_sets_of_strings(self):
        self.check("inclusive", sorted(IDS), PROT, {"o2"}, {"o2"}, "H")
        self.check("inclusive", IDS, PROT, ("o2",), {"o2"}, "H")
        self.check("inclusive", IDS, PROT, {"o2"}, {"o2", 1}, "H")
        self.check("inclusive", IDS, {"o1", None}, {"o2"}, {"o2"}, "H")

    def test_bad_lot_or_policy(self):
        self.check("inclusive", IDS, PROT, {"o2"}, {"o2"}, "X")             # PART001 lot
        self.check("inclusive", IDS, PROT, {"o2"}, {"o2"}, "h")
        self.check("inclusive", IDS, PROT, {"o2"}, {"o2"}, None)
        self.check("Strict", IDS, PROT, {"o2"}, {"o2"}, "H")

    def test_malformed_snapshot(self):
        args = ("inclusive", IDS, PROT, {"o2"}, {"o2"}, "H")
        for corrupt in (lambda s: s["orders"][0]["demand"].update(PART004=True),
                        lambda s: s["orders"][0]["demand"].update(PART004=-1),
                        lambda s: s["orders"][0]["demand"].update(PART004=1.0),
                        lambda s: s["orders"][2].update(ship_by="2026-12-1"),
                        lambda s: s["orders"].append(order("o1", "2026-12-11", 0)),
                        lambda s: s["lots"].append(lot("A", "2027-01-01", 1)),
                        lambda s: s["lots"][0].update(quantity="4"),
                        lambda s: s["lots"][0].update(expires_on=20270110),
                        lambda s: s.update(min_shelf_life_days=14)):
            snap = base()
            corrupt(snap)
            self.check(*args, snap=snap)


def hall_feasible(chosen, lots, strict):
    """Independent check: Hall's condition over every subset of the chosen orders (splittable units)."""
    def ok(l, ship):
        gap = (l[2] - ship).days
        return l[1] <= ship and (gap > 21 if strict else gap >= 21)
    for r in range(1, len(chosen) + 1):
        for group in itertools.combinations(chosen, r):
            need = sum(n for _, _, n in group)
            reach = sum(l[3] for l in lots if any(ok(l, ship) for _, ship, _ in group))
            if need > reach:
                return False
    return True


class Random(unittest.TestCase):
    def test_feasibility_matches_hall_brute_force(self):
        rng, cut = random.Random(2044), date(2026, 12, 11)
        accepted = rejected = 0
        for _ in range(400):
            orders = [(f"o{i}", cut + timedelta(rng.randrange(12)), rng.choice([0, 0, 1, 2, 3, 4])) for i in range(rng.randint(1, 7))]
            lots = [(f"L{j}", cut + timedelta(rng.choice([0, 0, 3, 6])), cut + timedelta(rng.randrange(18, 36)), rng.randint(0, 6))
                    for j in range(rng.randint(1, 4))] + [("HOLD", cut, cut + timedelta(30), 9)]
            snap = {"orders": [order(o, s.isoformat(), n) for o, s, n in orders],
                    "lots": [lot(l, e.isoformat(), q, avail=a.isoformat()) for l, a, e, q in lots]}
            policy = rng.choice(["strict", "inclusive"])
            ids = {o for o, _, _ in orders}
            plan = {o for o, _, n in orders if n == 0 or rng.random() < 0.6}
            feasible = hall_feasible([t for t in orders if t[0] in plan], lots[:-1], policy == "strict")
            if feasible:
                rows = replay(snap, policy, ids, set(), plan, plan, "HOLD")
                self.assertEqual(len(rows), len(ids))
                self.assertTrue(all(r[3] <= r[2] and (r[4] or r[2] > 0) for r in rows))
                accepted += 1
            else:
                with self.assertRaises(ValueError):
                    replay(snap, policy, ids, set(), plan, plan, "HOLD")
                rejected += 1
        self.assertGreater(accepted, 50)
        self.assertGreater(rejected, 50)


if __name__ == "__main__":
    unittest.main()
