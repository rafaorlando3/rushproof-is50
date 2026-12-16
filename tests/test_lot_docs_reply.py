import unittest
from datetime import date, timedelta

from rushproof.lot_docs import validate_reply

QUERY_13 = {
    "sku": "PART004",
    "warehouse": "LOC-WARE-001",
    "as_of": "2026-12-11",
    "ship_by": "2026-12-13",
}
QUERY_14 = dict(QUERY_13, ship_by="2026-12-14")
FIRST_LOT = "7c6c1fec"
EXPIRES = "2027-01-04"


def cutoff(ship_by):
    return (date.fromisoformat(ship_by) + timedelta(days=21)).isoformat()


def eligible(query, quantity=3):
    return {
        "sku": query["sku"],
        "warehouse": query["warehouse"],
        "as_of": query["as_of"],
        "ship_by": query["ship_by"],
        "cutoff_exclusive": cutoff(query["ship_by"]),
        "status": "eligible",
        "lot_id": FIRST_LOT,
        "expires_on": EXPIRES,
        "quantity": quantity,
    }


def none_found(query):
    return {
        "sku": query["sku"],
        "warehouse": query["warehouse"],
        "as_of": query["as_of"],
        "ship_by": query["ship_by"],
        "cutoff_exclusive": cutoff(query["ship_by"]),
        "status": "no_eligible_lot",
        "lot_id": None,
        "expires_on": None,
        "quantity": None,
    }


class LotDocsReplyTests(unittest.TestCase):
    def test_first_lot_is_eligible_only_above_21_days(self):
        self.assertEqual(cutoff("2026-12-13"), "2027-01-03")
        self.assertEqual(cutoff("2026-12-14"), "2027-01-04")
        self.assertIsNone(validate_reply(QUERY_13, eligible(QUERY_13)))
        self.assertIsNone(validate_reply(QUERY_14, none_found(QUERY_14)))

    def test_limit_21_rejects_the_first_lot_as_eligible(self):
        reply = eligible(QUERY_14)
        with self.assertRaises(ValueError):
            validate_reply(QUERY_14, reply)

    def test_wrong_cutoff_raises(self):
        reply = eligible(QUERY_13)
        reply["cutoff_exclusive"] = "2027-01-04"
        with self.assertRaises(ValueError):
            validate_reply(QUERY_13, reply)

    def test_invalid_date_raises(self):
        reply = eligible(QUERY_13)
        reply["expires_on"] = "2027-02-31"
        with self.assertRaises(ValueError):
            validate_reply(QUERY_13, reply)
        bad_query = dict(QUERY_13, ship_by="2026-12-32")
        with self.assertRaises(ValueError):
            validate_reply(bad_query, eligible(QUERY_13))

    def test_each_cannot_be_fractional(self):
        with self.assertRaises(ValueError):
            validate_reply(QUERY_13, eligible(QUERY_13, 93.5))
        self.assertIsNone(validate_reply(QUERY_13, eligible(QUERY_13, 93.0)))

    def test_boolean_quantity_raises(self):
        reply = eligible(QUERY_13)
        reply["quantity"] = True
        with self.assertRaises(ValueError):
            validate_reply(QUERY_13, reply)

    def test_divergences_raise(self):
        reply = eligible(QUERY_13)
        reply["sku"] = "PART001"
        with self.assertRaises(ValueError):
            validate_reply(QUERY_13, reply)
        reply = none_found(QUERY_14)
        reply["lot_id"] = FIRST_LOT
        with self.assertRaises(ValueError):
            validate_reply(QUERY_14, reply)
        with self.assertRaises(ValueError):
            validate_reply(QUERY_13, {"status": 400})
        with self.assertRaises(ValueError):
            validate_reply(QUERY_13, {"status": 503})


if __name__ == "__main__":
    unittest.main()
