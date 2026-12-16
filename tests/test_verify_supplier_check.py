"""Test the independent, offline supplier replay. No provider or warehouse writes."""
import copy
import os
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.supplier_inputs import load_inputs
from scripts.verify_supplier_check import _trial, repair, reproduce


def lot(available, expiry, sku="PART001"):
    return dict(sku=sku, available_on=available, expires_on=expiry)


class FixedOrderRepairTests(unittest.TestCase):
    def test_future_lot_does_not_supply_early_promise(self):
        due = {"B": "2026-12-20", "A": "2026-12-10"}
        lots = {"L": lot("2026-12-01", "2027-03-01"), "S": lot("2026-12-18", "2027-01-20")}
        args = (due, lots, {i: {"PART001": 1} for i in due}, {"S": 1, "L": 2})
        saved = copy.deepcopy(args)
        self.assertEqual(repair(*args, 21), [
            dict(order_id="A", lot_id="L", quantity=1), dict(order_id="B", lot_id="S", quantity=1)])
        self.assertEqual(args, saved)

    def test_one_day_boundary_and_atomicity(self):
        orders = {"O": "2026-12-24"}
        lots = {"S": lot("2026-12-24", "2027-01-14")}
        def fill(need, days=21):
            return repair(orders, lots, need, {"S": 3}, days)
        self.assertEqual(fill({}), [])
        self.assertEqual(fill({"O": {"PART001": 1}}), [dict(order_id="O", lot_id="S", quantity=1)])
        self.assertIsNone(fill({"O": {"PART001": 1}}, 22))
        self.assertIsNone(fill({"O": {"PART001": 5}}))
        self.assertIsNone(fill({"O": {"PART012": 1}}))
        self.assertIsNone(fill({"O": {"PART001": 1, "PART012": 1}}))

    def test_all_lines_of_missing_shipment_leave_together(self):
        snapshot = dict(as_of="2026-12-01", risk_through="2026-12-31", min_shelf_life_days=21,
                        orders=[dict(id="O", ship_by="2026-12-24", demand={"PART001": 1})], lots=[])
        lots = [dict(lot("2026-12-01", "2027-02-14"), id=k, quantity=1) for k in ("A", "B")]
        plan = [dict(order_id="O", lot_id="A", quantity=1)]
        same = _trial(snapshot, lots, {"A": "X", "B": "X"}, plan, 22)
        self.assertEqual(same["kept"], 0)
        self.assertEqual(same["failed"]["X"]["eligible_free"], 0)
        separate = {"A": "X", "B": "Y"}
        self.assertEqual(_trial(snapshot, lots, separate, plan, 22)["kept"], 2)
        with patch("scripts.verify_supplier_check.repair", return_value=None):
            with self.assertRaisesRegex(ValueError, "independent shortage witness"):
                _trial(snapshot, lots, separate, plan, 22)

    def test_competing_orders_must_not_reuse_the_last_unit(self):
        due = {"A": "2026-12-20", "B": "2026-12-21"}
        remaining = {"S": lot("2026-12-01", "2027-02-14")}
        self.assertIsNone(repair(due, remaining, {i: {"PART001": 1} for i in due}, {"S": 1}, 22))


@unittest.skipUnless(os.environ.get("IS50_DATASET"), "requires the pinned contest dataset")
class SupplierReplayTests(unittest.TestCase):
    def test_shipment_identity_and_exceptions(self):
        snapshot, inbound = load_inputs(Path(os.environ["IS50_DATASET"]))
        report = reproduce(snapshot, inbound)
        self.assertIs(report["expiry_verified"], False)
        self.assertIs(report["release_allowed"], False)
        self.assertEqual(report["shipments"], 62)
        for name, counts in (("strict", (95, 366, 60, 62)), ("inclusive", (100, 371, 58, 60))):
            rule = report["rules"][name]
            self.assertEqual((rule["protected"], rule["orders"], rule["before"]["kept"],
                              rule["after"]["kept"]), counts)
        exceptions = report["rules"]["inclusive"]["after"]["failed"]
        self.assertEqual({sid[:8]: r["sku"] for sid, r in exceptions.items()},
                         {"33c6541d": "PART006", "ff18ade3": "PART013"})
        self.assertTrue(all(r["need"] > r["eligible_free"] for r in exceptions.values()))
