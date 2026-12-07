import unittest

from rushproof.frozen_lot import frozen_lot_check
from sco.extract import _native_lot_storage_dates

AS_OF = "2026-12-11"
WAREHOUSE = "LOC-WARE-001"
SKU = "PART001"
QUERY = {"sku": SKU, "warehouse": WAREHOUSE, "as_of": AS_OF}


def lot(lot_id, expires, *, available=AS_OF, quantity=5):
    return {"id": lot_id, "sku": SKU, "quantity": quantity, "available_on": available, "expires_on": expires}


def snapshot(lots, *, min_shelf_life_days=21):
    return {
        "as_of": AS_OF,
        "min_shelf_life_days": min_shelf_life_days,
        "source": {
            "mode": "sco_native", "sco_connected": True,
            "warehouse_filter": WAREHOUSE, "include_confirmed_future_lots": False,
            "native_lot_storage_dates": {lot["id"]: lot["available_on"] for lot in lots},
        },
        "lots": lots,
    }


class FrozenLotCheckTests(unittest.TestCase):
    def test_physical_quantity_earliest_date_and_id(self):
        lots = [
            lot("Z", "2027-01-02", quantity=1), lot("A", "2027-01-02", quantity=7),
            lot("CUTOFF", "2027-01-01"), lot("FUTURE", "2027-01-02", available="2026-12-12"),
            lot("LATER", "2027-01-03"),
        ]
        expected = {
            **QUERY, "ship_by": AS_OF, "cutoff_exclusive": "2027-01-01", "status": "eligible",
            "lot_id": "A", "expires_on": "2027-01-02", "quantity": 7,
        }
        self.assertEqual(frozen_lot_check(snapshot(lots), QUERY), expected)
        self.assertEqual(frozen_lot_check(snapshot(list(reversed(lots))), QUERY), expected)

    def test_no_eligible_lot_matches_native_nulls(self):
        result = frozen_lot_check(snapshot([lot("CUTOFF", "2027-01-01")]), QUERY)
        self.assertEqual(result, {
            **QUERY, "ship_by": AS_OF, "cutoff_exclusive": "2027-01-01", "status": "no_eligible_lot",
            "lot_id": None, "expires_on": None, "quantity": None,
        })

    def test_incomparable_scopes_have_no_frozen_value(self):
        valid = snapshot([])
        self.assertIsNone(frozen_lot_check(valid, {**QUERY, "warehouse": "OTHER"}))
        self.assertIsNone(frozen_lot_check(valid, {**QUERY, "as_of": "2026-12-10"}))
        self.assertIsNone(frozen_lot_check(snapshot([], min_shelf_life_days=14), QUERY))
        del valid["source"]
        self.assertIsNone(frozen_lot_check(valid, QUERY))

    def test_malformed_in_scope_lot_has_no_frozen_value(self):
        valid = lot("OK", "2027-01-15")
        corrupt = lot("BAD", "2027-01-05", available="20261211")
        self.assertIsNone(frozen_lot_check(snapshot([valid, corrupt]), QUERY))
        self.assertEqual(
            frozen_lot_check(snapshot([valid, {**corrupt, "sku": "OTHER"}]), QUERY)["lot_id"], "OK"
        )


    def test_storage_dates_are_distinct_from_planner_dates(self):
        normalized = [lot("AFTER", "2027-01-05"), lot("READY", "2027-01-06")]
        value = snapshot(normalized)
        value["source"]["native_lot_storage_dates"] = {"AFTER": "2026-12-12", "READY": None}
        self.assertEqual(frozen_lot_check(value, QUERY)["lot_id"], "READY")
        del value["source"]["native_lot_storage_dates"]
        self.assertIsNone(frozen_lot_check(value, QUERY))

    def test_raw_scope_rejects_positive_rows_omitted_in_normalization(self):
        normalized = [lot("READY", "2027-01-06")]
        row = {
            "id": "READY", "sku": SKU, "location_id": WAREHOUSE, "quantity": "5.0",
            "storage_date": "2026-12-12 00:00:00", "expires_on": "2027-01-06 00:00:00",
        }
        zero = {**row, "id": "EMPTY", "quantity": "0"}
        fractional = {**row, "id": "PARTIAL", "quantity": "0.5"}
        self.assertEqual(_native_lot_storage_dates([row, zero], normalized, WAREHOUSE), {"READY": "2026-12-12"})
        self.assertIsNone(_native_lot_storage_dates([row, fractional], normalized, WAREHOUSE))
