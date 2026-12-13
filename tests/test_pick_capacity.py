"""assess: who is displaced when only the first `capacity` PART004 picks finish. Small embedded cases only."""
import unittest

from rushproof.pick_capacity import CapacityRefused, assess, single_queue

ORDERS = [{"id": "a", "day": "2026-12-05"}, {"id": "n1", "day": "2026-12-05"}, {"id": "b", "day": "2026-12-06"},
          {"id": "c", "day": "2026-12-06"}, {"id": "n2", "day": "2026-12-07"}, {"id": "d", "day": "2026-12-08"}]
CANONICAL = ["a", "b", "c", "d"]
TIE_SWAP = ["a", "c", "b", "d"]          # only equal original days swapped
CROSS = ["d", "a", "b", "c"]             # a later original day moved first


class AssessTests(unittest.TestCase):
    def test_canonical_never_displaces_and_ships_in_order(self):
        for k in range(5):
            r = assess(ORDERS, CANONICAL, CANONICAL, k)
            self.assertEqual((r["displaced_by_id"], r["anticipated_by_id"], r["displaced_by_date"]), ([], [], 0))
            self.assertEqual(r["picks_to_cover_target_by_id"], k)
            self.assertEqual(r["complete_baskets"], 2 + k)
        self.assertEqual(assess(ORDERS, CANONICAL, CANONICAL, 1)["ship_prefix_strict"], 2)   # a, n1, stop at b

    def test_tie_swap_moves_ids_but_no_date(self):
        r = assess(ORDERS, CANONICAL, TIE_SWAP, 2)
        self.assertEqual((r["displaced_by_id"], r["anticipated_by_id"]), (["b"], ["c"]))
        self.assertEqual((r["displaced_by_date"], r["date_loss"]), (0, {}))
        self.assertEqual(r["ship_prefix_strict"], 2)       # b not ready blocks strict ID priority
        self.assertEqual(r["ship_prefix_by_date"], 3)      # c ships, same day as b
        self.assertEqual((r["picks_to_cover_target_by_id"], r["picks_to_cover_target_by_date"]), (3, 2))

    def test_cross_day_move_displaces_the_earlier_promise(self):
        r = assess(ORDERS, CANONICAL, CROSS, 1)
        self.assertEqual((r["displaced_by_id"], r["anticipated_by_id"]), (["a"], ["d"]))
        self.assertEqual((r["date_loss"], r["date_gain"]), ({"2026-12-05": 1}, {"2026-12-08": 1}))
        self.assertEqual((r["ship_prefix_strict"], r["ship_prefix_by_date"]), (0, 1))
        self.assertEqual(r["picks_to_cover_target_by_date"], 2)
        full = assess(ORDERS, CANONICAL, CROSS, 4)
        self.assertEqual((full["displaced_by_id"], full["ship_prefix_strict"]), ([], 6))

    def test_refusals(self):
        bad = [
            (ORDERS, CANONICAL, CANONICAL, 5), (ORDERS, CANONICAL, CANONICAL, -1), (ORDERS, CANONICAL, CANONICAL, True),
            (ORDERS, CANONICAL, CANONICAL[:3], 1), (ORDERS, CANONICAL, ["a", "a", "b", "c"], 1),
            (ORDERS, ["b", "a", "c", "d"], CANONICAL, 1), (ORDERS, CANONICAL + ["x"], CANONICAL + ["x"], 1),
            (ORDERS[::-1], CANONICAL, CANONICAL, 1), ([], [], [], 0),
            ([{"id": "a", "day": "2026-12-05T08:00"}], ["a"], ["a"], 1),
            ([{"id": " ", "day": "2026-12-05"}], [" "], [" "], 1),
            ([{"id": "a", "day": "2026-12-05", "x": 1}], ["a"], ["a"], 1),
            (ORDERS + [ORDERS[0]], CANONICAL, CANONICAL, 1),
        ]
        for args in bad:
            with self.subTest(args=str(args)[:60]), self.assertRaises(CapacityRefused):
                assess(*args)


    def test_first_cover_matches_a_naive_prefix_scan(self):
        from collections import Counter
        day = {o["id"]: o["day"] for o in ORDERS}
        for seq in (CANONICAL, TIE_SWAP, CROSS, ["d", "c", "b", "a"]):
            for k in range(5):
                r = assess(ORDERS, CANONICAL, seq, k)
                target, want = CANONICAL[:k], Counter(day[o] for o in CANONICAL[:k])
                naive_id = next(j for j in range(5) if set(target) <= set(seq[:j]))
                naive_date = next(j for j in range(5)
                                  if all(Counter(day[o] for o in seq[:j])[d] >= n for d, n in want.items()))
                self.assertEqual((r["picks_to_cover_target_by_id"], r["picks_to_cover_target_by_date"]),
                                 (naive_id, naive_date))


def snapshot():
    lot = lambda i, s, q, e: {"id": i, "sku": s, "quantity": q, "available_on": "2026-12-11", "expires_on": e}
    return {"as_of": "2026-12-11", "min_shelf_life_days": 21,
            "orders": [{"id": "A", "ship_by": "2026-12-14", "demand": {"X": 1, "Y": 1}},
                       {"id": "B", "ship_by": "2026-12-14", "demand": {"X": 1, "Y": 1}}],
            "lots": [lot("x1", "X", 1, "2027-01-10"), lot("x2", "X", 1, "2027-01-20"),
                     lot("y1", "Y", 1, "2027-01-10"), lot("y2", "Y", 1, "2027-01-20")]}


def plan(a, b):
    return [{"order_id": "A", "lot_id": a[0], "quantity": 1}, {"order_id": "A", "lot_id": a[1], "quantity": 1},
            {"order_id": "B", "lot_id": b[0], "quantity": 1}, {"order_id": "B", "lot_id": b[1], "quantity": 1}]


class SingleQueueTests(unittest.TestCase):
    def test_no_vacuous_sequence_or_malformed_keys(self):
        p = plan(("x1", "y1"), ("x2", "y2"))
        for sku, seq in (("Z", []), ([], ["A", "B"]), ("X", [1, "B"])):
            with self.assertRaises(CapacityRefused):
                single_queue(snapshot(), p, sku=sku, sequence=seq)
        for key in ("order_id", "lot_id"):
            with self.assertRaises(CapacityRefused):
                single_queue(snapshot(), [{**p[0], key: []}] + p[1:])

    def test_reproducible_plan_returns_the_witness(self):
        r = single_queue(snapshot(), plan(("x1", "y1"), ("x2", "y2")))
        self.assertEqual(r["queue"], ["A", "B"])
        self.assertTrue(r["unique_choice_at_every_step"])
        self.assertEqual(single_queue(snapshot(), plan(("x2", "y2"), ("x1", "y1")))["queue"], ["B", "A"])

    def test_cycle_between_two_skus_is_refused(self):
        with self.assertRaisesRegex(CapacityRefused, "no single FEFO queue reproduces the plan after 0 baskets"):
            single_queue(snapshot(), plan(("x1", "y2"), ("x2", "y1")))

    def test_fixed_sequence_that_contradicts_fefo_is_refused(self):
        with self.assertRaisesRegex(CapacityRefused, "no single FEFO queue"):
            single_queue(snapshot(), plan(("x1", "y1"), ("x2", "y2")), sku="X", sequence=["B", "A"])
        r = single_queue(snapshot(), plan(("x1", "y1"), ("x2", "y2")), sku="X", sequence=["A", "B"])
        self.assertEqual(r["queue"], ["A", "B"])

    def test_invalid_plans_are_refused(self):
        bad_snapshot = snapshot()
        bad_snapshot["orders"][1]["ship_by"] = "2026-12-15"
        cases = [
            (bad_snapshot, plan(("x1", "y1"), ("x2", "y2")), {}),
            (snapshot(), plan(("x1", "y1"), ("x2", "y2"))[:3], {}),
            (snapshot(), plan(("x1", "y1"), ("x1", "y2")), {}),
            (snapshot(), [dict(l, quantity=True) for l in plan(("x1", "y1"), ("x2", "y2"))], {}),
            (snapshot(), [dict(plan(("x1", "y1"), ("x2", "y2"))[0], order_id="Z")], {}),
            (snapshot(), plan(("x1", "y1"), ("x2", "y2")), {"sku": "X", "sequence": ["A"]}),
            ({"orders": []}, plan(("x1", "y1"), ("x2", "y2")), {}),
        ]
        for snap, lines, kw in cases:
            with self.subTest(kw=kw, n=len(lines)), self.assertRaises(CapacityRefused):
                single_queue(snap, lines, **kw)
        short = snapshot()
        short["lots"][0]["expires_on"] = "2027-01-04"   # 21 days on Dec 14: ineligible under the baseline rule
        with self.assertRaisesRegex(CapacityRefused, "not eligible"):
            single_queue(short, plan(("x1", "y1"), ("x2", "y2")))


if __name__ == "__main__":
    unittest.main()
