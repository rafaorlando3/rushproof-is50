"""Protected joint allocation and group claims (Claude, IS50 Monday panel item 7)."""

import unittest

from rushproof.baseline import allocate
from rushproof.group_oracle import allocate_atomic, check_group, isolated_sum, protected_joint, unconstrained
from rushproof.oracle import check_plan


def snapshot():
    return {
        "as_of": "2026-12-11", "risk_through": "2027-01-31", "min_shelf_life_days": 21,
        "lots": [
            # The fresh lot is the only one that qualifies for "early"; "late" could also use the short lot.
            {"id": "fresh", "sku": "A", "quantity": 2, "available_on": "2026-12-11", "expires_on": "2027-03-01"},
        ],
        "orders": [
            {"id": "early", "ship_by": "2026-12-12", "demand": {"A": 2}},
            {"id": "g1", "ship_by": "2026-12-20", "demand": {"A": 2}},
            {"id": "g2", "ship_by": "2026-12-21", "demand": {"A": 2}},
        ],
    }


# One incoming lot of 2 units with 40 days of life from 14/12: enough for one group basket, not two.
INCOMING = [{"id": "in-1", "sku": "A", "quantity": 2, "available_on": "2026-12-14", "expires_on": "2027-01-23"}]


class GroupOracleTests(unittest.TestCase):
    def test_today_matches_the_baseline_and_protected_baskets_keep_their_units(self):
        snap = snapshot()
        served, _, _ = allocate_atomic(snap["orders"], [
            {"id": "fresh", "sku": "A", "q": 2, "avail": __import__("datetime").date(2026, 12, 11),
             "exp": __import__("datetime").date(2027, 3, 1)}], 21)
        self.assertEqual(served, {line["order_id"] for line in allocate(snap)})
        protected, joint, used = protected_joint(snap, INCOMING)
        self.assertEqual(protected, {"early"})
        self.assertEqual(joint, {"early", "g1"})
        plan = [{"order_id": o, "lot_id": lot, "quantity": q} for o, lot, q in used]
        self.assertEqual(check_plan(dict(snap, lots=snap["lots"] + INCOMING), plan), [])
        self.assertIn(("early", "fresh", 2), used)

    def test_an_isolated_sum_overstates_the_group(self):
        self.assertEqual(isolated_sum(snapshot(), INCOMING, ["g1", "g2"]), 2)
        self.assertEqual(len(protected_joint(snapshot(), INCOMING)[1] & {"g1", "g2"}), 1)

    def test_group_claims_are_checked_against_the_joint_pass(self):
        snap = snapshot()
        self.assertEqual(check_group(snap, INCOMING, ["g1", "g2"], ["g1"]), [])
        summed = check_group(snap, INCOMING, ["g1", "g2"], ["g1", "g2"])
        self.assertTrue(any("claimed but the joint pass does not complete" in p for p in summed), summed)
        missing = check_group(snap, INCOMING, ["g1", "g2"], [])
        self.assertTrue(any("not claimed" in p for p in missing), missing)
        stranger = check_group(snap, INCOMING, ["g1", "ghost"], ["g1"])
        self.assertTrue(any("outside the snapshot" in p for p in stranger), stranger)
        protected = check_group(snap, INCOMING, ["early", "g1"], ["g1"])
        self.assertTrue(any("protected basket of the group lost its units" in p for p in protected), protected)

    def test_the_unconstrained_reference_can_move_lots_of_complete_baskets(self):
        # A short incoming lot fits "early" (ships 12/12, needs expiry after 02/01) only if it arrives in time.
        snap = snapshot()
        short = [{"id": "in-short", "sku": "A", "quantity": 2, "available_on": "2026-12-11", "expires_on": "2027-01-05"}]
        protected, joint, _ = protected_joint(snap, short)
        reference = unconstrained(snap, short)
        # Protected: "early" keeps the fresh lot; the short lot cannot serve g1 (needs expiry after 10/01).
        self.assertEqual(joint, {"early"})
        # Reference: "early" takes the short lot, freeing the fresh lot for g1. More baskets, but by repicking.
        self.assertEqual(reference, {"early", "g1"})
        self.assertTrue(protected <= reference)


if __name__ == "__main__":
    unittest.main()
