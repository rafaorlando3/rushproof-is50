"""Monday 14/12 detail of the lot rule: physically eligible stock against what is left after reservations.

Simulation only, never a delivery. Strict rule (more than 21 days), the 96 strict reservations of
tests/test_lot_rule.reservation_queue, nothing ships before Monday 14/12 and nothing is received. Each
reserved order is picked on max(14/12, ship date) and keeps its original ship date as the promise, so an
order promised before 14/12 is late. Lines still eligible on the pick day stay as they are. Lines that lost
eligibility are picked again for the same orders, FEFO, from what the other reservations leave free.

The 22 units are the whole repick over three SKUs. The 16 units are PART004 only. The PART004 columns
follow the three lots still eligible on 14/12, by expiry. Rebuilt from the contest CSV in IS50_DATASET with
the FEFO of tests/test_lot_rule, without the project allocator. When the rebuild differs, diagnose() names
the first stage that differs: CSV scope, snapshot fingerprint, reservation lines or a Monday field.
"""
from collections import Counter, defaultdict
from datetime import date
import json
import re
import unittest

from tests.test_lot_rule import (CONTRACT, CUTOFFS, DATASET, RESERVATION_SHA256, TIES, lines_sha256, load_case,
                                 reservation_queue, run, snapshot_sha256)

MONDAY = date(2026, 12, 14)
SKUS = ("PART002", "PART004", "PART010")
SHOWN = "PART004"
PHOTO = {"original": 96, "late": 15, "late_unchanged": 3, "repick": 12, "units": 22, "by_sku": [3, 16, 3],
         "physical": [50, 60, 30], "already_reserved": [50, 60, 4], "free": [0, 0, 26], "pick": [0, 0, 16],
         "third_left": 10}
THIRD = "dc6f93ce"


def monday(case, reserved):
    """Postpone every reservation to max(14/12, ship date), keep eligible lines, repick the rest from free stock."""
    ok = CUTOFFS["strict"]
    lots = {lot["id"]: lot for lot in case["lots"]}
    ship = {oid: day for day, oid, _ in case["orders"]}
    day = {oid: max(MONDAY, ship[oid]) for oid in reserved}
    kept, lost = [], []
    for oid in sorted(reserved):
        for sku, lot_id, units in reserved[oid]:
            (kept if ok((lots[lot_id]["day"] - day[oid]).days) else lost).append((oid, sku, lot_id, units))
    held = Counter()
    for _, _, lot_id, units in kept:
        held[lot_id] += units
    free = {lot_id: lot["qty"] - held[lot_id] for lot_id, lot in lots.items()}
    if min(free.values()) < 0:
        raise AssertionError("kept lines overdraw a lot")
    need = defaultdict(Counter)
    for oid, sku, _, units in lost:
        need[oid][sku] += units
    fefo = defaultdict(list)
    for lot in sorted(case["lots"], key=TIES["day"]):
        fefo[lot["sku"]].append(lot)
    left, picked, short = dict(free), Counter(), Counter()
    for oid in sorted(need, key=lambda o: (day[o], o), reverse=True):  # latest pick day first, then FEFO
        taken, complete = [], True
        for sku, units in sorted(need[oid].items()):
            for lot in fefo[sku]:
                if units and left[lot["id"]] > 0 and ok((lot["day"] - day[oid]).days):
                    take = min(units, left[lot["id"]])
                    left[lot["id"]] -= take
                    taken.append((lot["id"], take))
                    units -= take
            if units:
                short[sku] += units
                complete = False
        if complete:
            for lot_id, take in taken:
                picked[lot_id] += take
        else:
            for lot_id, take in taken:
                left[lot_id] += take
    late = {oid for oid in reserved if ship[oid] < MONDAY}
    touched = {oid for oid, _, _, _ in lost}
    shown = [lot for lot in fefo[SHOWN] if ok((lot["day"] - MONDAY).days)]
    units_by_sku = Counter()
    for _, sku, _, units in lost:
        units_by_sku[sku] += units
    return {
        "original": len(reserved), "late": len(late), "late_unchanged": len(late - touched), "repick": len(touched),
        "units": sum(units_by_sku.values()), "by_sku": [units_by_sku[s] for s in SKUS],
        "physical": [lot["qty"] for lot in shown], "already_reserved": [held[lot["id"]] for lot in shown],
        "free": [free[lot["id"]] for lot in shown], "pick": [picked[lot["id"]] for lot in shown],
        "third_left": free[shown[2]["id"]] - picked[shown[2]["id"]] if len(shown) > 2 else None,
        "_skus": sorted(units_by_sku), "_shown_ids": [lot["id"] for lot in shown], "_short": dict(short),
        "_touched_late": touched <= late, "_free": free, "_held": held,
    }


def diagnose(case):
    """First stage where the rebuild leaves the registered photo. Empty means confirmed."""
    if (len(case["orders"]), len(case["lots"])) != (389, 119):
        return [f"CSV scope: {len(case['orders'])} orders and {len(case['lots'])} lots, expected 389 and 119"]
    if snapshot_sha256(case) != json.loads(CONTRACT.read_bytes())["snapshot_sha256"]:
        return ["CSV snapshot fingerprint differs from operator/lot-rule.json"]
    reserved, _ = run(reservation_queue(case), "strict", "day")
    if lines_sha256(reserved) != RESERVATION_SHA256["strict"]:
        return ["strict reservation lines differ from the pinned hash"]
    got = monday(case, reserved)
    return [f"Monday {key}: expected {want}, got {got[key]}" for key, want in PHOTO.items() if got[key] != want]


class PhotoShapeTests(unittest.TestCase):
    def test_localized_answer_uses_only_the_component_quantity(self):
        # Both paragraphs are separate on purpose. Do not label the entire repick as PART004.
        source = CONTRACT.with_name("lot-rule.js").read_text(encoding="utf-8")
        def copies(key):
            texts = [json.loads(line.strip().removeprefix(key + ": ").removesuffix(","))
                     for line in source.splitlines() if line.strip().startswith(key + ": ")]
            self.assertEqual(len(set(texts)), 4)
            return texts
        for text in copies("freePart004"):
            self.assertIn(THIRD, text)
            self.assertEqual(Counter(map(int, re.findall(r"[0-9]+", text.replace(THIRD, "")))),
                             Counter([*PHOTO["physical"], PHOTO["already_reserved"][2],
                                      PHOTO["free"][2], PHOTO["pick"][2], PHOTO["third_left"]]))
        for text in copies("freeDelay"):
            for k in ("original", "late", "repick", "units"):
                self.assertIn(str(PHOTO[k]), re.findall(r"[0-9]+", text))
            self.assertIn(">21", text)

    def test_photo_does_not_mix_the_two_totals(self):
        self.assertEqual(sum(PHOTO["by_sku"]), PHOTO["units"])                 # 22 over three SKUs
        self.assertEqual(PHOTO["by_sku"][SKUS.index(SHOWN)], sum(PHOTO["pick"]))  # 16 is PART004 only
        self.assertNotEqual(PHOTO["units"], sum(PHOTO["pick"]))
        self.assertEqual(PHOTO["late_unchanged"] + PHOTO["repick"], PHOTO["late"])
        for physical, reserved, free in zip(PHOTO["physical"], PHOTO["already_reserved"], PHOTO["free"]):
            self.assertEqual(physical, reserved + free)                          # physical is not free stock
        self.assertTrue(all(p <= f for p, f in zip(PHOTO["pick"], PHOTO["free"])))
        self.assertEqual(PHOTO["third_left"], PHOTO["free"][2] - PHOTO["pick"][2])


@unittest.skipUnless(DATASET, "Needs the pinned contest CSVs in IS50_DATASET")
class MondayFreeLotTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.case = load_case(DATASET)
        cls.reserved, _ = run(reservation_queue(cls.case), "strict", "day")
        cls.got = monday(cls.case, cls.reserved)

    def test_rebuild_matches_the_photo_at_every_stage(self):
        self.assertEqual(diagnose(self.case), [])

    def test_photo_fields(self):
        for key, want in PHOTO.items():
            with self.subTest(key):
                self.assertEqual(self.got[key], want)
        self.assertEqual(self.got["_skus"], list(SKUS))
        self.assertEqual(self.got["_short"], {})
        self.assertTrue(self.got["_touched_late"])                # only already late orders change lots
        self.assertTrue(self.got["_shown_ids"][2].startswith(THIRD))

    def test_first_two_lots_are_physical_but_not_free(self):
        for lot_id in self.got["_shown_ids"][:2]:
            lot = next(l for l in self.case["lots"] if l["id"] == lot_id)
            self.assertGreater((lot["day"] - MONDAY).days, 21)     # eligible on Monday
            self.assertEqual(self.got["_free"][lot_id], 0)         # yet fully reserved

    def test_substitution_by_physical_stock_alone_is_refused(self):
        """Counterproof: putting the 16 PART004 units on lot 1 or lot 2 overdraws it."""
        needed = PHOTO["pick"][2]
        for lot_id in self.got["_shown_ids"][:2]:
            physical = next(l["qty"] for l in self.case["lots"] if l["id"] == lot_id)
            self.assertGreater(self.got["_held"][lot_id] + needed, physical, lot_id[:8])

    def test_third_lot_one_unit_short_breaks_the_repick(self):
        """Counterproof: with 15 free on dc6f93ce the same 12 orders no longer fit, and the source is the CSV."""
        case = {**self.case, "lots": [dict(l, qty=l["qty"] - 11) if l["id"].startswith(THIRD) else l
                                      for l in self.case["lots"]]}
        self.assertEqual(diagnose(case), ["CSV snapshot fingerprint differs from operator/lot-rule.json"])
        got = monday(case, self.reserved)
        self.assertEqual(got["free"][2], 15)
        self.assertEqual(got["_short"].get(SHOWN), 1)
        self.assertLess(sum(got["pick"]), PHOTO["pick"][2])

    def test_divergence_is_named_by_stage(self):
        other = {**self.case, "orders": self.case["orders"][1:]}
        self.assertTrue(diagnose(other)[0].startswith("CSV scope"))
        wrong = dict(PHOTO, units=16)
        self.assertEqual([k for k, v in wrong.items() if self.got[k] != v], ["units"])


if __name__ == "__main__":
    unittest.main()
