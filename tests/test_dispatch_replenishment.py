#!/usr/bin/env python3
"""IS50-SECOND-RECEIPT-A · tests for find_dispatch_replenishment.

Imports the pure function. Does not implement a fake.
"""
from __future__ import annotations

import copy
import unittest
from unittest.mock import patch

from rushproof.dispatch_replenishment import find_dispatch_replenishment


AS_OF = "2026-12-11"
TARGET = "ORD-TARGET"
PROT = "PROT-1"
SKU = "PART004"


def _snapshot() -> dict:
    return {
        "as_of": AS_OF,
        "risk_through": "2027-02-15",
        "min_shelf_life_days": 21,
        "orders": [
            {"id": PROT, "ship_by": "2026-12-15", "demand": {"B": 2}},
            {"id": "ORD-FEFO-A", "ship_by": "2026-12-18", "demand": {SKU: 10}},
            {"id": "ORD-FEFO-B", "ship_by": "2026-12-20", "demand": {SKU: 8}},
            {"id": TARGET, "ship_by": "2026-12-22", "demand": {SKU: 10, "PART001": 2}},
        ],
        "lots": [
            {
                "id": "LOT-RESIDUAL",
                "sku": SKU,
                "quantity": 26,
                "available_on": "2026-12-01",
                "expires_on": "2027-02-01",
            },
            {"id": "LOT-LOCKED", "sku": "B", "quantity": 2,
             "available_on": "2026-12-11", "expires_on": "2027-02-01"},
            _primary()["lot"],
        ],
    }


def _ship(**kw: object) -> dict:
    base = {
        "shipment_id": "SHIP-B",
        "purchase_order_id": "PO-B",
        "supplier_id": "SUP-B",
        "supplier_name": "Beta",
        "eta": "2026-12-13",
        "status": "Shipped",
        "quantity": 30,
        "shelf_life_verified": False,
    }
    base.update(kw)
    return base


def _primary() -> dict:
    return {
        "kind": "confirmed_receipt",
        "evidence_ref": "hypothetical:SHIP-A:PO-A:coverage_repair",
        "lot": {
            "id": "LOT-PRIM",
            "sku": "PART001",
            "quantity": 4,
            "available_on": "2026-12-12",
            "expires_on": "2027-02-01",
        },
    }


class TestFindDispatchReplenishment(unittest.TestCase):
    def setUp(self) -> None:
        self.snap = _snapshot()
        self.reference = [{"order_id": PROT, "lot_id": "LOT-LOCKED", "quantity": 2}]
        self.required = [TARGET, "ORD-FEFO-A", "ORD-FEFO-B"]
        self.shortage = {"sku": SKU, "demand_units": 28, "capacity_upper_bound": 26}
        self.primary = _primary()

    def find(self, *shipments):
        return find_dispatch_replenishment(
            self.snap, self.reference, [PROT], self.required, self.shortage, shipments,
            primary_proposal=self.primary, priority_sku="PART001",
        )

    def test_happy_path_returns_verified_plan_and_minimum_expiry(self) -> None:
        result = self.find(_ship())
        self.assertIsNotNone(result)
        self.assertEqual(result["scenario_id"], "coverage_repair")
        self.assertEqual(result["sku"], SKU)
        self.assertEqual(result["shipment_id"], "SHIP-B")
        self.assertEqual(result["hypothetical_receipt_units"], 2)
        self.assertEqual(result["announced_quantity"], 30)
        self.assertEqual(result["protected_count"], 1)
        self.assertEqual(result["cohort_order_count"], 3)
        self.assertRegex(result["plan_sha256"], r"^[a-f0-9]{64}$")
        self.assertRegex(result["proof_sha256"], r"^[a-f0-9]{64}$")
        self.assertEqual(result["hypothetical_minimum_expiry"], "2027-01-09")

    def test_unsupported_leads_are_omitted(self) -> None:
        for overrides in (
            {"quantity": 1}, {"quantity": True}, {"eta": "2026-12-25"},
            {"eta": "2026-12-10"}, {"status": "Pending"},
            {"shipment_id": "SHIP-A", "purchase_order_id": "PO-A"},
            {"shipment_id": "SHIP-A", "purchase_order_id": "PO-DIFFERENT"},
            {"shelf_life_verified": True},
        ):
            with self.subTest(overrides=overrides):
                self.assertIsNone(self.find(_ship(**overrides)))

    def test_tie_break_by_shipment_id(self) -> None:
        preferred, other = _ship(), _ship(shipment_id="SHIP-Z")
        result = self.find(other, preferred)
        self.assertEqual(result["shipment_id"], "SHIP-B")
        self.assertEqual(result, self.find(preferred, other))

    def test_malformed_earlier_candidate_does_not_hide_a_valid_lead(self) -> None:
        for overrides in (
            {"eta": "20261213"}, {"eta": None}, {"supplier_id": ""}, {"shelf_life_verified": None},
        ):
            with self.subTest(overrides=overrides):
                bad = _ship(shipment_id="000", **overrides)
                self.assertEqual(self.find(bad, _ship())["shipment_id"], "SHIP-B")

    def test_fingerprint_binds_the_receipt_assumptions(self) -> None:
        earlier = self.find(_ship(quantity=2))
        later = self.find(_ship(quantity=3))
        self.assertEqual(earlier["plan_sha256"], later["plan_sha256"])
        self.assertNotEqual(earlier["proof_sha256"], later["proof_sha256"])

    def test_late_enough_to_miss_first_cutoff_requires_later_expiry(self) -> None:
        result = self.find(_ship(eta="2026-12-19"))
        self.assertEqual(result["hypothetical_minimum_expiry"], "2027-01-11")

    def test_verifier_failure_or_no_lead_omits_proof(self) -> None:
        self.assertIsNone(self.find())
        with patch("rushproof.dispatch_replenishment.verify", return_value=["changed protected lot"]):
            self.assertIsNone(self.find(_ship()))

    def test_no_mutation(self) -> None:
        before = copy.deepcopy((self.snap, self.reference, self.shortage, self.primary))
        self.assertIsNotNone(self.find(_ship()))
        self.assertEqual((self.snap, self.reference, self.shortage, self.primary), before)


if __name__ == "__main__":
    unittest.main()
