"""Claude-owned tests for rushproof.supplier_performance (IS50-SUPPLIER-A).

Run: python3 -m unittest tests.test_supplier_performance -v
"""

import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from rushproof.supplier_performance import REASONS, performance  # noqa: E402

AS_OF = "2026-12-11"


def ship(sid, supplier="SUP-A", status="Delivered", committed="2026-12-05", delivered="2026-12-05", **extra):
    return {"id": sid, "supplier_id": supplier, "supplier_name": f"Name {supplier}",
            "status": status, "committed_on": committed, "delivered_on": delivered, **extra}


def run(rows):
    return performance(rows, as_of=AS_OF)


class CountingRules(unittest.TestCase):
    def test_same_day_is_on_time_one_day_after_is_late_before_is_on_time(self):
        out = run([ship("S1"), ship("S2", delivered="2026-12-06"), ship("S3", delivered="2026-12-01")])
        self.assertEqual(out["overall"], {"eligible": 3, "on_time": 2, "late": 1})

    def test_as_of_cutoff_is_inclusive(self):
        out = run([ship("S1", committed="2026-12-11", delivered="2026-12-11"),
                   ship("S2", committed="2026-12-20", delivered="2026-12-12")])
        self.assertEqual(out["overall"]["eligible"], 1)
        self.assertEqual(out["excluded_shipment_ids"], {"delivered_after_as_of": ["S2"]})

    def test_eta_is_never_used(self):
        out = run([ship("S1", committed=None, eta="2026-12-01"),
                   ship("S2", delivered=None, eta="2026-12-01"),
                   ship("S3", committed="2026-12-05", delivered="2026-12-07", eta="2026-12-09")])
        self.assertEqual(out["overall"], {"eligible": 1, "on_time": 0, "late": 1})
        self.assertEqual((out["exclusions"]["missing_commitment"], out["exclusions"]["missing_delivery_date"]), (1, 1))

    def test_status_is_normalised_but_not_guessed(self):
        out = run([ship("S1", status=" delivered "), ship("S2", status="In Transit", committed="2026-12-30"), ship("S3", status=None, committed="2026-12-30")])
        self.assertEqual(out["overall"]["eligible"], 1)
        self.assertEqual(out["exclusions"]["not_delivered"], 2)

    def test_open_overdue_shipments_are_visible_not_late(self):
        out = run([ship("S1", status="Open", committed="2026-12-01", delivered=None),
                   ship("S2", status="Open", committed="2026-12-30", delivered=None)])
        self.assertEqual(out["overall"], {"eligible": 0, "on_time": 0, "late": 0})
        self.assertEqual(out["excluded_shipment_ids"],
                         {"not_delivered_past_commitment": ["S1"], "not_delivered": ["S2"]})


class DataQuality(unittest.TestCase):
    def test_invalid_dates_are_excluded_not_counted(self):
        out = run([ship("S1", delivered="2026-12-5"), ship("S2", committed="12/05/2026"),
                   ship("S3", delivered="2026-02-30"), ship("S4", committed=20261205)])
        self.assertEqual(out["overall"]["eligible"], 0)
        self.assertEqual((out["exclusions"]["invalid_delivery_date"], out["exclusions"]["invalid_commitment"]), (2, 2))

    def test_identical_duplicates_count_once(self):
        out = run([ship("S1"), ship("S1"), ship("S1")])
        self.assertEqual(out["overall"]["eligible"], 1)
        self.assertEqual(out["exclusions"]["duplicate_record"], 2)

    def test_conflicting_duplicates_are_all_excluded(self):
        out = run([ship("S1"), ship("S1", delivered="2026-12-09"), ship("S2")])
        self.assertEqual(out["overall"]["eligible"], 1)
        self.assertEqual(out["excluded_shipment_ids"], {"conflicting_duplicate_id": ["S1"]})

    def test_missing_ids_and_supplier(self):
        out = run([ship(None), ship("  "), ship("S3", supplier=None)])
        self.assertEqual((out["exclusions"]["missing_shipment_id"], out["exclusions"]["missing_supplier"]), (2, 1))

    def test_every_shipment_lands_in_exactly_one_place(self):
        rows = [ship("A"), ship("A"), ship("B", status="Open"), ship("C", delivered=None),
                ship("D", delivered="2026-12-30"), ship("E", committed=None), ship(None), ship("F")]
        out = run(rows)
        self.assertEqual(out["overall"]["eligible"] + sum(out["exclusions"].values()), len(rows))
        self.assertEqual(set(out["exclusions"]), set(REASONS))

    def test_bad_inputs_raise(self):
        for as_of in (None, "2026-12-1", "11/12/2026"):
            with self.assertRaises(ValueError):
                performance([], as_of=as_of)
        for rows in (None, {}, [1]):
            with self.assertRaises(ValueError):
                performance(rows, as_of=AS_OF)


class Suppliers(unittest.TestCase):
    def test_suppliers_without_denominator_are_listed(self):
        out = run([ship("S1", supplier="SUP-A"), ship("S2", supplier="SUP-B", status="Open")])
        self.assertEqual([(r["supplier_id"], r["eligible"]) for r in out["suppliers"]], [("SUP-A", 1), ("SUP-B", 0)])

    def test_per_supplier_split_sums_to_overall(self):
        rows = [ship("S1", "A"), ship("S2", "A", delivered="2026-12-08"), ship("S3", "B")]
        out = run(rows)
        for key in ("eligible", "on_time", "late"):
            self.assertEqual(sum(r[key] for r in out["suppliers"]), out["overall"][key])

    def test_name_conflict_is_flagged(self):
        out = run([ship("S1", supplier_name="Acme"), ship("S2", supplier_name="ACME Ltd")])
        self.assertTrue(out["suppliers"][0]["name_conflict"])

    def test_input_not_mutated(self):
        rows = [ship("S1"), ship("S1")]
        frozen = copy.deepcopy(rows)
        run(rows)
        self.assertEqual(rows, frozen)


if __name__ == "__main__":
    unittest.main()
