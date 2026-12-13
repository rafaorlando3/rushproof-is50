"""day_stability.solve on small embedded cases: same per-lot daily consumption as chronological FEFO, fewest changed
baskets with a proof, chronological order kept when nothing can be preserved, and refusals. No external files."""
from collections import Counter
import copy
from datetime import date
import unittest

from rushproof.day_stability import Refused, solve


def fefo(lots, held, orders, policy):
    """Independent chronological FEFO used only to build consistent test inputs."""
    rule = (lambda d: d >= 21) if policy == "inclusive" else (lambda d: d > 21)
    left = {l["id"]: l["qty"] - held.get(l["id"], 0) for l in lots}
    order = sorted(lots, key=lambda l: (l["expiry"], l["id"]))
    for o in orders:
        need, take = o["qty"], {}
        for l in order:
            gap = (date.fromisoformat(l["expiry"]) - date.fromisoformat(o["day"])).days
            if need and left[l["id"]] and rule(gap):
                t = min(need, left[l["id"]])
                left[l["id"]] -= t
                take[l["id"]] = t
                need -= t
        o["fefo"] = take
    return orders


def tiny():
    lots = [{"id": "a", "qty": 3, "expiry": "2027-01-04"}, {"id": "b", "qty": 5, "expiry": "2027-01-14"}]
    held = {"a": 1}
    orders = [{"id": "o1", "day": "2026-12-14", "qty": 1, "previous": {"b": 1}},
              {"id": "o2", "day": "2026-12-14", "qty": 1, "previous": {"a": 1}},
              {"id": "o3", "day": "2026-12-14", "qty": 2, "previous": {"a": 2}}]
    return {"policy": "inclusive", "held": held, "lots": lots, "orders": fefo(lots, held, orders, "inclusive")}


def scenario():
    """Mirrors the round's shape: a boundary lot partly held on Monday, a multi-lot previous basket, and later days
    whose previous lots are no longer consumed, so every basket there must change."""
    lots = [{"id": "edge", "qty": 12, "expiry": "2027-01-04"}, {"id": "mid", "qty": 10, "expiry": "2027-01-14"},
            {"id": "late", "qty": 12, "expiry": "2027-01-24"}, {"id": "last", "qty": 6, "expiry": "2027-01-27"}]
    held = {"edge": 8}
    mon = [("m1", 1, {"edge": 1}), ("m2", 1, {"edge": 1}), ("m3", 3, {"edge": 3}), ("m4", 1, {"edge": 1}),
           ("m5", 2, {"edge": 1, "mid": 1}), ("m6", 1, {"mid": 1}), ("m7", 3, {"edge": 3}), ("m8", 2, {"mid": 2})]
    tue = [("t1", 2, {"mid": 2}), ("t2", 1, {"mid": 1}), ("t3", 3, {"mid": 3})]
    orders = [{"id": i, "day": "2026-12-14", "qty": q, "previous": p} for i, q, p in mon]
    orders += [{"id": i, "day": "2026-12-15", "qty": q, "previous": p} for i, q, p in tue]
    return {"policy": "inclusive", "held": held, "lots": lots, "orders": fefo(lots, held, orders, "inclusive")}


def multi_lot(count):
    lots = [{"id": "a", "qty": 10, "expiry": "2027-01-04"}, {"id": "b", "qty": 10, "expiry": "2027-01-14"}]
    orders = [{"id": f"x{i}", "day": "2026-12-14", "qty": 4, "previous": {"a": 2, "b": 2}} for i in range(count)]
    return {"policy": "inclusive", "held": {}, "lots": lots, "orders": fefo(lots, {}, orders, "inclusive")}


class SolveTests(unittest.TestCase):
    def check_invariants(self, case, r):
        orders = {o["id"]: o for o in case["orders"]}
        expiry = {l["id"]: l["expiry"] for l in case["lots"]}
        self.assertEqual(sorted(r["sequence"]), sorted(orders))
        days = [orders[o]["day"] for o in r["sequence"]]
        self.assertEqual(days, sorted(days))
        for day in set(days):
            mine, canon = Counter(), Counter()
            for oid, o in orders.items():
                if o["day"] == day:
                    mine.update(r["picks"][oid])
                    canon.update(o["fefo"])
            self.assertEqual(mine, canon)
        for oid, o in orders.items():
            self.assertEqual(sum(r["picks"][oid].values()), o["qty"])
            self.assertGreaterEqual(min(expiry[k] for k in r["picks"][oid]), min(expiry[k] for k in o["previous"]))
        self.assertTrue(r["proof"]["optimal"])

    def test_tiny_keeps_two_of_three_with_one_unit_held(self):
        case = tiny()
        r = solve(copy.deepcopy(case))
        self.check_invariants(case, r)
        self.assertEqual((r["fefo_changed"], r["changed"]), (2, 1))
        self.assertEqual(r["picks"]["o1"], {"b": 1})

    def test_embedded_scenario(self):
        case = scenario()
        r = solve(copy.deepcopy(case))
        self.check_invariants(case, r)
        self.assertLess(r["changed"], r["fefo_changed"])
        per_day = {p["day"]: p for p in r["proof"]["per_day"]}
        self.assertEqual(per_day["2026-12-15"]["upper_bound"], 0)
        # Nothing can be kept on Tuesday, so the chronological order is preserved.
        tuesday = [o for o in r["sequence"] if o.startswith("t")]
        self.assertEqual(tuesday, ["t1", "t2", "t3"])

    def test_four_mixed_baskets_only_one_can_straddle_the_boundary(self):
        case = multi_lot(4)
        result = solve(case)
        self.check_invariants(case, result)
        self.assertEqual(result["changed"], 3)
        self.assertEqual(result["sequence"], ["x0", "x1", "x2", "x3"])
        self.assertEqual(result["proof"]["per_day"][0]["method"], "exact_subset")

    def test_large_day_without_a_certificate_is_refused(self):
        case = multi_lot(4)
        case["lots"][1]["qty"] = 18
        case["orders"].extend(dict(id=f"b{i}", day="2026-12-14", qty=1,
                                   previous={"b": 1}, fefo={"b": 1}) for i in range(9))
        with self.assertRaisesRegex(Refused, "no certified sequence"):
            solve(case)

    def test_no_reorder_for_an_already_optimal_queue(self):
        orders = [{"id": oid, "day": "2026-12-14", "qty": n, "previous": {"a": n}, "fefo": {"a": n}}
                  for oid, n in [("z", 2), ("b", 1), ("a", 1)]]
        case = dict(orders=orders, lots=[dict(id="a", qty=4, expiry="2027-01-09")],
                    held={}, policy="strict")
        result = solve(case)
        self.assertEqual(result["changed"], 0)
        self.assertEqual(result["sequence"], ["z", "b", "a"])

    def test_mixed_lot_capacity_need_not_fit_a_contiguous_block(self):
        # b:1 + c:1 exists in the pool, but a size-two block starts at 0 or 3, never 2.
        lots = [dict(id=k, qty=n, expiry=day) for k, n, day in
                [("a", 1, "2027-01-09"), ("b", 3, "2027-01-11"), ("c", 5, "2027-01-15")]]
        orders = [dict(id="x", day="2026-12-14", qty=3, previous={"a": 1, "b": 2}, fefo={"b": 3}),
                  dict(id="y", day="2026-12-14", qty=2, previous={"b": 1, "c": 1}, fefo={"c": 2})]
        result = solve(dict(orders=orders, lots=lots, policy="strict", held={"a": 1}))
        proof = result["proof"]["per_day"][0]
        self.assertEqual((proof["capacity_bound"], proof["upper_bound"], result["changed"]), (1, 0, 2))
        self.assertEqual(proof["method"], "exact_subset")
        self.assertEqual(result["sequence"], ["x", "y"])

    def test_refusals(self):
        def bad(edit, base=tiny):
            case = base()
            edit(case)
            return case
        cases = {
            "fefo tampered": bad(lambda c: c["orders"][0].update(fefo={"b": 1})),
            "held above stock": bad(lambda c: c.update(held={"a": 4})),
            "held bool": bad(lambda c: c.update(held={"a": True})),
            "held list": bad(lambda c: c.update(held=[])),
            "policy list": bad(lambda c: c.update(policy=[])),
            "strict infeasible": bad(lambda c: c.update(policy="strict")),
            "previous bool": bad(lambda c: c["orders"][1].update(previous={"a": True})),
            "previous sum": bad(lambda c: c["orders"][1].update(previous={"a": 2})),
            "previous overdraw": bad(lambda c: [o.update(previous={"a": o["qty"]}) for o in c["orders"]]),
            "previous ineligible": bad(lambda c: c["orders"][0].update(day="2026-12-31", previous={"a": 1})),
            "blank id": bad(lambda c: c["orders"][0].update(id=" ")),
            "datetime text": bad(lambda c: c["orders"][0].update(day="2026-12-14T00:00")),
            "compact date": bad(lambda c: c["lots"][0].update(expiry="20270104")),
            "zero qty": bad(lambda c: c["orders"][0].update(qty=0)),
            "empty orders": bad(lambda c: c.update(orders=[])),
            "no lots": bad(lambda c: c.update(lots=None)),
            "not chronological": bad(lambda c: c["orders"][0].update(day="2026-12-15")),
            "extra key": bad(lambda c: c.update(extra=1)),
            "too many multi-lot": multi_lot(5),
        }
        for label, case in cases.items():
            with self.subTest(label), self.assertRaises(Refused):
                solve(case)


if __name__ == "__main__":
    unittest.main()
