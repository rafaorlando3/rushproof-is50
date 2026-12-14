"""Check the post-booking bound, complete bills and expiry at dispatch."""
import copy
from datetime import date
import os
from pathlib import Path
import unittest

from rushproof import lot_replay
from rushproof.booking_rescue import assess


def lot(key, sku, qty):
    return dict(id=key, sku=sku, quantity=qty, available_on="2026-12-11", expires_on="2027-02-01")


class BookingRescue(unittest.TestCase):
    def setUp(self):
        self.case = dict(
            orders=[
                dict(id="booked", ship_by="2026-12-15", demand={"PART001": 2, "other": 1}, booked=True),
                dict(id="larger", ship_by="2026-12-16", demand={"PART001": 2}, booked=False),
                dict(id="first", ship_by="2026-12-17", demand={"PART001": 1}, booked=False),
                dict(id="other", ship_by="2026-12-17", demand={"PART001": 1}, booked=False),
            ],
            lots=[lot("hold", "PART001", 1), lot("stock", "PART001", 1), lot("kit", "other", 1)],
            held_id="hold", target=2, eta="2026-12-15", expiry="2027-01-06", policy="strict",
        )

    def test_preserve_then_add_and_rotate_existing_stock(self):
        before = copy.deepcopy(self.case)
        result = assess(**self.case)
        self.assertEqual(self.case, before)
        self.assertEqual(result["minimum_units"], 2)
        self.assertEqual(result["added_ids"], ["first"])
        self.assertTrue(result["feasible"])
        self.assertEqual({r["order_id"] for r in result["plan"]}, {"booked", "first"})
        self.assertEqual({r["lot_id"] for r in result["plan"] if r["order_id"] == "first"}, {"stock"})
        self.assertNotIn("hold", {r["lot_id"] for r in result["plan"]})

    def test_lower_bound_alone_does_not_prove_coverage(self):
        for change in (dict(eta="2026-12-16"), dict(expiry="2027-01-05"), dict(lots=self.case["lots"][:2])):
            with self.subTest(change=change):
                result = assess(**{**self.case, **change})
                self.assertEqual(result["minimum_units"], 2)
                self.assertFalse(result["feasible"])
                self.assertEqual(result["plan"], [])
        self.assertTrue(assess(**{**self.case, "policy": "inclusive", "expiry": "2027-01-05"})["feasible"])

    def test_invalid_or_ambiguous_facts(self):
        for change in (dict(eta="2026-W51-2"), dict(expiry="2026-12-14"), dict(target=True),
                       dict(lots=self.case["lots"] * 2), dict(held_id="unknown"),
                       dict(orders=[dict(self.case["orders"][0], id=" "), *self.case["orders"][1:]])):
            with self.subTest(change=change), self.assertRaises(ValueError):
                assess(**{**self.case, **change})

    @unittest.skipUnless(os.environ.get("IS50_DATASET"), "Set IS50_DATASET to the official CSV folder")
    def test_booking_before_and_after_a_hold(self):
        start = date(2026, 12, 11)
        by_id, demand, raw, _ = lot_replay._universe(
            Path(os.environ["IS50_DATASET"]), start, date(2026, 12, 24), "LOC-WARE-001"
        )
        lots = [dict(id=k, sku=v["ProductId"], quantity=lot_replay._whole(v["Quantity"], k),
                     available_on=start.isoformat(), expires_on=v["ExpirationDate"][:10])
                for k, v in raw.items() if v["ExpirationDate"][:10] >= "2027-01-02"]
        holds = [r["id"] for r in lots if r["sku"] == "PART001"]
        self.assertEqual(len(holds), 7)
        for held in holds:
            for hold_first in (True, False):
                balances = {}
                for r in lots:
                    if not hold_first or r["id"] != held:
                        sku = r["sku"]
                        balances[sku] = balances.get(sku, 0) + r["quantity"]
                orders = []
                for oid, row in by_id.items():
                    need = demand[oid]
                    booked = all(balances.get(k, 0) >= n for k, n in need.items())
                    if booked:
                        for k, n in need.items():
                            balances[k] -= n
                    orders.append(dict(id=oid, booked=booked, demand=dict(need),
                                       ship_by=max(start.isoformat(), row["CommittedShipDate"])))
                self.assertEqual(sum(x["booked"] for x in orders), 77 if hold_first else 82)
                for policy in ("strict", "inclusive"):
                    result = assess(orders, lots, held_id=held, target=89, eta="2026-12-15",
                                    expiry="2027-01-13", policy=policy)
                    self.assertEqual(result["minimum_units"], 12 if hold_first else 17)
                    self.assertTrue(result["feasible"])
                    actual = {r["order_id"] for r in result["plan"]}
                    self.assertEqual(len(actual), 89)
                    self.assertTrue({o["id"] for o in orders if o["booked"]} <= actual)
