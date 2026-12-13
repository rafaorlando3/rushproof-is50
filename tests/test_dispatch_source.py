"""Origin check of the dispatch query (contract v1). Synthetic SQLite tests always run; the official replay runs
when IS50_DATASET (organizer CSV folder) and IS50_EXPECTED (qa/expected.json) are set. CSV is read only here."""
import csv
import inspect
import json
import os
import sqlite3
import unittest
from decimal import Decimal
from pathlib import Path
from unittest import mock

from scripts import dispatch_reference as dr
from rushproof import dispatch_source as S
from rushproof.dispatch_check import build_dispatch

WH, AS_OF, SKU = S.PINNED_SCOPE[0], S.PINNED_SCOPE[1], "PART001"
COLUMNS = {  # same columns as scripts.load_crunchco.supply_datasets
    "PurchaseOrder": "uid,sourceOrderId,supplierId,orderStatus,orderPlacedDate,shipToLocationId,requestedShipDate,requestedDeliveryDate",
    "PurchaseOrderLine": "uid,purchaseOrderId,lineNumber,productId,quantity,unitOfMeasure,status",
    "SupplyShipment": "uid,supplierId,status,originLocationId,destinationLocationId,actualShipDate,estimatedTimeOfArrival,deliveredDateTime,committedTimeOfArrival",
    "SupplyShipmentLine": "uid,supplyShipmentId,lineNumber,purchaseOrderLineId,purchaseOrderId,purchaseOrderLineNumber,productId,quantityShipped,unitOfMeasure",
}


class Sql:
    def __init__(self, datasets):
        self.db = sqlite3.connect(":memory:")
        unittest.addModuleCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.execute("ATTACH ':memory:' AS SC_Data")
        for table, fields, rows in datasets:
            self.db.execute(f"CREATE TABLE SC_Data.{table} ({fields})")
            self.db.executemany(f"INSERT INTO SC_Data.{table} VALUES ({','.join('?' * len(fields.split(',')))})", rows)
        self.calls = 0

    def query(self, sql, parameters):
        self.calls += 1
        return [{k.upper(): v for k, v in dict(r).items()} for r in self.db.execute(sql, parameters)]


class Twice:
    def __init__(self, inner, which):
        self.inner, self.which, self.n = inner, which, 0

    def query(self, sql, parameters):
        rows, self.n = self.inner.query(sql, parameters), self.n + 1
        return rows + rows[:1] if self.n == self.which else rows


def synthetic():
    t = "2026-12-01 00:00:00"
    return [
        ("PurchaseOrder", COLUMNS["PurchaseOrder"], [
            ("A", "A", "S1", "Open", t, WH, t, "2026-12-10 00:00:00"),
            ("B", "B", "S2", "Open", t, WH, t, "2026-12-11 00:00:00")]),
        ("PurchaseOrderLine", COLUMNS["PurchaseOrderLine"], [
            ("A-10", "A", 10, SKU, 440, "Each", "Active"), ("B-10", "B", 10, "PART014", 210, "Each", "Active")]),
        ("SupplyShipment", COLUMNS["SupplyShipment"], [
            ("SH", "S1", "Shipped", "S1", WH, t, "2026-12-08 09:00:00", None, "2026-12-09 09:00:00")]),
        ("SupplyShipmentLine", COLUMNS["SupplyShipmentLine"], [("SH-10", "SH", 10, "A-10", "A", 10, SKU, 440, "Each")]),
    ]


NAMES = {"S1": "Cocoa", "S2": "Hollow"}


def pins_for(client):
    """Digests of a clean synthetic source, computed through the module's own projection."""
    rec = S._Recorder(client)
    build_dispatch(rec, WH, AS_OF, SKU, NAMES)
    sets = S.projections(rec.calls, WH, AS_OF)
    sets["names"] = S.project_names(NAMES)
    return {k: (S.digest(v), len(v)) for k, v in sets.items()}


class TestDispatchSourceSynthetic(unittest.TestCase):
    def setUp(self):
        self.pins = mock.patch.dict(S.PINS, pins_for(Sql(synthetic())))
        self.pins.start()
        self.addCleanup(self.pins.stop)

    def test_units_must_match_the_reference(self):
        for table in ("PurchaseOrderLine", "SupplyShipmentLine"):
            client = Sql(synthetic())
            client.db.execute(f"UPDATE SC_Data.{table} SET unitOfMeasure = 'CASE'")
            with self.subTest(table), self.assertRaisesRegex(ValueError, "quantity unit"):
                S.checked_dispatch(client, WH, AS_OF, SKU, NAMES)

    def test_missing_header_cannot_hide_behind_unchanged_values(self):
        client = Sql(synthetic())
        def query(sql, parameters):
            for row in client.query(sql, parameters):
                row.pop("SHIPMENT_UID", None)
                yield row
        with self.assertRaisesRegex(ValueError, "shipment header"):
            S.checked_dispatch(mock.Mock(query=query), WH, AS_OF, SKU, NAMES)

    def test_single_pass_iterator(self):
        client = Sql(synthetic())
        proxy = mock.Mock(query=lambda sql, parameters: iter(client.query(sql, parameters)))
        self.assertEqual(S.checked_dispatch(proxy, WH, AS_OF, SKU, NAMES),
                         build_dispatch(Sql(synthetic()), WH, AS_OF, SKU, NAMES))
        self.assertEqual(client.calls, 2)

    def test_clean_source_passes_without_extra_queries(self):
        client = Sql(synthetic())
        result = S.checked_dispatch(client, WH, AS_OF, SKU, NAMES)
        self.assertEqual(result, build_dispatch(Sql(synthetic()), WH, AS_OF, SKU, NAMES))
        self.assertEqual(client.calls, 2)
        self.assertEqual([o["po"] for o in result["unlinked"]], ["B"])
        self.assertEqual([o["po"] for o in result["trace"]], ["A"])

    def test_corrupted_source_is_not_reported_as_missing_link(self):
        # The shipment line was deleted at the source: counts and rows agree, so build_dispatch alone calls A unlinked.
        client = Sql(synthetic())
        client.db.execute("DELETE FROM SC_Data.SupplyShipmentLine WHERE uid = 'SH-10'")
        self.assertIn("A", [o["po"] for o in build_dispatch(client, WH, AS_OF, SKU, NAMES)["unlinked"]])
        with self.assertRaisesRegex(ValueError, "legs differ"):
            S.checked_dispatch(client, WH, AS_OF, SKU, NAMES)

    def test_each_field_change_is_detected(self):
        changes = {
            "orders": "UPDATE SC_Data.PurchaseOrderLine SET quantity = 441 WHERE uid = 'A-10'",
            "legs": "UPDATE SC_Data.SupplyShipment SET estimatedTimeOfArrival = '2026-12-07 09:00:00'",
        }
        for name, sql in changes.items():
            with self.subTest(name):
                client = Sql(synthetic())
                client.db.execute(sql)
                with self.assertRaisesRegex(ValueError, f"{name} differ"):
                    S.checked_dispatch(client, WH, AS_OF, SKU, NAMES)
        with self.assertRaisesRegex(ValueError, "names differ"):
            S.checked_dispatch(Sql(synthetic()), WH, AS_OF, SKU, {**NAMES, "S2": "Other"})

    def test_duplicates_are_rejected_even_when_identical(self):
        for which in (1, 2):
            with self.subTest(which):
                with self.assertRaisesRegex(ValueError, "duplicated"):
                    S.checked_dispatch(Twice(Sql(synthetic()), which), WH, AS_OF, SKU, NAMES)

    def test_unpinned_scope_and_no_caller_digest(self):
        with self.assertRaisesRegex(ValueError, "no pinned source"):
            S.checked_dispatch(Sql(synthetic()), WH, "2026-12-10", SKU, NAMES)
        self.assertEqual(list(inspect.signature(S.checked_dispatch).parameters), ["client", "warehouse", "as_of", "sku", "names"])


class TestNormalization(unittest.TestCase):
    def test_dates(self):
        self.assertEqual(S._stamp("2026-12-11", "d"), "2026-12-11 00:00:00")
        self.assertEqual(S._stamp("2026-12-11 09:00:00", "d"), "2026-12-11 09:00:00")
        self.assertIsNone(S._stamp("", "d", optional=True))
        for bad in ("2026-12-11T09:00:00", "2026-12-11 09:00:00.5", "2026-12-11 09:00", "11/12/2026", "2026-02-30", 20261211):
            with self.subTest(bad), self.assertRaises(ValueError):
                S._stamp(bad, "d")
        with self.assertRaises(ValueError):
            S._stamp("", "d")

    def test_quantities(self):
        self.assertEqual([S._whole(v, "q") for v in (0, 440, "440", Decimal("440"))], [0, 440, 440, 440])
        for bad in (True, 440.0, "440.0", " 440", "+440", "0440", "-1", -1, Decimal("1.5"), Decimal("NaN"), None):
            with self.subTest(bad), self.assertRaises(ValueError):
                S._whole(bad, "q")


@unittest.skipUnless(os.environ.get("IS50_DATASET") and os.environ.get("IS50_EXPECTED"), "set IS50_DATASET and IS50_EXPECTED")
class TestDispatchSourceOfficial(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = Path(os.environ["IS50_DATASET"])
        cls.reference = dr.reference(cls.folder)
        with (cls.folder / "suppliers.csv").open(encoding="utf-8-sig", newline="") as handle:
            cls.names = {r["ID"]: r["Name"] for r in csv.DictReader(handle)}
        with open(os.environ["IS50_EXPECTED"], encoding="utf-8") as handle:
            cls.expected = json.load(handle)

    def client(self):
        from scripts.load_crunchco import supply_datasets
        return Sql(supply_datasets(self.folder))

    def test_official_replay_matches_pins_and_contract(self):
        client = self.client()
        self.assertEqual(S.checked_dispatch(client, WH, AS_OF, SKU, self.names), self.expected)
        self.assertEqual(client.calls, 2)

    def test_pins_match_an_independent_csv_projection(self):
        self.assertEqual(self.reference, {k: v[0] for k, v in S.PINS.items()})

    def test_official_source_corruption_is_rejected(self):
        corruptions = {
            "shipment line of 2f68421d deleted": "DELETE FROM SC_Data.SupplyShipmentLine WHERE supplyShipmentId = 'd9882c88-e199-4d8b-a7c6-42243814230c'",
            "ETA of cbe56f78 moved": "UPDATE SC_Data.SupplyShipment SET estimatedTimeOfArrival = '2026-12-12 09:00:00' WHERE uid = 'cbe56f78-404e-4c9c-9dae-1df0fc329629'",
            "PART001 quantity of 2f68421d changed": "UPDATE SC_Data.PurchaseOrderLine SET quantity = quantity + 1 WHERE purchaseOrderId = '2f68421d-1b40-48d9-ad24-8b4606521a6e' AND productId = 'PART001'",
        }
        for name, sql in corruptions.items():
            with self.subTest(name):
                client = self.client()
                client.db.execute(sql)
                plain = build_dispatch(client, WH, AS_OF, SKU, self.names)
                self.assertNotEqual(plain, self.expected)   # unchecked: a different answer, no error
                with self.assertRaisesRegex(ValueError, "Origin"):
                    S.checked_dispatch(self.client_with(sql), WH, AS_OF, SKU, self.names)

    def client_with(self, sql):
        client = self.client()
        client.db.execute(sql)
        return client


if __name__ == "__main__":
    unittest.main()
