#!/usr/bin/env python3
"""IS50-FIRST-RUN-GAIN-A · tests for select_reviewer_example.

Imports the pure function. Does not implement a fake.
"""
from __future__ import annotations

import json
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import unittest

from rushproof.reviewer_example import select_reviewer_example
from scripts.serve_triage import handler_for

PREFIX = "50e1fd5c"
ORDER = PREFIX + "-cc22-4c90-be89-cb95d2ae6820"
SNAP = "a" * 64


def _sim(
    *,
    status: str,
    complete: int,
    risk: int,
    target: bool,
    lot_sku: str = "PART001",
    lot_qty: int = 12,
    protected: list[str] | None = None,
    displaced: list[str] | None = None,
    violations: list[str] | None = None,
    snapshot: str = SNAP,
) -> dict:
    protected = protected if protected is not None else ["PROT-1"]
    displaced = displaced if displaced is not None else []
    violations = violations if violations is not None else []
    before = {"complete_orders": 1, "remaining_at_risk": 10, "target_complete": False}
    after = {"complete_orders": complete, "remaining_at_risk": risk, "target_complete": target}
    fefo = {"complete_orders": 1, "remaining_at_risk": 10, "target_complete": False}
    return {
        "id": "placeholder",
        "simulation": {
            "schema_version": 1,
            "mode": "simulation",
            "status": status,
            "order_id": ORDER,
            "snapshot_sha256": snapshot,
            "proposal": {
                "kind": "confirmed_receipt",
                "lot": {"id": "hypothetical:order:full_quantity", "sku": lot_sku, "quantity": lot_qty, "available_on": "2026-12-18", "expires_on": "2027-01-17"},
            },
            "before": before,
            "after": after if status == "recoverable" else before,
            "same_input_fefo": fefo,
            "protected_order_ids": protected,
            "displaced_order_ids": displaced,
            "violations": violations,
        },
    }


def _deck(
    *,
    full_status: str = "blocked",
    repair_complete: int = 2,
    repair_risk: int = 4,
    repair_target: bool = True,
    repair_lot_sku: str = "PART001",
    snapshot: str = SNAP,
    displaced: list[str] | None = None,
    violations: list[str] | None = None,
    protected: list[str] | None = None,
) -> dict:
    full = _sim(status=full_status, complete=1, risk=10, target=False, snapshot=snapshot, protected=protected)
    full["id"] = "full_quantity"
    repair = _sim(
        status="recoverable",
        complete=repair_complete,
        risk=repair_risk,
        target=repair_target,
        lot_sku=repair_lot_sku,
        snapshot=snapshot,
        displaced=displaced,
        violations=violations,
        protected=protected,
    )
    repair["id"] = "coverage_repair"
    return {
        "order_id": ORDER,
        "snapshot_sha256": snapshot,
        "native_lead": {"shelf_life_verified": False, "shipment_id": "SHIP-A"},
        "scenarios": [full, repair],
    }


def _wq(decks: dict[str, dict] | None = None, orders: list[dict] | None = None) -> dict:
    if decks is None:
        decks = {ORDER: _deck()}
    if orders is None:
        orders = [{"order_id": ORDER, "supplier_available": True}]
    return {
        "queue": {"snapshot": {"sha256": SNAP, "as_of": "2026-12-11"}, "orders": orders},
        "cases": {
            oid: {"id": oid, "certificate": {"order_id": oid}, "supplier_available": True}
            for oid in decks
        },
        "suppliers": {oid: {"case": {"order_id": oid, "release_allowed": False}} for oid in decks},
        "inbound_recovery": decks,
    }


class TestSelectReviewerExample(unittest.TestCase):
    def test_positive_single_match(self) -> None:
        result = select_reviewer_example(_wq())
        self.assertEqual(result, {"order_id": ORDER})

    def test_legacy_context_rejected(self) -> None:
        wq = _wq()
        wq["queue"]["snapshot"]["sha256"] = "b" * 64
        self.assertIsNone(select_reviewer_example(wq))

    def test_two_matches_rejected(self) -> None:
        other = PREFIX + "-cc22-4c90-be89-222222222222"
        decks = {ORDER: _deck(), other: _deck()}
        orders = [
            {"order_id": ORDER, "supplier_available": True},
            {"order_id": other, "supplier_available": True},
        ]
        self.assertIsNone(select_reviewer_example(_wq(decks, orders)))

    def test_missing_basket_coverage(self) -> None:
        decks = {ORDER: _deck(repair_target=False)}
        self.assertIsNone(select_reviewer_example(_wq(decks)))

    def test_incomplete_or_unsafe_context(self) -> None:
        self.assertIsNone(select_reviewer_example(None))
        self.assertIsNone(select_reviewer_example({}))
        for section, key in (("cases", "supplier_available"), ("suppliers", "release_allowed")):
            with self.subTest(section=section):
                wq = _wq()
                target = wq[section][ORDER]
                if section == "suppliers":
                    target = target["case"]
                target[key] = not target[key]
                self.assertIsNone(select_reviewer_example(wq))

    def test_simulation_identity_and_reservations(self) -> None:
        for field, invalid in (
            ("protected_order_ids", ["different order"]),
            ("same_input_fefo", {"complete_orders": 1, "remaining_at_risk": 11}),
            ("order_id", "other"),
        ):
            with self.subTest(field=field):
                wq = _wq()
                wq["inbound_recovery"][ORDER]["scenarios"][1]["simulation"][field] = invalid
                self.assertIsNone(select_reviewer_example(wq))

    def test_fefo_already_covers_target_rejected(self) -> None:
        wq = _wq()
        for scenario in wq["inbound_recovery"][ORDER]["scenarios"]:
            scenario["simulation"]["same_input_fefo"]["target_complete"] = True
        self.assertIsNone(select_reviewer_example(wq))

    def test_verified_stock_is_not_a_rehearsal(self) -> None:
        wq = _wq()
        wq["inbound_recovery"][ORDER]["native_lead"]["shelf_life_verified"] = True
        self.assertIsNone(select_reviewer_example(wq))

    def test_duplicate_scenario_rejected(self) -> None:
        wq = _wq()
        scenarios = wq["inbound_recovery"][ORDER]["scenarios"]
        scenarios.append(scenarios[1])
        self.assertIsNone(select_reviewer_example(wq))

    def test_gain_tie_rejected(self) -> None:
        # same complete and same risk as FEFO baseline → no strict gain
        decks = {ORDER: _deck(repair_complete=1, repair_risk=10)}
        self.assertIsNone(select_reviewer_example(_wq(decks)))

    def test_higher_risk_rejected(self) -> None:
        decks = {ORDER: _deck(repair_risk=15)}
        self.assertIsNone(select_reviewer_example(_wq(decks)))

    def test_lot_or_snapshot_mix_rejected(self) -> None:
        decks = {ORDER: _deck(repair_lot_sku="OTHER")}
        self.assertIsNone(select_reviewer_example(_wq(decks)))
        decks2 = {ORDER: _deck(snapshot="b" * 64)}
        self.assertIsNone(select_reviewer_example(_wq(decks2)))

    def test_violation_rejected(self) -> None:
        decks = {ORDER: _deck(violations=["partial"])}
        self.assertIsNone(select_reviewer_example(_wq(decks)))

    def test_displacement_rejected(self) -> None:
        decks = {ORDER: _deck(displaced=["ORD-X"])}
        self.assertIsNone(select_reviewer_example(_wq(decks)))

    def test_full_not_blocked_rejected(self) -> None:
        decks = {ORDER: _deck(full_status="recoverable")}
        self.assertIsNone(select_reviewer_example(_wq(decks)))


class TestReviewerStartRoute(unittest.TestCase):
    def connection(self, workqueue):
        if workqueue:
            for scenario in workqueue["cases"].values():
                scenario["lot_query"] = {}
        assets = Path(__file__).resolve().parents[1] / "operator"
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler_for({"scenarios": []}, assets, workqueue=workqueue))
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        connection = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 3)
        self.addCleanup(server.shutdown)
        self.addCleanup(connection.close)
        return connection

    def test_redirect_uses_the_same_verified_case_as_the_json_endpoint(self):
        connection = self.connection(_wq())
        connection.request("GET", "/api/reviewer-example")
        example = connection.getresponse()
        self.assertEqual(example.status, 200)
        self.assertEqual(json.load(example), {"order_id": ORDER})

        connection.request("GET", "/reviewer-start")
        redirect = connection.getresponse()
        self.assertEqual(redirect.status, 303)
        self.assertEqual(redirect.getheader("Location"), f"/?case={ORDER}#triage-main")
        self.assertEqual(redirect.getheader("Cache-Control"), "no-store")
        self.assertEqual(redirect.read(), b"")

    def test_missing_verified_case_uses_the_available_entry(self):
        for catalog, destination in ((None, "/"), (_wq({ORDER: _deck(repair_target=False)}), "/queue.html")):
            with self.subTest(configured=catalog is not None):
                connection = self.connection(catalog)
                connection.request("GET", "/reviewer-start")
                redirect = connection.getresponse()
                self.assertEqual(redirect.status, 303)
                self.assertEqual(redirect.getheader("Location"), destination)
                self.assertEqual(redirect.read(), b"")
                connection.request("GET", destination)
                landing = connection.getresponse()
                self.assertEqual(landing.status, 200)
                self.assertIn(b"Holiday Rush", landing.read())

    def test_rejects_any_input_in_the_query(self):
        connection = self.connection(_wq())
        for query in ("case=another", "next=https%3A%2F%2Fexample.test", "case", "case=%0D%0ALocation%3Aevil"):
            with self.subTest(query=query):
                connection.request("GET", "/reviewer-start?" + query)
                response = connection.getresponse()
                self.assertEqual(response.status, 400)
                self.assertIsNone(response.getheader("Location"))
                self.assertEqual(json.load(response), {"status": "invalid_reviewer_start_query"})


if __name__ == "__main__":
    unittest.main()
