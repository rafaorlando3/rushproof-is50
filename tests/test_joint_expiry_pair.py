"""Exercise the invariants binding two independently replayable receipts."""
from copy import deepcopy
import unittest

from scripts.verify_joint_receipt import verify_expiry_only_pair


def make_pair():
    short = {
        "reference": {"order_id": "O1", "scenario": {"stock": "fixed", "expiry": "2027-01-13"}},
        "secondary_lead": {"sku": "PART004"},
        "inputs": {"primary_quantity": 59, "secondary": {
            "quantity": 2, "arrival": "2026-12-13", "expiry": "2027-01-07",
        }},
        "result": {
            "status": "cohort_shortage", "cohort_order_ids": ["O1", "O2"],
            "protected_count": 96, "protected_plan_sha256": "original-reservations",
            "secondary_expiry_recovery": {
                "tested_expiry_day": "2027-01-07", "earliest_completing_expiry_day": "2027-01-08",
            },
        },
    }
    complete = deepcopy(short)
    complete["inputs"]["secondary"]["expiry"] = "2027-01-08"
    complete["result"]["status"] = "cohort_complete"
    complete["result"]["secondary_expiry_recovery"] = None
    return short, complete


class ExpiryOnlyPairTests(unittest.TestCase):
    def test_matches_the_pinned_earliest_completing_day(self):
        short, complete = make_pair()
        self.assertEqual(verify_expiry_only_pair(short, complete), "2027-01-08")

    def test_rejects_changes_to_each_fixed_term(self):
        for keys, value in (
            (("reference", "order_id"), "another"),
            (("reference", "scenario", "stock"), "new-stock"),
            (("reference", "scenario", "expiry"), "2027-01-14"),
            (("secondary_lead", "sku"), "another"),
            (("inputs", "primary_quantity"), 60),
            (("inputs", "secondary", "quantity"), 3),
            (("inputs", "secondary", "arrival"), "2026-12-14"),
            (("result", "cohort_order_ids"), ["O1", "O3"]),
            (("result", "protected_count"), 95),
            (("result", "protected_plan_sha256"), "different-reserved-lots"),
        ):
            with self.subTest(keys=keys):
                short, complete = make_pair()
                node = complete
                for key in keys[:-1]:
                    node = node[key]
                node[keys[-1]] = value
                with self.assertRaisesRegex(ValueError, "beyond"):
                    verify_expiry_only_pair(short, complete)

    def test_refuses_non_completing_noncanonical_or_overly_late_receipts(self):
        short, complete = make_pair()
        with self.assertRaisesRegex(ValueError, "advance"):
            verify_expiry_only_pair(short, short)
        for invalid in ("2027-02-29", "20270108", "2027-01-09"):
            with self.subTest(invalid=invalid):
                complete["inputs"]["secondary"]["expiry"] = invalid
                with self.assertRaises(ValueError):
                    verify_expiry_only_pair(short, complete)
        complete["inputs"]["secondary"]["expiry"] = "2027-01-08"
        complete["result"]["status"] = "cohort_shortage"
        with self.assertRaisesRegex(ValueError, "earliest"):
            verify_expiry_only_pair(short, complete)
