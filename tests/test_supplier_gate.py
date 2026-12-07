"""Independent Grok cases for the supplier evidence gate."""
from copy import deepcopy
import unittest

from rushproof.supplier_gate import rank_shipments

AS_OF = "2026-12-11"
SHIP_BY = "2026-12-20"
SKU = "PART001"
WH = "WH-01"


def _row(**changes):
    return {
        "shipment_id": "SH-1", "purchase_order_id": "PO-1", "supplier_id": "SUP-A",
        "supplier_name": "Acme", "status": "Shipped", "sku": SKU, "warehouse_id": WH,
        "eta": "2026-12-15", "quantity": 10, **changes,
    }


def _rank(*rows):
    return rank_shipments(rows, sku=SKU, ship_by=SHIP_BY, as_of=AS_OF, warehouse_id=WH)


class TestRankShipments(unittest.TestCase):
    def test_shipped_in_window_retains_its_provenance(self):
        self.assertEqual(_rank(_row()), [{
            "shipment_id": "SH-1", "purchase_order_id": "PO-1", "supplier_id": "SUP-A",
            "supplier_name": "Acme", "status": "Shipped", "eta": "2026-12-15",
            "quantity": 10, "shelf_life_verified": False,
        }])

    def test_boundaries_inclusive(self):
        out = _rank(_row(shipment_id="as-of", eta=AS_OF), _row(shipment_id="deadline", eta=SHIP_BY),
                    _row(shipment_id="before", eta="2026-12-10"),
                    _row(shipment_id="after", eta="2026-12-21"))
        self.assertEqual([row["shipment_id"] for row in out], ["as-of", "deadline"])

    def test_wrong_destination_and_ingredient_excluded(self):
        self.assertEqual(_rank(_row(warehouse_id="WH-99"), _row(sku="OTHER")), [])

    def test_bad_status_and_non_positive_qty(self):
        self.assertEqual(_rank(_row(status="Delivered"), _row(status="Pending"),
                               _row(quantity=0), _row(quantity=-5), _row(quantity=True)), [])

    def test_missing_eta_never_imputed(self):
        self.assertEqual(_rank(_row(eta=None), _row(eta="")), [])

    def test_no_mutation_or_phantom_expiration(self):
        row = _row(shelf_life_verified=True)
        original = deepcopy(row)
        self.assertIs(_rank(row)[0]["shelf_life_verified"], False)
        self.assertEqual(row, original)

    def test_empty_and_multiple_suppliers(self):
        self.assertEqual(_rank(), [])
        out = _rank(_row(), _row(shipment_id="SH-2", supplier_id="SUP-B", supplier_name="Beta",
                                 eta="2026-12-16"))
        self.assertEqual([row["supplier_id"] for row in out], ["SUP-A", "SUP-B"])
