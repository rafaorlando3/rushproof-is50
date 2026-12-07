"""Claude-owned tests for rushproof.inbound_recovery (IS50-INBOUND-CONTEXT-A).

Run: python3 -m unittest tests.test_inbound_recovery -v
"""

import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from rushproof import baseline  # noqa: E402
from rushproof.inbound_recovery import SCENARIO_IDS, build_for_order, improves_fefo  # noqa: E402
from rushproof.recovery import GUARDED_CAPACITY, PreparedRecovery, simulate  # noqa: E402
from rushproof.rescue_certificate import certify_report  # noqa: E402
from rushproof.triage import classify_open_orders  # noqa: E402
from scripts.verify_recovery_receipt import verify_receipt  # noqa: E402

# A takes the only P unit, so B is short 1 P after allocation. M is short on two SKUs.
SNAPSHOT = {
    "as_of": "2026-12-11",
    "risk_through": "2027-01-31",
    "min_shelf_life_days": 21,
    "orders": [
        {"id": "A", "ship_by": "2026-12-11", "demand": {"P": 1}},
        {"id": "B", "ship_by": "2026-12-12", "demand": {"P": 1}},
        {"id": "M", "ship_by": "2026-12-13", "demand": {"Q": 1, "R": 1}},
    ],
    "lots": [
        {"id": "P1", "sku": "P", "quantity": 1, "available_on": "2026-12-01", "expires_on": "2028-01-14"},
    ],
}
CUTOFF = "2027-01-02"  # B ship_by + 21 days, exclusive
PROTECTED = ["A"]


def certificate(order_id):
    plan = baseline.allocate(SNAPSHOT, priority_sku="PART001")
    certs = certify_report(classify_open_orders(SNAPSHOT, plan))["certificates"]
    return next(c for c in certs if c["order_id"] == order_id)


def shipment(sid="SH1", po="PO1", eta="2026-12-11", quantity=5, **extra):
    return {"shipment_id": sid, "purchase_order_id": po, "supplier_id": "SUP-1", "supplier_name": "Acme",
            "eta": eta, "status": "Shipped", "quantity": quantity, "shelf_life_verified": False, **extra}


def supplier(*rows, **case):
    base = {"order_id": "B", "sku": "P", "ship_by": "2026-12-12", "expiry_cutoff_exclusive": CUTOFF,
            "required_units": 1}
    return {"as_of": "2026-12-11", "case": {**base, **case}, "shipments": list(rows or [shipment()])}


def build(sup=None, cert=None, protected=PROTECTED):
    return build_for_order(SNAPSHOT, cert or certificate("B"), sup or supplier(), protected_order_ids=protected)


class Deck(unittest.TestCase):
    def test_envelope_and_scenario_order(self):
        out = build()
        self.assertEqual(set(out), {"order_id", "sku", "ship_by", "expiry_cutoff_exclusive", "native_lead",
                                    "as_of", "snapshot_sha256", "deficit_units", "evidence_sha256", "scenarios"})
        self.assertEqual((out["order_id"], out["sku"], out["ship_by"], out["expiry_cutoff_exclusive"]),
                         ("B", "P", "2026-12-12", CUTOFF))
        self.assertEqual([s["id"] for s in out["scenarios"]], list(SCENARIO_IDS))
        status = {s["id"]: s["simulation"]["status"] for s in out["scenarios"]}
        self.assertEqual(status, {"minimum_receipt": "recoverable", "expiry_boundary": "blocked",
                                  "late_receipt": "blocked", "no_receipt": "blocked",
                                  "full_quantity": "recoverable"})

    def test_hypothetical_lot_is_separate_from_native_lead(self):
        out = build()
        self.assertEqual(out["native_lead"], {"shipment_id": "SH1", "purchase_order_id": "PO1", "supplier_id": "SUP-1",
                                              "supplier_name": "Acme", "eta": "2026-12-11", "quantity": 5,
                                              "shelf_life_verified": False})
        lots = {s["id"]: s["simulation"]["proposal"].get("lot") for s in out["scenarios"]}
        self.assertEqual(lots["minimum_receipt"]["quantity"], 1)
        self.assertEqual(lots["full_quantity"]["quantity"], 5)
        self.assertIsNone(lots["no_receipt"])
        self.assertEqual({s["origin"] for s in out["scenarios"]}, {"hypothetical_receipt", "snapshot_only"})
        self.assertTrue(all(l["id"].startswith("hypothetical:B:") for l in lots.values() if l))

    def test_full_quantity_only_when_announced_exceeds_deficit(self):
        out = build(supplier(shipment(quantity=1)))
        self.assertEqual([s["id"] for s in out["scenarios"]], list(SCENARIO_IDS[:4]))

    def test_simulation_is_unmodified_simulate_output(self):
        scenario = build()["scenarios"][0]
        direct = simulate(SNAPSHOT, order_id="B", proposal=scenario["simulation"]["proposal"],
                          priority_sku="PART001", protected_order_ids=PROTECTED)
        self.assertEqual(scenario["simulation"], direct)


class Boundaries(unittest.TestCase):
    def test_expiry_and_arrival_dates(self):
        lots = {s["id"]: s["simulation"]["proposal"].get("lot") for s in build()["scenarios"]}
        self.assertEqual(lots["minimum_receipt"]["expires_on"], "2027-01-03")
        self.assertEqual(lots["expiry_boundary"]["expires_on"], CUTOFF)
        self.assertEqual(lots["late_receipt"]["available_on"], "2026-12-13")
        self.assertEqual(lots["minimum_receipt"]["available_on"], "2026-12-11")

    def test_lead_window_is_inclusive_and_earliest_wins(self):
        rows = [shipment("SH9", eta="2026-12-12"), shipment("SH2", po="PO9"), shipment("SH2", po="PO3"),
                shipment("SH0", eta="2026-12-10"), shipment("SH-", eta="2026-12-13")]
        lead = build(supplier(*rows))["native_lead"]
        self.assertEqual((lead["shipment_id"], lead["purchase_order_id"]), ("SH2", "PO3"))
        self.assertEqual(build(supplier(shipment(eta="2026-12-12")))["native_lead"]["eta"], "2026-12-12")

    def test_no_usable_shipment_returns_none(self):
        for rows in ([], [shipment(eta="2026-12-10")], [shipment(eta="2026-12-13")],
                     [shipment(quantity=0)], [shipment(status="Delivered")],
                     [shipment(shelf_life_verified=True)]):
            with self.subTest(rows=rows):
                sup = supplier()
                sup["shipments"] = rows
                self.assertIsNone(build(sup))

    def test_not_exactly_one_short_sku_returns_none(self):
        cert = certificate("M")
        sup = supplier(order_id="M", sku="Q", ship_by="2026-12-13", expiry_cutoff_exclusive="2027-01-03")
        self.assertIsNone(build(sup, cert))
        zero = copy.deepcopy(certificate("B"))
        zero["components"][0]["short_after_allocation"] = 0
        self.assertIsNone(build(cert=zero))


class Identity(unittest.TestCase):
    def test_mismatches_fail_explicitly(self):
        for case in ({"order_id": "A"}, {"sku": "Q"}, {"ship_by": "2026-12-13"},
                     {"expiry_cutoff_exclusive": "2027-01-03"}, {"required_units": 2}):
            with self.subTest(case=case), self.assertRaises(ValueError):
                build(supplier(**case))
        stale = supplier()
        stale["as_of"] = "2026-12-10"
        with self.assertRaises(ValueError):
            build(stale)
        drifted = copy.deepcopy(certificate("B"))
        drifted["ship_by"] = "2026-12-13"
        with self.assertRaises(ValueError):
            build(cert=drifted)
        with self.assertRaises(ValueError):
            build_for_order(SNAPSHOT, {**certificate("B"), "order_id": "Z"}, supplier(), protected_order_ids=[])


class Protection(unittest.TestCase):
    def test_protected_orders_are_kept_on_their_lines(self):
        for scenario in build()["scenarios"]:
            sim = scenario["simulation"]
            self.assertEqual(sim["protected_order_ids"], PROTECTED)
            self.assertEqual((sim["violations"], sim["displaced_order_ids"]), ([], []))

    def test_target_cannot_be_protected_and_ids_must_be_a_collection(self):
        with self.assertRaises(ValueError):
            build(protected=["A", "B"])
        with self.assertRaises(ValueError):
            build(protected="A")


class AlternativeCoverage(unittest.TestCase):
    def test_a_tied_alternative_is_retried_with_capacity_without_moving_reservations(self):
        snapshot = {
            "as_of": "2026-12-11",
            "risk_through": "2027-02-28",
            "min_shelf_life_days": 21,
            "orders": [
                {"id": order_id, "ship_by": f"2026-12-{day}", "demand": demand}
                for order_id, day, demand in [
                    ("protected", 12, {"Z": 2}),
                    ("o0", 13, {"P": 2, "A": 5}),
                    ("o1", 15, {"P": 3, "A": 1, "B": 4, "C": 1}),
                    ("o2", 12, {"P": 3, "A": 4, "C": 3}),
                    ("o3", 12, {"P": 3, "B": 2}),
                    ("o4", 13, {"P": 2, "C": 3}),
                    ("o5", 15, {"P": 1, "A": 2, "B": 3, "C": 5}),
                    ("o6", 12, {"P": 2, "A": 2, "C": 2}),
                    ("o7", 14, {"P": 4, "B": 4, "C": 3}),
                ]
            ],
            "lots": [
                {"id": sku.lower(), "sku": sku, "quantity": quantity,
                 "available_on": "2026-12-11", "expires_on": "2027-02-28"}
                for sku, quantity in {"A": 10, "B": 8, "C": 9, "Z": 2}.items()
            ],
        }
        reference = baseline.allocate(snapshot, priority_sku="PART001")
        certs = certify_report(classify_open_orders(snapshot, reference))["certificates"]
        target = next(cert for cert in certs if cert["order_id"] == "o1")
        native = supplier(shipment(quantity=10), order_id="o1", ship_by="2026-12-15",
                          expiry_cutoff_exclusive="2027-01-05", required_units=3)
        prepared = PreparedRecovery(snapshot, priority_sku="PART001", protected_order_ids=None)
        deck = build_for_order(snapshot, target, native, protected_order_ids=["protected"], prepared=prepared)
        entries = {scenario["id"]: scenario for scenario in deck["scenarios"]}
        repair = entries["coverage_repair"]["simulation"]
        ordinary = prepared.simulate(order_id="o1", proposal=repair["proposal"], alternate_coverage=True)

        self.assertEqual(entries["full_quantity"]["simulation"]["status"], "blocked")
        self.assertEqual(ordinary["status"], "recoverable")
        self.assertFalse(improves_fefo(ordinary))
        self.assertEqual(repair["allocation_strategy"], GUARDED_CAPACITY)
        self.assertEqual(repair["protected_order_ids"], ["protected"])
        self.assertEqual(repair["violations"], [])
        self.assertEqual(repair["after"], {"complete_orders": 5, "remaining_at_risk": 10, "target_complete": True})
        self.assertTrue(improves_fefo(repair))
        proof = verify_receipt({**deck, "scenario": entries["coverage_repair"]}, snapshot)
        self.assertTrue(proof["snapshot_replayed"])
        partial_scope = build_for_order(snapshot, target, native, protected_order_ids=[])
        self.assertEqual([entry["id"] for entry in partial_scope["scenarios"]], list(SCENARIO_IDS))


class Determinism(unittest.TestCase):
    def test_same_inputs_same_envelope_and_no_mutation(self):
        snap, cert, sup = copy.deepcopy(SNAPSHOT), certificate("B"), supplier()
        frozen = copy.deepcopy((snap, cert, sup))
        first = build_for_order(snap, cert, sup, protected_order_ids=("A",))
        second = build_for_order(snap, cert, sup, protected_order_ids=["A"])
        self.assertEqual(first, second)
        self.assertEqual((snap, cert, sup), frozen)


class PreparedDeck(unittest.TestCase):
    def test_two_decks_reuse_the_reference_without_carrying_receipts_between_calls(self):
        prepared = PreparedRecovery(SNAPSHOT, priority_sku="PART001", protected_order_ids=None)
        cert = certificate("B")
        supply = supplier()
        expected = build_for_order(SNAPSHOT, cert, supply, protected_order_ids=["A"])
        first = build_for_order(SNAPSHOT, cert, supply, protected_order_ids=["A"], prepared=prepared)
        self.assertEqual(first, expected)
        first["scenarios"][0]["simulation"]["proposal"]["lot"]["quantity"] += 1000
        first["scenarios"][0]["simulation"]["protected_order_ids"].clear()
        self.assertEqual(build_for_order(SNAPSHOT, cert, supply, protected_order_ids=["A"], prepared=prepared),
                         expected)

    def test_prepared_context_keeps_snapshot_and_lock_scope(self):
        snapshot = copy.deepcopy(SNAPSHOT)
        prepared = PreparedRecovery(snapshot, priority_sku="PART001", protected_order_ids=None)
        expected = prepared.simulate(order_id="B", proposal={"kind": "reallocate"})
        snapshot["lots"][0]["quantity"] = 8
        self.assertEqual(prepared.simulate(order_id="B", proposal={"kind": "reallocate"}), expected)
        with self.assertRaisesRegex(ValueError, "does not match"):
            build_for_order(snapshot, certificate("B"), supplier(), protected_order_ids=["A"], prepared=prepared)
        with self.assertRaisesRegex(ValueError, "does not match"):
            build_for_order(SNAPSHOT, certificate("B"), supplier(), protected_order_ids=[], prepared=prepared)

    def test_reused_reference_does_not_skip_scenario_input_checks(self):
        prepared = PreparedRecovery(SNAPSHOT, priority_sku="PART001", protected_order_ids=["A"])
        with self.assertRaisesRegex(ValueError, "target order is missing"):
            prepared.simulate(order_id="missing", proposal={"kind": "reallocate"})
        proposal = {"kind": "confirmed_receipt", "evidence_ref": "invalid",
                    "lot": {"id": "P1", "sku": "P", "quantity": 5,
                            "available_on": "2026-12-11", "expires_on": "2028-01-14"}}
        with self.assertRaisesRegex(ValueError, "duplicate a lot"):
            prepared.simulate(order_id="B", proposal=proposal)
        self.assertEqual(prepared.simulate(order_id="B", proposal={"kind": "reallocate"})["status"], "blocked")


    def test_legacy_entry_point_rejects_none_protection(self):
        with self.assertRaises(TypeError):
            simulate(SNAPSHOT, order_id="B", proposal={"kind": "reallocate"}, protected_order_ids=None)


if __name__ == "__main__":
    unittest.main()
