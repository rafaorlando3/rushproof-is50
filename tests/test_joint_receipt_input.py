"""Validate two hypothetical receipts from distinct, in-transit sources."""
import unittest

from rushproof.receipt_input import ReceiptInputError, joint_receipt_proposals


PRIMARY_LEAD = {"shipment_id": "S1", "purchase_order_id": "P1", "quantity": 117, "shelf_life_verified": False}
CONTEXT = {"as_of": "2026-12-11", "sku": "PART001", "order_id": "O1", "native_lead": PRIMARY_LEAD}
SECOND_LEAD = {"shipment_id": "S2", "purchase_order_id": "P2", "quantity": 120, "shelf_life_verified": False,
               "sku": "PART004", "status": "Shipped"}
REFERENCE = {"quantity": 58, "arrival": "2026-12-11", "expiry": "2027-01-13"}
SECOND = {"quantity": 2, "arrival": "2026-12-13", "expiry": "2027-01-08"}


class JointReceiptInputTests(unittest.TestCase):
    def test_two_lots_remain_hypothetical_and_distinct(self):
        original, revised, secondary = joint_receipt_proposals(
            CONTEXT, SECOND_LEAD, REFERENCE, {"primary_quantity": 59, "secondary": SECOND},
        )
        self.assertEqual(original["lot"]["quantity"], 58)
        self.assertEqual(revised["lot"], {**original["lot"], "quantity": 59})
        self.assertEqual(secondary["lot"], {
            "id": revised["lot"]["id"] + ":second", "sku": "PART004", "quantity": 2,
            "available_on": "2026-12-13", "expires_on": "2027-01-08",
        })
        self.assertTrue(secondary["evidence_ref"].startswith("hypothetical:S2:P2:"))
        self.assertEqual(REFERENCE["quantity"], 58)
        self.assertEqual(SECOND["quantity"], 2)

    def test_reject_out_of_scope_and_unusable_values(self):
        controls = [
            (SECOND_LEAD, {"primary_quantity": qty, "secondary": SECOND})
            for qty in (True, 57, 118)
        ] + [
            (SECOND_LEAD, {"primary_quantity": 59, "secondary": {**SECOND, **change}})
            for change in ({"quantity": 0}, {"quantity": 121}, {"expiry": "2026-12-13"}, {"arrival": "2026-12-10"})
        ] + [
            ({**SECOND_LEAD, **change}, {"primary_quantity": 59, "secondary": SECOND})
            for change in ({"sku": "PART001"}, {"shipment_id": "S1"}, {"status": "Pending"}, {"shelf_life_verified": True})
        ]
        for lead, inputs in controls:
            with self.subTest(lead=lead, inputs=inputs), self.assertRaises(ReceiptInputError):
                joint_receipt_proposals(CONTEXT, lead, REFERENCE, inputs)


if __name__ == "__main__":
    unittest.main()
