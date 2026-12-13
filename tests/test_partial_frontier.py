"""Tests for rushproof.partial_frontier (simulation only). Stdlib unittest.

Input checks run without data. The official case runs only with IS50_DATASET (the folder with the four official
CSV files); without it those tests are skipped with that reason. Every returned plan is re-checked here with
its own call to rushproof.baseline.allocate, not with the module's helpers.
"""
from datetime import timedelta
import json
import os
from pathlib import Path
import unittest

from rushproof import lot_replay as LR
from rushproof.baseline import allocate
from rushproof.partial_frontier import plan

REPO = Path(__file__).resolve().parent.parent
SKU = "PART001"


class InputChecks(unittest.TestCase):
    def test_rejects_invalid_inputs(self):
        good = dict(units=1, policy="strict", expiry="2027-01-05")
        nowhere = Path("/nonexistent-dataset")
        cases = [("dataset", "text"), ("units", True), ("units", 8), ("units", -1), ("units", 1.0),
                 ("policy", "Strict"), ("expiry", "2027-1-5"), ("expiry", "2027-02-30"), ("available", 20261214),
                 ("allow_deferral", 1)]
        for key, value in cases:
            with self.subTest(key=key, value=value):
                kwargs = dict(good)
                dataset = nowhere
                if key == "dataset":
                    dataset = value
                else:
                    kwargs[key] = value
                with self.assertRaises(ValueError):
                    plan(dataset, **kwargs)


class OfficialCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        raw = os.environ.get("IS50_DATASET")
        if not raw:
            raise unittest.SkipTest("IS50_DATASET is not set: point it to the folder with the four official CSV files")
        cls.dataset = Path(raw)
        selection = json.loads((REPO / "rushproof" / "lot_selection.json").read_text(encoding="utf-8"))
        cls.as_of, through, warehouse = LR._selection(selection)
        cls.orders, cls.need, stock, cls.table = LR._universe(cls.dataset, cls.as_of, through, warehouse)
        cutoff = (cls.as_of + timedelta(days=21)).isoformat()
        cls.stock = {k: v for k, v in stock.items() if v["ExpirationDate"][:10] > cutoff}
        cls.base = LR._run(set(cls.orders), "now", "strict", "timestamp_first",
                           (cls.orders, cls.need, cls.stock, cls.as_of))[0]
        cls.cache = {}

    def get(self, units, policy="strict", expiry="2027-01-05", available="2026-12-14", allow_deferral=False):
        key = (units, policy, expiry, available, allow_deferral)
        if key not in self.cache:
            self.cache[key] = plan(self.dataset, units=units, policy=policy, expiry=expiry, available=available,
                                   allow_deferral=allow_deferral)
        return self.cache[key]

    def simulate(self, ids, policy, arrival):
        """Independent FEFO check: every order on max(commit, as_of), atomic by BOM, arrival as one extra lot."""
        lots = [{"id": f"{r['ExpirationDate']}|{lid}", "sku": r["ProductId"], "quantity": LR._whole(r["Quantity"], lid),
                 "expires_on": r["ExpirationDate"][:10], "available_on": self.as_of.isoformat()} for lid, r in self.stock.items()]
        if arrival:
            units, available, expiry = arrival
            lots.append({"id": f"{expiry} 00:00:00|incoming", "sku": SKU, "quantity": units, "expires_on": expiry,
                         "available_on": available})
        orders = [{"id": o, "demand": dict(self.need[o]), "ship_by": max(self.as_of.isoformat(), self.table[o][0])}
                  for o in self.orders if o in ids]
        lines = allocate({"as_of": self.as_of.isoformat(), "min_shelf_life_days": LR.SHELF[policy], "lots": lots,
                          "orders": orders}, order_priority={o: i for i, o in enumerate(self.orders)})
        return {l["order_id"] for l in lines}, lines

    def check(self, result, units, policy="strict", expiry="2027-01-05", available="2026-12-14"):
        self.assertEqual(sorted(result), sorted(["simulation", "orders", "original_kept", "added", "deferred", "baskets",
                                                 "cents", "frozen_without", "replay_without", "exposed"]))
        self.assertIs(result["simulation"], True)
        chosen = (self.base - set(result["deferred"])) | set(result["added"])
        self.assertEqual(len(chosen), result["orders"])
        self.assertEqual(result["original_kept"], len(self.base) - len(result["deferred"]))
        self.assertFalse(set(result["added"]) & self.base)
        self.assertTrue(set(result["deferred"]) <= self.base and len(result["deferred"]) <= 1)
        self.assertEqual(result["added"], sorted(result["added"]))
        arrival = (units, available, expiry) if units else None
        complete, lines = self.simulate(chosen, policy, arrival)
        self.assertEqual(complete, chosen, "every order of the proposal must be complete")
        exposed = sorted({l["order_id"] for l in lines if l["lot_id"].endswith("|incoming")})
        self.assertEqual(result["exposed"], exposed)
        self.assertEqual(result["frozen_without"], len(chosen) - len(exposed))
        self.assertEqual(result["replay_without"], len(self.simulate(chosen, policy, None)[0]))
        self.assertEqual(result["baskets"], sum(self.table[o][1] for o in chosen))
        self.assertEqual(result["cents"], sum(self.table[o][2] for o in chosen))
        return chosen

    def test_each_usable_unit_adds_one_order_without_deferral(self):
        for units in range(8):
            with self.subTest(units=units):
                result = self.get(units)
                self.check(result, units)
                self.assertEqual((result["orders"], result["original_kept"], result["deferred"]), (82 + units, 82, []))

    def test_one_explicit_deferral_reaches_82_plus_n_plus_3(self):
        for units in (4, 5, 6):
            with self.subTest(units=units):
                result = self.get(units, allow_deferral=True)
                self.check(result, units)
                self.assertEqual((result["orders"], result["original_kept"]), (82 + units + 3, 81))
                (late,) = result["deferred"]
                self.assertGreater(self.table[late][0], "2026-12-14")

    def test_unusable_arrivals_give_no_gain(self):
        for kwargs in (dict(expiry="2027-01-04"), dict(available="2026-12-16")):
            with self.subTest(**kwargs):
                result = self.get(6, **kwargs)
                self.check(result, 6, **kwargs)
                self.assertEqual((result["orders"], result["added"], result["exposed"]), (82, [], []))

    def test_inclusive_accepts_jan04_on_dec14(self):
        result = self.get(6, policy="inclusive", expiry="2027-01-04")
        self.check(result, 6, policy="inclusive", expiry="2027-01-04")
        self.assertEqual(result["orders"], 88)

    def test_running_totals_by_date(self):
        days = sorted({self.table[o][0] for o in self.orders})
        for allow in (False, True):
            result = self.get(6, allow_deferral=allow)
            chosen = (self.base - set(result["deferred"])) | set(result["added"])
            diff = [sum(self.table[o][0] <= d for o in chosen) - sum(self.table[o][0] <= d for o in self.base) for d in days]
            if allow:
                self.assertGreaterEqual(min(diff), -1)   # one deferral can cost at most one promise up to a date
            else:
                self.assertGreaterEqual(min(diff), 0)    # keeping the originals never lowers a running total
            self.assertEqual(diff[-1], result["orders"] - 82)

    def test_deterministic_and_no_deferral_unless_asked(self):
        first = plan(self.dataset, units=5, policy="strict", expiry="2027-01-05")
        self.assertEqual(first, plan(self.dataset, units=5, policy="strict", expiry="2027-01-05"))
        self.assertEqual(first["deferred"], [])


if __name__ == "__main__":
    unittest.main()
