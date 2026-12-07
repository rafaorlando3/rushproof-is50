"""Claude-owned tests for rushproof.rescue_certificate (IS50-JUDGE).

Rows come from the real rushproof.triage on a small snapshot, then are
tampered with to check that contradictions are refused.
Run: python3 -m unittest tests.test_rescue_certificate -v
"""

import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from rushproof import baseline  # noqa: E402
from rushproof.rescue_certificate import certify, certify_report  # noqa: E402
from rushproof.triage import classify_open_orders  # noqa: E402

# A takes the only P unit and 2 X units, so B (needs P) fails only after
# allocation. S needs 5 X but only 3 are eligible for its date: it fails at origin.
SNAPSHOT = {
    "as_of": "2026-12-11",
    "risk_through": "2027-01-31",
    "min_shelf_life_days": 21,
    "orders": [
        {"id": "A", "ship_by": "2026-12-11", "demand": {"P": 1, "X": 2}},
        {"id": "B", "ship_by": "2026-12-12", "demand": {"P": 1}},
        {"id": "S", "ship_by": "2026-12-12", "demand": {"X": 5}},
    ],
    "lots": [
        {"id": "P1", "sku": "P", "quantity": 1, "available_on": "2026-12-01", "expires_on": "2028-01-14"},
        {"id": "X1", "sku": "X", "quantity": 3, "available_on": "2026-12-01", "expires_on": "2027-03-01"},
        {"id": "XL", "sku": "X", "quantity": 5, "available_on": "2026-12-20", "expires_on": "2027-03-01"},
        {"id": "XE", "sku": "X", "quantity": 4, "available_on": "2026-12-01", "expires_on": "2027-01-02"},
    ],
}


def triage_report():
    return classify_open_orders(SNAPSHOT, baseline.allocate(SNAPSHOT))


def row(order_id):
    return copy.deepcopy(next(r for r in triage_report()["unfilled"] if r["order_id"] == order_id))


class OriginVersusAllocationTests(unittest.TestCase):
    def test_report_has_both_classes(self):
        self.assertEqual(triage_report()["unfilled_by_class"],
                         {"allocation_competition": 1, "structural_shortage": 1})

    def test_structural_shortage_is_proven_from_origin(self):
        cert = certify(row("S"))
        self.assertEqual((cert["evidence_type"], cert["status"], cert["depends_on_plan"]),
                         ("origin_shortage", "not_recoverable_by_reallocation", False))
        x = cert["components"][0]
        self.assertEqual((x["required"], x["eligible_at_origin"], x["eligible_after_allocation"]), (5, 3, 3))
        self.assertEqual((x["short_at_origin"], x["held_by_other_orders"], x["blocks_at"]), (2, 0, "origin"))
        self.assertEqual((x["excluded_late_arrival"], x["excluded_by_expiry"]), (5, 4))
        self.assertEqual(cert["minimum_shortfall_by_sku"], {"X": 2})
        self.assertEqual((cert["expiry_cutoff_exclusive"], cert["min_shelf_life_days"]), ("2027-01-02", 21))
        self.assertIn("cannot help", cert["unlock_conditions"][0])
        joined = " ".join(cert["still_to_verify"])
        self.assertIn("arrive by 2026-12-12", joined)
        self.assertIn("shorter shelf life", joined)

    def test_competition_shortage_appears_only_after_allocation(self):
        cert = certify(row("B"))
        self.assertEqual((cert["evidence_type"], cert["status"], cert["depends_on_plan"]),
                         ("allocation_competition", "unlock_not_proven", True))
        p = cert["components"][0]
        self.assertEqual((p["eligible_at_origin"], p["eligible_after_allocation"], p["held_by_other_orders"]), (1, 0, 1))
        self.assertEqual((p["short_at_origin"], p["short_after_allocation"], p["blocks_at"]), (0, 1, "allocation"))
        self.assertIsNone(p["next_eligible_lot"])
        self.assertEqual(cert["minimum_shortfall_by_sku"], {"P": 1})
        self.assertTrue(any("fixed commitment" in s for s in cert["still_to_verify"]))
        self.assertTrue(all(cert["invariants"].values()))

    def test_verified_action_proves_unlock_and_unverified_does_not(self):
        proven = certify(row("B"), [{"sku": "P", "units": 1, "verified": True, "source": "release A"}])
        self.assertEqual(proven["status"], "unlock_proven")
        self.assertEqual(proven["verified_steps"], [{"sku": "P", "units": 1, "source": "release A"}])
        self.assertTrue(any("orders that lose units" in s for s in proven["still_to_verify"]))
        pending = certify(row("B"), [{"sku": "P", "units": 1, "verified": False}])
        self.assertEqual((pending["status"], pending["verified_steps"]), ("unlock_not_proven", []))

    def test_action_cannot_turn_origin_shortage_into_a_rescue(self):
        with self.assertRaises(ValueError):  # others hold 0 X units, nothing can be freed
            certify(row("S"), [{"sku": "X", "units": 1, "verified": True}])

    def test_report_certification(self):
        out = certify_report(triage_report())
        self.assertEqual(out["by_status"], {"not_recoverable_by_reallocation": 1, "unlock_not_proven": 1})

    def test_input_not_mutated(self):
        original = row("B")
        frozen = copy.deepcopy(original)
        certify(original)
        self.assertEqual(original, frozen)


class EligibleStockLeftTests(unittest.TestCase):
    def test_plan_left_stock_is_reported_as_a_plan_problem(self):
        r = {
            "order_id": "Z", "ship_by": "2026-12-12", "expiry_cutoff_exclusive": "2027-01-02",
            "classification": "unallocated_with_eligible_stock",
            "components": [{"sku": "X", "required": 2, "original_eligible": 5, "remaining_eligible": 3,
                            "arrives_after_ship": 0, "validity_excluded": 0,
                            "next_eligible_lot": {"id": "X1", "expires_on": "2027-03-01", "remaining": 3}}],
        }
        cert = certify(r)
        self.assertEqual((cert["status"], cert["evidence_type"], cert["minimum_shortfall_by_sku"]),
                         ("plan_left_eligible_stock", "eligible_stock_left", {}))


class ContradictionTests(unittest.TestCase):
    def assert_rejected(self, mutate, order_id="B"):
        r = row(order_id)
        mutate(r)
        with self.assertRaises(ValueError):
            certify(r)

    def test_contradictory_class(self):
        self.assert_rejected(lambda r: r.update(classification="structural_shortage"))
        self.assert_rejected(lambda r: r.update(classification="allocation_competition"), "S")
        self.assert_rejected(lambda r: r.update(classification="invented"))

    def test_duplicate_sku(self):
        self.assert_rejected(lambda r: r["components"].append(copy.deepcopy(r["components"][0])))

    def test_invalid_quantities(self):
        for bad in (0, -1, True, 1.5, "1"):
            with self.subTest(required=bad):
                self.assert_rejected(lambda r, b=bad: r["components"][0].update(required=b))
        self.assert_rejected(lambda r: r["components"][0].update(original_eligible=-1))
        self.assert_rejected(lambda r: r["components"][0].update(remaining_eligible=2))

    def test_lot_and_date_contradictions(self):
        def lot_on_cutoff(r):
            r["components"][0]["next_eligible_lot"]["expires_on"] = r["expiry_cutoff_exclusive"]
        self.assert_rejected(lot_on_cutoff, "S")
        self.assert_rejected(lambda r: r["components"][0].update(next_eligible_lot=None), "S")
        def lot_too_big(r):
            r["components"][0]["next_eligible_lot"]["remaining"] = 99
        self.assert_rejected(lot_too_big, "S")
        self.assert_rejected(lambda r: r.update(expiry_cutoff_exclusive="2026-12-01"))
        self.assert_rejected(lambda r: r.update(ship_by="2026-12-1"))
        self.assert_rejected(lambda r: r.update(components=[]))

    def test_contradictory_actions(self):
        cases = [
            [{"sku": "Q", "units": 1, "verified": True}],
            [{"sku": "P", "units": 2, "verified": True}],
            [{"sku": "P", "units": 1, "verified": "yes"}],
            [{"sku": "P", "units": 1, "verified": True}, {"sku": "P", "units": 1, "verified": True}],
            [{"sku": "P", "units": 1, "verified": True, "extra": 1}],
        ]
        for actions in cases:
            with self.subTest(actions=actions):
                with self.assertRaises(ValueError):
                    certify(row("B"), actions)

    def test_report_counts_must_match_rows(self):
        report = triage_report()
        report["unfilled_by_class"] = {"structural_shortage": 2}
        with self.assertRaises(ValueError):
            certify_report(report)
        report = triage_report()
        report["unfilled"].append(copy.deepcopy(report["unfilled"][0]))
        with self.assertRaises(ValueError):
            certify_report(report)
        with self.assertRaises(ValueError):
            certify_report(triage_report(), {"nobody": []})


if __name__ == "__main__":
    unittest.main()
