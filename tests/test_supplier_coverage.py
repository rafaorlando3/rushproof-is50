"""Coverage assembly keeps dispatch and snapshot dates distinct."""
import unittest

from scripts.build_supplier_coverage import build, pending_by_sku, read_monday_inputs


class ExampleNativeClient:
    def query(self, sql, parameters):
        if "SupplyShipmentLine" in sql:
            return [dict(
                shipment_id="shipment", purchase_order_id="PO", supplier_id="A",
                supplier_name="Acme", status="Shipped", sku="PART001", warehouse_id="WH",
                eta="2026-12-18 09:00:00", quantity="20",
                shipment_uom="Each", purchase_uom="Each",
            )]
        return [dict(
            id="prior", supplier_id="A", supplier_name="Acme", status="Delivered",
            committed_on="2026-12-11 09:00:00", delivered_on="2026-12-11 18:00:00",
        )]


class TestSupplierCoverage(unittest.TestCase):
    def test_promised_dispatch_controls_inbound_window_and_does_not_release(self):
        case = {
            "id": "allocated",
            "lot_query": {"warehouse": "WH", "as_of": "2026-12-11"},
            "certificate": {
                "order_id": "basket", "minimum_shortfall_by_sku": {"PART001": 2},
                "ship_by": "2026-12-20", "expiry_cutoff_exclusive": "2027-01-10",
            },
        }
        value = build(ExampleNativeClient(), {"scenarios": [case]}, "2026-12-11")
        self.assertEqual(value["case"]["ship_by"], "2026-12-20")
        self.assertEqual(value["performance"]["overall"], {"eligible": 1, "on_time": 1, "late": 0})
        self.assertEqual(len(value["shipments"]), 1)
        self.assertFalse(value["case"]["release_allowed"])
        self.assertFalse(value["shipments"][0]["shelf_life_verified"])


class MondayNativeClient:
    def __init__(self):
        first = {
            "shipment_line_id": "line-1", "purchase_order_line_id": "PO-line",
            "shipment_id": "shipment-1", "purchase_order_id": "PO", "supplier_id": "A",
            "status": "Shipped", "sku": "PART001", "warehouse_id": "WH",
            "eta": "2026-12-11 09:00:00", "quantity": "20",
            "shipment_uom": "Each", "purchase_uom": "Each",
        }
        self.inbound = [
            first,
            {**first, "shipment_id": "shipment-2", "shipment_line_id": "line-2"},
            dict(first),
            {**first, "shipment_line_id": "late", "eta": "2026-12-10"},
            {**first, "shipment_line_id": "unknown", "eta": None},
        ]
        delivered = {
            "id": "prior", "supplier_id": "A", "status": "Delivered",
            "eta": "2026-12-09 10:30:00", "delivered_on": "2026-12-11 18:00:00",
            "committed_on": "2026-12-10 09:00:00",
        }
        self.history = [
            delivered,
            {**delivered, "id": "future", "delivered_on": "2026-12-12"},
            {**delivered, "id": "in-transit", "status": "Shipped"},
            {**delivered, "id": "missing-eta", "eta": None},
        ]
        self.queries = []

    def query(self, sql, parameters):
        self.queries.append((sql, parameters))
        return self.inbound if "SupplyShipmentLine" in sql else self.history


class TestMondayNativeInputs(unittest.TestCase):
    def test_keeps_distinct_receipts_and_excludes_unknown_or_future_evidence(self):
        client = MondayNativeClient()
        value = read_monday_inputs(client, "WH", "2026-12-11", {"A": "Acme"})
        lines = value["inbound"]
        self.assertEqual([line["shipment_line_id"] for line in lines], ["line-1", "line-2"])
        self.assertEqual([line["quantity"] for line in lines], [20, 20])
        self.assertEqual([line["supplier_name"] for line in lines], ["Acme", "Acme"])
        self.assertEqual(value["history"], [{
            "shipment_id": "prior", "supplier_id": "A", "eta": "2026-12-09",
            "delivered_on": "2026-12-11", "committed_on": "2026-12-10",
        }])
        self.assertEqual([params for _, params in client.queries], [["WH"], ["WH"]])
        self.assertTrue(all(sql.startswith("SELECT ") for sql, _ in client.queries))

    def test_conflicting_quantities_for_one_native_line_are_rejected(self):
        client = MondayNativeClient()
        client.inbound[2]["quantity"] = "21"
        with self.assertRaisesRegex(ValueError, "conflicting values: line-1"):
            read_monday_inputs(client, "WH", "2026-12-11")

    def test_unit_aliases_do_not_leak_and_normalized_each_is_accepted(self):
        client = MondayNativeClient()
        client.inbound[0]["shipment_uom"] = "  each "
        client.inbound[0]["purchase_uom"] = "EACH"
        grouped = pending_by_sku(client, "WH", {"A": "Acme"})
        for rows in grouped.values():
            for row in rows:
                self.assertNotIn("shipment_uom", row)
                self.assertNotIn("purchase_uom", row)
        value = read_monday_inputs(client, "WH", "2026-12-11", {"A": "Acme"})
        for row in value["inbound"]:
            self.assertNotIn("shipment_uom", row)
            self.assertNotIn("purchase_uom", row)

    def test_invalid_null_missing_or_divergent_units_raise_value_error_without_echo(self):
        missing = object()
        for key in ("shipment_uom", "purchase_uom"):
            for value in ("Case", None, "", "  ", 1, missing):
                with self.subTest(key=key, value=value):
                    client = MondayNativeClient()
                    # Change only the repeated row. Deduplication cannot mask a conflict.
                    row = client.inbound[2]
                    if value is missing:
                        del row[key]
                    else:
                        row[key] = value
                    with self.assertRaisesRegex(ValueError, "unit") as caught:
                        read_monday_inputs(client, "WH", "2026-12-11")
                    self.assertNotIn("Case", str(caught.exception))
                    self.assertEqual(len(client.queries), 1)
