"""customer_impact.compare: portable fixtures only, no files, no network."""
import copy
import unittest

from rushproof.customer_impact import CLASSES, ImpactRefused, assess_target, compare

CATALOG = [
    {"id": "o1", "day": "2026-12-17", "customer": "A", "units": 3},
    {"id": "o2", "day": "2026-12-18", "customer": "A", "units": 1},
    {"id": "o3", "day": "2026-12-19", "customer": "B", "units": 2},
    {"id": "o4", "day": "2026-12-20", "customer": "B", "units": 2},
    {"id": "o5", "day": "2026-12-21", "customer": "C", "units": 1},
    {"id": "o6", "day": "2026-12-22", "customer": "C", "units": 4},
    {"id": "p1", "day": "2026-12-16", "customer": "C", "units": 2},
]


def L(order, lot, q=1):
    return {"order_id": order, "lot_id": lot, "quantity": q}


REF = [L("p1", "x"), L("o1", "a"), L("o1", "b", 2), L("o3", "a"), L("o5", "c")]
CAND = [L("p1", "x"), L("o1", "a"), L("o1", "b", 2), L("o2", "a"), L("o4", "b"), L("o5", "d")]


class CompareTests(unittest.TestCase):
    def test_classes_per_customer_without_net_balance(self):
        r = compare(CATALOG, REF, CAND, ["p1"])
        ids = {c: {k: [x["id"] for x in b[k]] for k in CLASSES} for c, b in r["customers"].items()}
        self.assertEqual(ids["A"], {"lost": [], "gained": ["o2"], "lot_only": [], "unchanged": ["o1"], "waiting": []})
        self.assertEqual(ids["B"], {"lost": ["o3"], "gained": ["o4"], "lot_only": [], "unchanged": [], "waiting": []})
        self.assertEqual(ids["C"], {"lost": [], "gained": [], "lot_only": ["o5"], "unchanged": ["p1"],
                                    "waiting": ["o6"]})
        self.assertEqual(r["customers"]["B"]["lost"], [{"id": "o3", "day": "2026-12-19", "units": 2}])
        self.assertEqual((r["customers_with_loss"], r["customers_with_gain"], r["customers_with_both"]),
                         (["B"], ["A", "B"], ["B"]))
        self.assertEqual(r["customers_with_lot_only"], ["C"])
        # B loses 2 baskets and gains 2: equal units, still reported as one loss and one gain.
        self.assertEqual(r["customers"]["B"]["counts"]["lost"], {"orders": 1, "units": 2})
        self.assertEqual(r["customers"]["B"]["counts"]["gained"], {"orders": 1, "units": 2})
        self.assertNotIn("net", str(r).lower())
        self.assertEqual(r["summary"]["waiting"], {"orders": 1, "units": 4, "customers": 1})
        self.assertEqual(r["protected_unchanged"], 1)
        self.assertEqual(r["totals"]["reference"], {"orders": 4, "units": 8, "customers": 3, "lines": 5, "quantity": 6})
        self.assertEqual(r["totals"]["candidate"], {"orders": 5, "units": 9, "customers": 3, "lines": 6, "quantity": 7})
        self.assertEqual(r["totals"]["catalog"], {"orders": 7, "units": 15, "customers": 3})
        total = sum(v["orders"] for v in r["summary"].values())
        self.assertEqual(total, len(CATALOG))

    def test_lot_quantity_change_is_lot_only_and_line_order_is_irrelevant(self):
        cand = [L("p1", "x"), L("o1", "b", 1), L("o1", "a", 2)]
        r = compare(CATALOG, [L("p1", "x"), L("o1", "a"), L("o1", "b", 2)], cand, [])
        self.assertEqual([x["id"] for x in r["customers"]["A"]["lot_only"]], ["o1"])
        same = compare(CATALOG, REF, list(reversed(REF)), ["p1"])
        self.assertEqual(same["summary"]["unchanged"]["orders"], 4)
        self.assertEqual(same["customers_with_lot_only"], [])

    def test_pure_and_deterministic(self):
        args = (CATALOG, REF, CAND, ["p1"])
        before = copy.deepcopy(args)
        self.assertEqual(compare(*args), compare(*copy.deepcopy(args)))
        self.assertEqual(args, before)
        shuffled = compare(list(reversed(CATALOG)), REF, CAND, ["p1"])
        self.assertEqual(shuffled, compare(*args))

    def test_refusals(self):
        bad_rows = [
            dict(CATALOG[0], units=True), dict(CATALOG[0], units=0), dict(CATALOG[0], units=1.0),
            dict(CATALOG[0], day="2026-02-30"), dict(CATALOG[0], day="2026-1-07"), dict(CATALOG[0], day=20261217),
            dict(CATALOG[0], customer=" "), dict(CATALOG[0], id=""), dict(CATALOG[0], id=" o1"),
            {"id": "o1", "day": "2026-12-17", "customer": "A"}, dict(CATALOG[0], extra=1),
        ]
        cases = [(([], REF, CAND, ["p1"]), "catalog"), ((CATALOG + [CATALOG[0]], REF, CAND, ["p1"]), "duplicate")]
        cases += [(([row] + CATALOG[1:], REF, CAND, ["p1"]), "row") for row in bad_rows]
        cases += [
            ((CATALOG, REF + [L("o3", "a")], CAND, ["p1"]), "repeats"),
            ((CATALOG, REF, CAND + [L("zz", "a")], ["p1"]), "absent"),
            ((CATALOG, REF, CAND + [L("o6", "a", 0)], ["p1"]), "quantity"),
            ((CATALOG, REF, CAND + [L("o6", "a", True)], ["p1"]), "quantity"),
            ((CATALOG, REF, CAND + [L("o6", "", 1)], ["p1"]), "lot"),
            ((CATALOG, REF, CAND + [{"order_id": "o6", "lot_id": "a"}], ["p1"]), "line"),
            ((CATALOG, REF, {"o1": []}, ["p1"]), "list"),
            ((CATALOG, REF, CAND, "p1"), "protected"),
            ((CATALOG, REF, CAND, ["p1", "p1"]), "twice"),
            ((CATALOG, REF, CAND, ["zz"]), "absent"),
            ((CATALOG, REF, CAND, ["o3"]), "not served"),
            ((CATALOG, REF, CAND, ["o2"]), "not served"),
            ((CATALOG, REF, CAND, ["o6"]), "not served"),
            ((CATALOG, REF, CAND, ["o5"]), "changes lots"),
        ]
        for args, word in cases:
            with self.subTest(word=word, args=str(args)[:80]):
                out = None
                with self.assertRaises(ImpactRefused) as ctx:
                    out = compare(*args)
                self.assertIsNone(out)
                if word in ("repeats", "absent", "twice", "not served", "changes lots", "duplicate"):
                    self.assertIn(word, str(ctx.exception))


# Review fixture: K loses an order and gains one on the same count with fewer units, M loses and gains more,
# N only loses, all with a tie on the first lost day between K and N.
REVIEW_CAT = [
    {"id": "k-early-0001", "day": "2026-12-17", "customer": "K", "units": 3},
    {"id": "k-late-00002", "day": "2026-12-22", "customer": "K", "units": 1},
    {"id": "n-early-0001", "day": "2026-12-17", "customer": "N", "units": 2},
    {"id": "m-early-0001", "day": "2026-12-19", "customer": "M", "units": 2},
    {"id": "m-same-00002", "day": "2026-12-22", "customer": "M", "units": 1},
    {"id": "m-tgt-000003", "day": "2026-12-22", "customer": "M", "units": 3},
    {"id": "m-later-0004", "day": "2026-12-28", "customer": "M", "units": 1},
    {"id": "m-gain-00005", "day": "2026-12-20", "customer": "M", "units": 2},
    {"id": "z-keep-00001", "day": "2026-12-16", "customer": "Z", "units": 1},
]
REVIEW_REF = [L("k-early-0001", "a"), L("n-early-0001", "a"), L("m-early-0001", "a"), L("m-same-00002", "a"),
              L("m-later-0004", "a"), L("z-keep-00001", "z")]
REVIEW_CAND = [L("k-late-00002", "a"), L("m-tgt-000003", "a"), L("m-gain-00005", "a"), L("z-keep-00001", "z")]


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.r = compare(REVIEW_CAT, REVIEW_REF, REVIEW_CAND, ["z-keep-00001"])

    def test_queue_only_losses_by_first_lost_day_then_customer(self):
        q = self.r["review_queue"]
        self.assertEqual([(x["customer"], x["first_lost_day"]) for x in q],
                         [("K", "2026-12-17"), ("N", "2026-12-17"), ("M", "2026-12-19")])
        self.assertNotIn("Z", [x["customer"] for x in q])
        self.assertEqual(q[2]["lost"], {"orders": 3, "units": 4})
        self.assertEqual(q[2]["gained"], {"orders": 2, "units": 5})

    def test_balances_that_would_hide_losses(self):
        # K: one order lost (3 units) and one gained (1 unit). Neutral in orders, short in units.
        self.assertEqual(self.r["hidden_by_order_balance"], ["K"])
        # M: 3 orders and 4 units lost, 2 orders and 5 units gained. Hidden only by the unit balance.
        self.assertEqual(self.r["hidden_by_unit_balance"], ["M"])
        self.assertNotIn("N", self.r["hidden_by_order_balance"] + self.r["hidden_by_unit_balance"])
        self.assertEqual(self.r["customers_with_both"], ["K", "M"])

    def test_target_prior_losses_strict_with_date_tie(self):
        a = assess_target(self.r, "m-tgt-000003")
        self.assertEqual((a["customer"], a["class"], a["covered_by_candidate"], a["covered_by_reference"]),
                         ("M", "gained", True, False))
        self.assertEqual(a["prior_losses"], [{"id": "m-early-0001", "day": "2026-12-19", "units": 2}])
        self.assertEqual([x["id"] for x in a["same_day_losses"]], ["m-same-00002"])
        self.assertEqual([x["id"] for x in a["later_losses"]], ["m-later-0004"])
        self.assertEqual((a["prior_lost_units"], a["internal_review"], a["contact_decided"]), (2, True, False))
        self.assertEqual(assess_target(self.r, "m-tgt-00"), a)          # unique prefix of 8 or more characters

    def test_target_lost_or_without_prior_loss(self):
        a = assess_target(self.r, "k-early-0001")
        self.assertEqual((a["class"], a["covered_by_candidate"], a["prior_losses"]), ("lost", False, []))
        self.assertFalse(a["internal_review"])
        z = assess_target(self.r, "z-keep-00001")
        self.assertEqual((z["class"], z["covered_by_candidate"], z["covered_by_reference"]), ("unchanged", True, True))

    def test_reject_corrupt_non_target_or_missing_target_units(self):
        broken = copy.deepcopy(self.r)
        original = next(r for r in broken["customers"]["M"]["gained"] if r["id"] == "m-tgt-000003")
        original.pop("units")
        with self.assertRaises(ImpactRefused):
            assess_target(broken, "m-tgt-000003")
        broken = copy.deepcopy(self.r)
        other = broken["customers"]["M"]["lost"][0]
        broken["customers"]["N"]["waiting"].append(dict(other))
        with self.assertRaises(ImpactRefused):
            assess_target(broken, "m-tgt-000003")

    def test_target_refusals(self):
        broken = {"customers": {"M": {c: [] for c in CLASSES[:-1]}}}
        dup = copy.deepcopy(self.r)
        target = next(x for x in self.r["customers"]["M"]["gained"] if x["id"] == "m-tgt-000003")
        dup["customers"]["N"]["waiting"].append(dict(target))
        twin = copy.deepcopy(self.r)
        twin["customers"]["N"]["waiting"].append(dict(target, id="m-tgt-000009"))
        cases = [(self.r, "missing-0001", "not in the report"), (self.r, "m-early", "not in the report"),
                 (self.r, "m-tgt-0", "not in the report"), (twin, "m-tgt-00", "ambiguous"),
                 (self.r, "", "order_id"), (self.r, None, "order_id"), ({}, "m-tgt-000003", "report"),
                 (broken, "m-tgt-000003", "five classes"), (dup, "m-tgt-000003", "ambiguous")]
        for report, oid, word in cases:
            with self.subTest(oid=oid, word=word):
                out = None
                with self.assertRaises(ImpactRefused) as ctx:
                    out = assess_target(report, oid)
                self.assertIsNone(out)
                self.assertIn(word, str(ctx.exception))

if __name__ == "__main__":
    unittest.main()
