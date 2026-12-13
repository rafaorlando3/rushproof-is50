"""promise_floor.check_floor: portable fixtures only."""
import copy
import unittest

from rushproof.promise_floor import FloorRefused, check_floor, check_product_floor

CAT = [
    {"id": "a1", "day": "2026-12-17", "customer": "A", "units": 2},
    {"id": "a2", "day": "2026-12-19", "customer": "A", "units": 1},
    {"id": "a3", "day": "2026-12-21", "customer": "A", "units": 3},
    {"id": "a4", "day": "2026-12-19", "customer": "A", "units": 3},
    {"id": "a5", "day": "2026-12-16", "customer": "A", "units": 1},
    {"id": "b1", "day": "2026-12-20", "customer": "B", "units": 1},
    {"id": "b2", "day": "2026-12-20", "customer": "B", "units": 1},
    {"id": "b3", "day": "2026-12-22", "customer": "B", "units": 1},
    {"id": "c1", "day": "2026-12-20", "customer": "C", "units": 3},
]


class FloorTests(unittest.TestCase):
    def test_identity_swap_same_day_same_units_keeps_floor(self):
        r = check_floor(CAT, ["a1", "b1"], ["a1", "b2"])
        self.assertTrue(r["ok"])
        self.assertEqual((r["breaches"], r["lost"], r["gained"]), ([], ["b1"], ["b2"]))

    def test_intermediate_day_breach_even_when_total_recovers(self):
        # Baseline serves A on 17 and 19. Candidate drops the 19 order and adds a later one on 21.
        r = check_floor(CAT, ["a1", "a2"], ["a1", "a3"])
        self.assertFalse(r["ok"])
        self.assertEqual(r["breaches"], [{"customer": "A", "day": "2026-12-19", "orders_short": 1, "units_short": 1}])
        self.assertEqual(r["candidate"]["units"], 5)        # more units in total, still a breach on the 19th

    def test_unit_surplus_does_not_hide_order_shortfall(self):
        # A: two orders (3 units) by the 19th in the baseline, one order of 3 units in the candidate.
        r = check_floor(CAT, ["a1", "a2"], ["a4"])
        self.assertEqual(r["breaches"], [{"customer": "A", "day": "2026-12-17", "orders_short": 1, "units_short": 2},
                                         {"customer": "A", "day": "2026-12-19", "orders_short": 1, "units_short": 0}])

    def test_neutral_order_count_with_fewer_units(self):
        r = check_floor(CAT, ["c1"], ["b1"])
        self.assertEqual(r["breaches"], [{"customer": "C", "day": "2026-12-20", "orders_short": 1, "units_short": 3}])
        r = check_floor(CAT, ["a4"], ["a2"])               # same day, same count, 2 units short
        self.assertEqual(r["breaches"], [{"customer": "A", "day": "2026-12-19", "orders_short": 0, "units_short": 2}])

    def test_earlier_service_allowed_later_not(self):
        r = check_floor(CAT, ["a2"], ["a5"])                # same units, three days earlier
        self.assertEqual((r["ok"], r["breaches"], r["lost"], r["gained"]), (True, [], ["a2"], ["a5"]))
        early = check_floor(CAT, ["a2"], ["a1"])            # 2 units on the 17th replace 1 unit on the 19th
        self.assertTrue(early["ok"])
        late = check_floor(CAT, ["b1"], ["b3"])
        self.assertEqual(late["breaches"], [{"customer": "B", "day": "2026-12-20", "orders_short": 1,
                                             "units_short": 1}])

    def test_deterministic_and_pure(self):
        args = (CAT, ["b2", "a1", "c1"], ["a5", "b1"])
        before = copy.deepcopy(args)
        r = check_floor(*args)
        self.assertEqual(r, check_floor(list(reversed(CAT)), list(reversed(args[1])), args[2]))
        self.assertEqual(args, before)
        self.assertEqual([b["customer"] for b in r["breaches"]], ["A", "C"])
        self.assertEqual(r["lost"], ["a1", "b2", "c1"])         # by day, customer, id
        self.assertTrue(all(b["orders_short"] >= 0 and b["units_short"] >= 0 for b in r["breaches"]))

    def test_refusals(self):
        row = CAT[0]
        bad_cat = [[], "x", CAT + [row], [dict(row, units=0)] + CAT[1:], [dict(row, units=True)] + CAT[1:],
                   [dict(row, units=1.0)] + CAT[1:], [dict(row, day="2026-02-30")] + CAT[1:],
                   [dict(row, day="2026-12-7")] + CAT[1:], [dict(row, customer="")] + CAT[1:],
                   [dict(row, id=" a1")] + CAT[1:], [dict(row, extra=1)] + CAT[1:]]
        cases = [(c, ["b1"], ["b1"]) for c in bad_cat]
        cases += [(CAT, ["zz"], []), (CAT, [], ["zz"]), (CAT, ["a1", "a1"], []), (CAT, [], ["b1", "b1"]),
                  (CAT, "a1", []), (CAT, [], None), (CAT, [1], []), (CAT, ["a1 "], [])]
        for args in cases:
            with self.subTest(args=str(args)[:70]):
                out = None
                with self.assertRaises(FloorRefused):
                    out = check_floor(*args)
                self.assertIsNone(out)


# Product mix per order, units add up to the catalog units.
PRODUCTS = {
    "a1": {"kitA": 2}, "a2": {"kitB": 1}, "a3": {"kitA": 1, "kitB": 2}, "a4": {"kitA": 3}, "a5": {"kitB": 1},
    "b1": {"kitA": 1}, "b2": {"kitC": 1}, "b3": {"kitA": 1}, "c1": {"kitA": 2, "kitC": 1},
}


class ProductFloorTests(unittest.TestCase):
    def test_same_fields_plus_product_breaches(self):
        base = check_floor(CAT, ["a1", "b1"], ["a1", "b1"])
        r = check_product_floor(CAT, ["a1", "b1"], ["a1", "b1"], PRODUCTS)
        self.assertEqual(set(r), set(base) | {"product_breaches"})
        self.assertEqual({k: r[k] for k in base}, base)
        self.assertEqual((r["ok"], r["product_breaches"]), (True, []))

    def test_false_balance_count_and_units_hold_product_does_not(self):
        # b1 (kitA) swapped for b2 (kitC): same customer, day and units. The count floor holds, the product floor not.
        plain = check_floor(CAT, ["a1", "b1"], ["a1", "b2"])
        r = check_product_floor(CAT, ["a1", "b1"], ["a1", "b2"], PRODUCTS)
        self.assertTrue(plain["ok"])
        self.assertFalse(r["ok"])
        self.assertEqual(r["breaches"], [])
        self.assertEqual(r["product_breaches"], [{"customer": "B", "day": "2026-12-20", "product": "kitA",
                                                  "units_short": 1}])
        self.assertEqual((r["lost"], r["gained"]), (["b1"], ["b2"]))

    def test_identity_change_with_product_floor_ok_still_reports_identities(self):
        # a2 (kitB, 19th) replaced by a5 (kitB, 16th): earlier, same product. ok, but a different order is served.
        r = check_product_floor(CAT, ["a2"], ["a5"], PRODUCTS)
        self.assertEqual((r["ok"], r["product_breaches"], r["lost"], r["gained"]), (True, [], ["a2"], ["a5"]))
        self.assertNotIn("equivalent", str(r))

    def test_intermediate_day_and_multi_product_order(self):
        # Baseline A: a1 (kitA 2) on 17, a2 (kitB 1) on 19. Candidate: a3 (kitA 1, kitB 2) on 21, plus a5 (kitB) on 16.
        r = check_product_floor(CAT, ["a1", "a2"], ["a3", "a5"], PRODUCTS)
        self.assertEqual(r["product_breaches"], [
            {"customer": "A", "day": "2026-12-17", "product": "kitA", "units_short": 2},
            {"customer": "A", "day": "2026-12-19", "product": "kitA", "units_short": 2}])
        self.assertEqual(r["breaches"], [{"customer": "A", "day": "2026-12-17", "orders_short": 0, "units_short": 1},
                                         {"customer": "A", "day": "2026-12-19", "orders_short": 1, "units_short": 2}])
        self.assertFalse(r["ok"])

    def test_deterministic_and_pure(self):
        args = (CAT, ["c1", "b1", "a1"], ["b2"], PRODUCTS)
        before = copy.deepcopy(args)
        r = check_product_floor(*args)
        self.assertEqual(r, check_product_floor(list(reversed(CAT)), ["a1", "b1", "c1"], ["b2"],
                                                dict(reversed(list(PRODUCTS.items())))))
        self.assertEqual(args, before)
        keys = [(b["customer"], b["day"], b["product"]) for b in r["product_breaches"]]
        self.assertEqual(keys, sorted(keys))
        self.assertTrue(all(b["units_short"] > 0 for b in r["product_breaches"]))

    def test_product_refusals(self):
        bad = [None, [], {k: v for k, v in PRODUCTS.items() if k != "c1"}, dict(PRODUCTS, zz={"kitA": 1}),
               dict(PRODUCTS, **{"a1": {"kitA": 1}}), dict(PRODUCTS, **{"a1": {"kitA": True, "kitB": 1}}),
               dict(PRODUCTS, **{"a1": {"kitA": 0, "kitB": 2}}), dict(PRODUCTS, **{"a1": {"kitA": 2.0}}),
               dict(PRODUCTS, **{"a1": {" kitA": 2}}), dict(PRODUCTS, **{"a1": {"": 2}}), dict(PRODUCTS, **{"a1": {}}),
               dict(PRODUCTS, **{"a1": [["kitA", 2]]}), {**PRODUCTS, 1: {"kitA": 1}}, {**PRODUCTS, " a1": {"kitA": 2}}]
        for products in bad:
            with self.subTest(products=str(products)[:60]):
                out = None
                with self.assertRaises(FloorRefused):
                    out = check_product_floor(CAT, ["a1"], ["a1"], products)
                self.assertIsNone(out)
        for args in ((CAT, ["zz"], [], PRODUCTS), (CAT, ["a1", "a1"], [], PRODUCTS), ([], [], [], PRODUCTS)):
            with self.subTest(args=str(args)[:60]), self.assertRaises(FloorRefused):
                check_product_floor(*args)

if __name__ == "__main__":
    unittest.main()
