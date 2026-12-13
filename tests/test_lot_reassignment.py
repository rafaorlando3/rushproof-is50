"""Lot reassignment receipt. Synthetic sources always run (their digest is pinned only inside each test).
The audited sources run when IS50_RECEIPT_DIR points to the folder with <policy>_<tie>.json."""
import copy
import json
import os
import unittest
from pathlib import Path
from unittest import mock

from rushproof import lot_reassignment as L


def synthetic(policy="strict", tie="day_first"):
    exp = lambda day: day + " 10:00:00"
    return {
        "as_of": "2026-12-11", "warehouse": "WH", "policy": policy, "tie": tie,
        "orders": {"A": ["2026-12-09", 2, 1000], "B": ["2026-12-16", 1, 500], "C": ["2026-12-20", 3, 900],
                   "D": ["2026-12-22", 1, 300], "E": ["2026-12-23", 2, 700]},
        # by date: A, B, C
        "baseline": [["A", "P1", "L1", 1, exp("2027-01-20")], ["B", "P4", "L7", 1, exp("2027-01-04")],
                     ["C", "P1", "L1", 2, exp("2027-01-20")]],
        # comparator: A, C, D, E (drops B)
        "reference": [["A", "P1", "L1", 1, exp("2027-01-20")], ["C", "P1", "L1", 2, exp("2027-01-20")],
                      ["D", "P1", "L2", 1, exp("2027-02-01")], ["E", "P1", "L2", 1, exp("2027-02-01")]],
        # alternative reserved on 11/12: A, B, C, D (keeps B, drops E). B's P4 lot has 19 days on 16/12.
        "before": [["A", "P1", "L1", 1, exp("2027-01-20")], ["B", "P4", "L7", 1, exp("2027-01-04")],
                   ["C", "P1", "L1", 2, exp("2027-01-20")], ["D", "P1", "L3", 1, exp("2027-01-12")]],
        # same orders on their ship day: B swaps to a lot with 29 days, D to one with 41
        "after": [["A", "P1", "L1", 1, exp("2027-01-20")], ["B", "P4", "L8", 1, exp("2027-01-14")],
                  ["C", "P1", "L1", 2, exp("2027-01-20")], ["D", "P1", "L2", 1, exp("2027-02-01")]],
    }


def pinned(source):
    return mock.patch.dict(L.PINS, {(source["policy"], source["tie"]): L.canonical_sha256(source)})


class TestSynthetic(unittest.TestCase):
    def test_refresh_during_hash_does_not_change_receipt(self):
        source = synthetic()
        with pinned(source):
            expected = L.build_receipt(source, "strict", "day_first")
            original = L.canonical_sha256

            def refresh(value):
                result = original(value)
                source["orders"]["B"][2] += 100
                return result

            with mock.patch.object(L, "canonical_sha256", refresh):
                self.assertEqual(L.build_receipt(source, "strict", "day_first"), expected)
            with self.assertRaises(ValueError):
                L.build_receipt(source, "strict", "day_first")

    def test_receipt_contract(self):
        src = synthetic()
        frozen = copy.deepcopy(src)
        with pinned(src):
            r = L.build_receipt(src, "strict", "day_first")
            self.assertIs(L.verify_receipt(copy.deepcopy(r), src, "strict", "day_first"), True)
        self.assertEqual(src, frozen)   # inputs preserved
        self.assertEqual(list(r), ["mode", "policy", "tie", "source_sha256", "as_of", "warehouse", "baseline_count",
                                   "reference", "alternative", "extra_retained", "not_added", "changes"])
        self.assertEqual(r["mode"], "simulation")
        self.assertEqual(r["baseline_count"], 3)
        self.assertEqual(r["reference"], {"count": 4, "retained": 2, "baskets": 8, "cents": 2900, "overdue": 1})
        # A (09/12) ships 11/12: 40 days; B: 19 < 22; C: 31; D ships 22/12 with lot of 12/01: 21 days, not > 21
        self.assertEqual(r["alternative"], {"count": 4, "retained": 3, "baskets": 7, "cents": 2700, "overdue": 1, "affected": 2})
        self.assertEqual(r["extra_retained"], ["B"])
        self.assertEqual(r["not_added"], ["E"])
        self.assertEqual(r["changes"], [{"order_id": "B", "sku": "P4", "ship_on": "2026-12-16",
                                         "old": [["L7", 1, "2027-01-04", 19]], "new": [["L8", 1, "2027-01-14", 29]]}])

    def test_inclusive_boundary(self):
        src = synthetic("inclusive")
        with pinned(src):
            r = L.build_receipt(src, "inclusive", "day_first")
        self.assertEqual(r["alternative"]["affected"], 1)   # D with exactly 21 days is valid when inclusive

    def test_tampered_receipts_are_rejected(self):
        src = synthetic()
        with pinned(src):
            good = L.build_receipt(src, "strict", "day_first")
            mutations = {
                "bool for int": lambda r: r["reference"].__setitem__("overdue", True),
                "float for int": lambda r: r["alternative"].__setitem__("count", 4.0),
                "mixed keys": lambda r: r.update({1: 0, "stale": 1}),
                "extra key": lambda r: r.__setitem__("note", "x"),
                "missing key": lambda r: r["alternative"].pop("affected"),
                "affected in reference": lambda r: r["reference"].__setitem__("affected", 0),
                "changed value": lambda r: r["changes"][0]["new"][0].__setitem__(3, 30),
                "tuple for list": lambda r: r.__setitem__("extra_retained", tuple(r["extra_retained"])),
                "order swapped": lambda r: r["changes"][0].__setitem__("old", list(reversed(r["changes"][0]["old"] + [["X", 1, "2027-01-01", 1]]))),
                "other policy": lambda r: r.__setitem__("policy", "inclusive"),
                "mode": lambda r: r.__setitem__("mode", "real"),
            }
            for name, mutate in mutations.items():
                with self.subTest(name):
                    bad = copy.deepcopy(good)
                    mutate(bad)
                    with self.assertRaises(ValueError):
                        L.verify_receipt(bad, src, "strict", "day_first")

    def test_wrong_context_or_source_is_rejected(self):
        src = synthetic()
        with pinned(src):
            for policy, tie in (("inclusive", "day_first"), ("strict", "timestamp_first"), ("lenient", "day_first")):
                with self.subTest(policy=policy, tie=tie), self.assertRaises(ValueError):
                    L.build_receipt(src, policy, tie)
            altered = copy.deepcopy(src)
            altered["orders"]["A"][1] = 3
            with self.assertRaisesRegex(ValueError, "audited version"):
                L.build_receipt(altered, "strict", "day_first")
        # a source whose own fields claim another context is rejected even if its digest were pinned there
        other = synthetic("strict", "timestamp_first")
        with mock.patch.dict(L.PINS, {("strict", "day_first"): L.canonical_sha256(other)}):
            with self.assertRaisesRegex(ValueError, "context"):
                L.build_receipt(other, "strict", "day_first")

    def test_ambiguous_or_incoherent_sources_are_rejected(self):
        cases = {
            "bool quantity": lambda s: s["before"][0].__setitem__(3, True),
            "date with T": lambda s: s["before"][0].__setitem__(4, "2027-01-20T10:00:00"),
            "impossible date": lambda s: s["orders"]["A"].__setitem__(0, "2026-02-30"),
            "duplicate row": lambda s: s["before"].append(list(s["before"][0])),
            "unknown order": lambda s: s["reference"].append(["Z", "P1", "L1", 1, "2027-01-20 10:00:00"]),
            "after changes quantity": lambda s: s["after"][1].__setitem__(3, 2),
            "after other orders": lambda s: s["after"].pop(),
            "after still short": lambda s: s["after"][1].__setitem__(4, "2027-01-05 10:00:00"),
            "extra source key": lambda s: s.__setitem__("note", 1),
            "nan": lambda s: s["orders"]["A"].__setitem__(2, float("nan")),
        }
        for name, mutate in cases.items():
            with self.subTest(name):
                src = synthetic()
                mutate(src)
                try:
                    pin = L.canonical_sha256(src)
                except ValueError:
                    pin = "0" * 64
                with mock.patch.dict(L.PINS, {("strict", "day_first"): pin}), self.assertRaises(ValueError):
                    L.build_receipt(src, "strict", "day_first")


@unittest.skipUnless(os.environ.get("IS50_RECEIPT_DIR"), "set IS50_RECEIPT_DIR")
class TestAuditedSources(unittest.TestCase):
    def load(self, policy, tie):
        return json.loads((Path(os.environ["IS50_RECEIPT_DIR"]) / f"{policy}_{tie}.json").read_text(encoding="utf-8"))

    def test_four_audited_sources(self):
        for policy in L.POLICIES:
            for tie in L.TIES:
                with self.subTest(policy=policy, tie=tie):
                    src = self.load(policy, tie)
                    r = L.build_receipt(src, policy, tie)
                    self.assertTrue(L.verify_receipt(json.loads(json.dumps(r)), src, policy, tie))
                    ref, alt = r["reference"], r["alternative"]
                    # facts stated in the round, checked here and never fixed in the product
                    self.assertEqual((ref["count"], ref["retained"], alt["count"], alt["retained"]), (89, 75, 89, 77))
                    self.assertEqual((ref["baskets"] - alt["baskets"], ref["cents"] - alt["cents"]), (2, 7998))
                    self.assertEqual((ref["overdue"], alt["overdue"], r["baseline_count"]), (11, 11, 82))
                    self.assertEqual(len(r["extra_retained"]), 2)
                    self.assertTrue(all(c["sku"] == "PART004" and c["ship_on"] == "2026-12-16" and c["new"][0][3] == 29
                                        for c in r["changes"]))
                    if policy == "strict":
                        self.assertTrue(all(c["old"][0][3] == 19 for c in r["changes"]))
                    with self.assertRaises(ValueError):   # the same source under another context
                        L.build_receipt(src, "inclusive" if policy == "strict" else "strict", tie)


if __name__ == "__main__":
    unittest.main()
