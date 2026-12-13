"""PART001 integration check of rushproof.daily_fefo on the official snapshot (simulation, not live SCO).

Scope, stated plainly: only the PART001 lot bindings of one hypothetical case. The other 15 SKUs, BOM
coverage and any global optimum are outside this test.

Case. The official CSV files (four files, pinned by SHA-256 in rushproof.lot_replay) and the selection
pinned in rushproof/lot_selection.json give 146 open orders due by 2026-12-24 at the 2026-12-11 stock.
Lots that expire on or before 2027-01-01 are left out (57 lots remain). The chronological FEFO plan keeps
82 orders, with ties broken by expiry timestamp then lot id. Seven hypothetical PART001 packs then arrive
before picking on 2026-12-14. They cover the first seven orders of reference.add, which need one pack each.
Of the 89 orders, 38 use PART001, 31 of them original.

Expected:
* Strict, arrival expiring 2027-01-05: 11 original orders change PART001 lots in input order and 6 with the
  best order inside each day (Dec 14: 6 to 2, Dec 15: 5 to 4).
* Strict, 2027-01-04: refused for insufficient stock, because the arrival is too short-dated.
* Inclusive, 2027-01-04: accepted.

Run from the repository root:  IS50_DATASET=/path/to/dataset python3 -B -m unittest tests.test_daily_fefo_snapshot
Without IS50_DATASET the tests are skipped with that reason. Stdlib only.
"""
from collections import Counter
from copy import deepcopy
import json
import os
from pathlib import Path
import unittest

from rushproof import lot_replay as LR
from rushproof.daily_fefo import optimize

REPO_ROOT = Path(__file__).resolve().parent.parent
SELECTION_PATH = REPO_ROOT / "rushproof" / "lot_selection.json"
SKU = "PART001"
ARRIVAL_ID = "hypothetical-arrival"
SCREEN_THROUGH = "2027-01-01"           # lots expiring on or before this day are left out
TIE = "timestamp_first"


def build_case(dataset, policy, expiry):
    selection = json.loads(SELECTION_PATH.read_text(encoding="utf-8"))
    as_of, through, warehouse = LR._selection(selection)                      # selection hash is pinned
    orders, need, stock, table = LR._universe(dataset, as_of, through, warehouse)  # CSV hashes are pinned
    stock = {lid: row for lid, row in stock.items() if row["ExpirationDate"][:10] > SCREEN_THROUGH}
    ctx = (orders, need, stock, as_of)
    base, _ = LR._run(set(orders), "now", policy, TIE, ctx)
    served, moves = LR._run(base, "schedule", policy, TIE, ctx)
    added = selection["reference"]["add"][:7]
    previous = {oid: {} for oid in base}
    for oid, sku, lot, qty, _ in moves:
        if sku == SKU:
            previous[oid][lot] = previous[oid].get(lot, 0) + qty
    chosen = base | set(added)
    rows = [{"id": oid, "ship": max(as_of.isoformat(), table[oid][0]), "qty": need[oid][SKU],
             "previous": previous.get(oid, {}), "locked": False}
            for oid in orders if oid in chosen and need[oid][SKU]]
    lots = [{"id": lid, "available": as_of.isoformat(), "expiry": row["ExpirationDate"][:10],
             "qty": LR._whole(row["Quantity"], lid)} for lid, row in stock.items() if row["ProductId"] == SKU]
    lots.append({"id": ARRIVAL_ID, "available": "2026-12-14", "expiry": expiry, "qty": 7})
    return {"orders": orders, "stock": stock, "base": base, "served": served, "added": added, "need": need,
            "rows": rows, "lots": lots}


class Part001DailyFefoOnOfficialSnapshot(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        raw = os.environ.get("IS50_DATASET")
        if not raw:
            raise unittest.SkipTest("IS50_DATASET is not set: point it to the folder with the four official CSV files")
        cls.dataset = Path(raw)

    def run_case(self, policy, expiry):
        case = build_case(self.dataset, policy, expiry)
        frozen = deepcopy((case["rows"], case["lots"]))
        try:
            return case, optimize(case["rows"], case["lots"], policy)
        finally:
            self.assertEqual((case["rows"], case["lots"]), frozen, "optimize must not mutate its arguments")

    def test_snapshot_scope(self):
        case = build_case(self.dataset, "strict", "2027-01-05")
        self.assertEqual((len(case["orders"]), len(case["stock"]), len(case["base"])), (146, 57, 82))
        self.assertEqual(case["served"], case["base"])
        self.assertFalse(case["base"] & set(case["added"]))
        self.assertTrue(all(case["need"][oid][SKU] == 1 for oid in case["added"]))
        self.assertEqual(len(case["rows"]), 38)
        self.assertEqual(sum(1 for row in case["rows"] if row["previous"]), 31)
        on_hand = sum(lot["qty"] for lot in case["lots"] if lot["id"] != ARRIVAL_ID)
        self.assertEqual((on_hand, sum(row["qty"] for row in case["rows"])), (70, 77))

    def test_strict_arrival_jan05_changes_drop_from_11_to_6(self):
        case, result = self.run_case("strict", "2027-01-05")
        self.assertEqual((len(result["changed_before"]), len(result["changed_after"])), (11, 6))
        rows = {row["id"]: row for row in case["rows"]}
        for plan in ("chronological", "optimized"):
            self.assertEqual(Counter(r["id"] for r in result[plan]), Counter(list(rows)))
            self.assertEqual([rows[r["id"]]["ship"] for r in result[plan]], [row["ship"] for row in case["rows"]])
            self.assertTrue(all(sum(r["picks"].values()) == rows[r["id"]]["qty"] for r in result[plan]))
            self.assertEqual(sum(r["picks"].get(ARRIVAL_ID, 0) for r in result[plan]), 7)

        def per_day(plan):
            out = {}
            for r in result[plan]:
                out.setdefault(rows[r["id"]]["ship"], Counter()).update(r["picks"])
            return out
        self.assertEqual(per_day("chronological"), per_day("optimized"))   # same FEFO stream each day
        by_day = lambda ids: Counter(rows[oid]["ship"] for oid in ids)
        self.assertEqual(by_day(result["changed_before"]), Counter({"2026-12-14": 6, "2026-12-15": 5}))
        self.assertEqual(by_day(result["changed_after"]), Counter({"2026-12-14": 2, "2026-12-15": 4}))

    def test_strict_arrival_jan04_is_refused_as_insufficient(self):
        with self.assertRaisesRegex(ValueError, "insufficient"):
            self.run_case("strict", "2027-01-04")

    def test_inclusive_arrival_jan04_is_accepted(self):
        case, result = self.run_case("inclusive", "2027-01-04")
        self.assertLessEqual(len(result["changed_after"]), len(result["changed_before"]))
        self.assertEqual(sum(r["picks"].get(ARRIVAL_ID, 0) for r in result["optimized"]), 7)

    def test_protected_compare_jan05_7_changed_15_units_1_split_no_extra_rebound_units_per_order(self):
        from rushproof.daily_fefo import compare
        case = build_case(self.dataset, "strict", "2027-01-05")
        frozen = deepcopy((case["rows"], case["lots"]))
        result = compare(case["rows"], case["lots"], "strict", protect=True)
        self.assertEqual((case["rows"], case["lots"]), frozen)

        def lost(plan):
            picks = {r["id"]: r["picks"] for r in plan}
            return {row["id"]: sum(max(0, units - picks[row["id"]].get(lot, 0)) for lot, units in row["previous"].items())
                    for row in case["rows"]}
        before, after = lost(result["chronological"]), lost(result["optimized"])
        self.assertEqual(len(result["changed_after"]), 7)
        self.assertEqual(sum(after.values()), 15)
        self.assertEqual(sum(1 for r in result["optimized"] if len(r["picks"]) > 1), 1)
        self.assertEqual([oid for oid in after if after[oid] > before[oid]], [])
        strict = build_case(self.dataset, "strict", "2027-01-04")
        with self.assertRaisesRegex(ValueError, "insufficient"):
            compare(strict["rows"], strict["lots"], "strict", protect=True)
        inclusive = build_case(self.dataset, "inclusive", "2027-01-04")
        accepted = compare(inclusive["rows"], inclusive["lots"], "inclusive", protect=True)
        self.assertEqual(sum(r["picks"].get(ARRIVAL_ID, 0) for r in accepted["optimized"]), 7)


if __name__ == "__main__":
    unittest.main()
