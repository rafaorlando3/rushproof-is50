"""Claude-owned tests for rushproof.operator_queue (IS50-QUEUE-A).

Reports come from the real triage on a small snapshot.
Run: python3 -m unittest tests.test_operator_queue -v
"""

import copy
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from rushproof import baseline  # noqa: E402
from rushproof.operator_queue import project  # noqa: E402
from rushproof.triage import classify_open_orders  # noqa: E402

# A takes the only P unit -> B and C fail after allocation (competition).
# S needs 5 X, only 4 exist -> structural. M is short on two SKUs.
SNAPSHOT = {
    "as_of": "2026-12-11",
    "risk_through": "2027-01-31",
    "min_shelf_life_days": 21,
    "orders": [
        {"id": "A", "ship_by": "2026-12-11", "demand": {"P": 1, "X": 2}},
        {"id": "C", "ship_by": "2026-12-12", "demand": {"P": 1}},
        {"id": "B", "ship_by": "2026-12-12", "demand": {"P": 1}},
        {"id": "S", "ship_by": "2026-12-11", "demand": {"X": 5}},
        {"id": "M", "ship_by": "2026-12-13", "demand": {"Q": 1, "R": 1}},
    ],
    "lots": [
        {"id": "P1", "sku": "P", "quantity": 1, "available_on": "2026-12-01", "expires_on": "2028-01-14"},
        {"id": "X1", "sku": "X", "quantity": 4, "available_on": "2026-12-01", "expires_on": "2027-03-01"},
    ],
}


def report():
    return classify_open_orders(SNAPSHOT, baseline.allocate(SNAPSHOT))


class Envelope(unittest.TestCase):
    def test_shape_order_and_counts(self):
        out = project(report())
        self.assertEqual(set(out), {"snapshot", "orders", "omitted_by_class"})
        self.assertEqual(out["snapshot"]["as_of"], "2026-12-11")
        rows = [(r["ship_by"], r["order_id"], r["cause"], r["shortfall_sku_count"]) for r in out["orders"]]
        self.assertEqual(rows, [
            ("2026-12-11", "S", "structural_shortage", 1),
            ("2026-12-12", "B", "allocation_competition", 1),
            ("2026-12-12", "C", "allocation_competition", 1),
            ("2026-12-13", "M", "structural_shortage", 2),
        ])

    def test_no_certificate_details_leak(self):
        text = json.dumps(project(report()))
        for leaked in ("components", "eligible_at_origin", "next_eligible_lot", "expiry_cutoff", "P1", "X1"):
            self.assertNotIn(leaked, text)
        for row in project(report())["orders"]:
            self.assertEqual(set(row), {"order_id", "ship_by", "cause", "shortfall_sku_count", "supplier_available"})

    def test_supplier_flag_needs_coverage_and_single_sku(self):
        out = project(report(), supplier_order_ids={"B", "M"})
        flags = {r["order_id"]: r["supplier_available"] for r in out["orders"]}
        self.assertEqual(flags, {"S": False, "B": True, "C": False, "M": False})
        with self.assertRaises(ValueError):
            project(report(), supplier_order_ids={"A"})  # A shipped, not in the queue
        with self.assertRaises(ValueError):
            project(report(), supplier_order_ids="B")

    def test_structural_order_also_short_after_other_allocations(self):
        snapshot = copy.deepcopy(SNAPSHOT)
        order = next(row for row in snapshot["orders"] if row["id"] == "S")
        order.update(ship_by="2026-12-12", demand={"P": 1, "X": 5})
        mixed_report = classify_open_orders(snapshot, baseline.allocate(snapshot))
        case = next(row for row in project(mixed_report, supplier_order_ids={"S"})["orders"]
                    if row["order_id"] == "S")
        self.assertEqual(case["cause"], "structural_shortage")
        self.assertEqual(case["shortfall_sku_count"], 2)
        self.assertFalse(case["supplier_available"])

    def test_deterministic_and_input_not_mutated(self):
        r = report()
        frozen = copy.deepcopy(r)
        shuffled = copy.deepcopy(r)
        shuffled["unfilled"].reverse()
        self.assertEqual(project(r), project(shuffled))
        self.assertEqual(r, frozen)

    def test_eligible_stock_left_is_omitted_not_queued(self):
        r = report()
        row = copy.deepcopy(next(x for x in r["unfilled"] if x["order_id"] == "B"))
        row.update(order_id="Z", classification="unallocated_with_eligible_stock")
        row["components"][0].update(original_eligible=1, remaining_eligible=1,
                                    next_eligible_lot={"id": "P1", "expires_on": "2028-01-14", "remaining": 1})
        r["unfilled"].append(row)
        r["unfilled_by_class"]["unallocated_with_eligible_stock"] = 1
        out = project(r)
        self.assertNotIn("Z", [x["order_id"] for x in out["orders"]])
        self.assertEqual(out["omitted_by_class"], {"unallocated_with_eligible_stock": 1})


class Refusals(unittest.TestCase):
    def assert_refused(self, mutate):
        r = report()
        mutate(r)
        with self.assertRaises(ValueError):
            project(r)

    def test_duplicate_order_id(self):
        self.assert_refused(lambda r: r["unfilled"].append(copy.deepcopy(r["unfilled"][0])))

    def test_duplicate_sku_in_order(self):
        self.assert_refused(lambda r: r["unfilled"][0]["components"].append(
            copy.deepcopy(r["unfilled"][0]["components"][0])))

    def test_cutoff_before_ship_date(self):
        self.assert_refused(lambda r: r["unfilled"][0].update(expiry_cutoff_exclusive="2026-12-01"))

    def test_ship_before_snapshot(self):
        def early(r):
            r["unfilled"][0]["ship_by"] = "2026-12-01"
            r["unfilled"][0]["expiry_cutoff_exclusive"] = "2026-12-22"
        self.assert_refused(early)

    def test_contradictory_class_and_counts(self):
        self.assert_refused(lambda r: next(x for x in r["unfilled"] if x["order_id"] == "S").update(classification="allocation_competition"))
        self.assert_refused(lambda r: r.update(unfilled_by_class={"structural_shortage": 9}))

    def test_bad_snapshot_header(self):
        self.assert_refused(lambda r: r.pop("snapshot"))
        self.assert_refused(lambda r: r["snapshot"].update(as_of="2026-12-1"))
        self.assert_refused(lambda r: r["snapshot"].update(sha256="ABC"))


if __name__ == "__main__":
    unittest.main()
