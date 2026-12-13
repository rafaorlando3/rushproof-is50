"""checked_dispatch_many: one read (two queries) and one origin check for several SKUs, same receipts as the unit
checked_dispatch. Synthetic SQLite tests always run; the official replay runs when IS50_DATASET and IS50_EXPECTED
are set (CSV read only by the test)."""
import copy
import os
import sqlite3
import unittest
from pathlib import Path
from unittest import mock

from rushproof import dispatch_source as S
from rushproof.dispatch_check import build_dispatch

WH, AS_OF = S.PINNED_SCOPE
SKUS = ["PART001", "PART011", "PART003"]
NAMES = {"S1": "Cocoa", "S2": "Hollow"}
COLUMNS = {
    "PurchaseOrder": "uid,sourceOrderId,supplierId,orderStatus,orderPlacedDate,shipToLocationId,requestedShipDate,requestedDeliveryDate",
    "PurchaseOrderLine": "uid,purchaseOrderId,lineNumber,productId,quantity,unitOfMeasure,status",
    "SupplyShipment": "uid,supplierId,status,originLocationId,destinationLocationId,actualShipDate,estimatedTimeOfArrival,deliveredDateTime,committedTimeOfArrival",
    "SupplyShipmentLine": "uid,supplyShipmentId,lineNumber,purchaseOrderLineId,purchaseOrderId,purchaseOrderLineNumber,productId,quantityShipped,unitOfMeasure",
}


class Sql:
    def __init__(self, datasets, fail_on=None):
        self.db = sqlite3.connect(":memory:")
        unittest.addModuleCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.execute("ATTACH ':memory:' AS SC_Data")
        for table, fields, rows in datasets:
            self.db.execute(f"CREATE TABLE SC_Data.{table} ({fields})")
            self.db.executemany(f"INSERT INTO SC_Data.{table} VALUES ({','.join('?' * len(fields.split(',')))})", rows)
        self.calls, self.rows, self.fail_on = 0, 0, fail_on

    def query(self, sql, parameters):
        self.calls += 1
        if self.calls == self.fail_on:
            raise ConnectionError("transport closed")
        out = [{k.upper(): v for k, v in dict(r).items()} for r in self.db.execute(sql, parameters)]
        self.rows += len(out)
        return out


def synthetic():
    t = "2026-12-01 00:00:00"
    po = lambda uid, sup, due: (uid, uid, sup, "Open", t, WH, t, due)
    pol = lambda uid, order, n, sku, q: (uid, order, n, sku, q, "Each", "Active")
    ss = lambda uid, sup, eta, status="Shipped", delivered=None: (uid, sup, status, sup, WH, t, eta, delivered, eta)
    ssl = lambda uid, ship, line, order, sku, q: (uid, ship, 10, line, order, 10, sku, q, "Each")
    return [
        ("PurchaseOrder", COLUMNS["PurchaseOrder"], [po("A", "S1", "2026-12-10 00:00:00"), po("B", "S2", "2026-12-11 00:00:00"),
                                                     po("C", "S2", "2026-12-09 00:00:00")]),
        ("PurchaseOrderLine", COLUMNS["PurchaseOrderLine"], [
            pol("A-10", "A", 10, "PART001", 440), pol("A-20", "A", 20, "PART011", 50),
            pol("B-10", "B", 10, "PART014", 210), pol("C-10", "C", 10, "PART003", 30), pol("C-20", "C", 20, "PART001", 9)]),
        ("SupplyShipment", COLUMNS["SupplyShipment"], [ss("SH1", "S1", "2026-12-08 09:00:00"), ss("SH2", "S2", "2026-12-07 09:00:00")]),
        ("SupplyShipmentLine", COLUMNS["SupplyShipmentLine"], [
            ssl("SH1-10", "SH1", "A-10", "A", "PART001", 440), ssl("SH1-20", "SH1", "A-20", "A", "PART011", 50),
            ssl("SH2-10", "SH2", "C-10", "C", "PART003", 30), ssl("SH2-20", "SH2", "C-20", "C", "PART001", 5)]),
    ]


def pins_for(datasets, names):
    rec = S._Recorder(Sql(datasets))
    S.dispatch_check.read_dispatch(rec, WH, AS_OF)
    sets = S.projections(rec.calls, WH, AS_OF)
    sets["names"] = S.project_names(names)
    return {k: (S.digest(v), len(v)) for k, v in sets.items()}


def containers(value, out=None):
    out = [] if out is None else out
    if isinstance(value, (dict, list)):
        out.append(id(value))
        for item in (value.values() if isinstance(value, dict) else value):
            containers(item, out)
    return out


class TestDispatchMany(unittest.TestCase):
    def setUp(self):
        patch = mock.patch.dict(S.PINS, pins_for(synthetic(), NAMES))
        patch.start()
        self.addCleanup(patch.stop)

    def test_same_receipts_in_input_order_with_two_queries(self):
        client = Sql(synthetic())
        many = S.checked_dispatch_many(client, WH, AS_OF, SKUS, NAMES)
        self.assertEqual(client.calls, 2)
        unit_calls = 0
        for sku in SKUS:
            unit = Sql(synthetic())
            self.assertEqual(many[sku], S.checked_dispatch(unit, WH, AS_OF, sku, NAMES))
            self.assertEqual(many[sku], build_dispatch(Sql(synthetic()), WH, AS_OF, sku, NAMES))
            unit_calls += unit.calls
        self.assertEqual(unit_calls, 6)
        self.assertEqual(list(many), SKUS)
        self.assertEqual(list(S.checked_dispatch_many(Sql(synthetic()), WH, AS_OF, tuple(reversed(SKUS)), NAMES)), SKUS[::-1])
        self.assertEqual([o["po"] for o in many["PART001"]["trace"]], ["A"])   # C-20 is partial (5 of 9): not traced
        self.assertEqual([o["po"] for o in many["PART003"]["trace"]], ["C"])
        self.assertEqual([o["po"] for o in many["PART001"]["unlinked"]], ["B"])

    def test_unknown_sku_keeps_the_unit_result(self):
        many = S.checked_dispatch_many(Sql(synthetic()), WH, AS_OF, ["PART999"], NAMES)
        self.assertEqual(many["PART999"], S.checked_dispatch(Sql(synthetic()), WH, AS_OF, "PART999", NAMES))
        self.assertEqual(many["PART999"]["trace"], [])

    def test_invalid_skus_raise_before_any_read(self):
        for bad in ([], (), "PART001", ["PART001", "PART001"], [" PART001"], ["PART001 "], [""], [None], ["PART001", 1],
                    {"PART001"}, iter(["PART001"]), None):
            with self.subTest(bad=repr(bad)):
                client = Sql(synthetic())
                with self.assertRaises(ValueError):
                    S.checked_dispatch_many(client, WH, AS_OF, bad, NAMES)
                self.assertEqual(client.calls, 0)

    def test_receipts_share_no_mutable_object(self):
        many = S.checked_dispatch_many(Sql(synthetic()), WH, AS_OF, SKUS, NAMES)
        seen = [set(containers(receipt)) for receipt in many.values()]
        for i in range(len(seen)):
            for j in range(i + 1, len(seen)):
                self.assertFalse(seen[i] & seen[j])
        before = copy.deepcopy(many)
        many["PART001"]["unlinked"][0]["lines"].clear()
        many["PART001"]["trace"].append("x")
        self.assertEqual(many["PART011"], before["PART011"])
        self.assertEqual(many["PART003"], before["PART003"])

    def test_failures_propagate_without_receipts_and_nothing_is_cached(self):
        for fail_on in (1, 2):
            with self.subTest(fail_on=fail_on), self.assertRaises(ConnectionError):
                S.checked_dispatch_many(Sql(synthetic(), fail_on=fail_on), WH, AS_OF, SKUS, NAMES)
        self.assertTrue(S.checked_dispatch_many(Sql(synthetic()), WH, AS_OF, SKUS, NAMES))
        corrupted = Sql(synthetic())
        corrupted.db.execute("DELETE FROM SC_Data.SupplyShipmentLine WHERE uid = 'SH1-10'")
        with self.assertRaisesRegex(ValueError, "Origin"):
            S.checked_dispatch_many(corrupted, WH, AS_OF, SKUS, NAMES)   # a previous good read is never reused
        with self.assertRaisesRegex(ValueError, "no pinned source"):
            S.checked_dispatch_many(Sql(synthetic()), WH, "2026-12-10", SKUS, NAMES)


@unittest.skipUnless(os.environ.get("IS50_DATASET") and os.environ.get("IS50_EXPECTED"), "set IS50_DATASET and IS50_EXPECTED")
class TestDispatchManyOfficial(unittest.TestCase):
    def test_official_three_skus_equal_unit_receipts(self):
        import csv
        import json
        from scripts.load_crunchco import supply_datasets
        folder = Path(os.environ["IS50_DATASET"])
        with (folder / "suppliers.csv").open(encoding="utf-8-sig", newline="") as handle:
            names = {r["ID"]: r["Name"] for r in csv.DictReader(handle)}
        client = Sql(supply_datasets(folder))
        many = S.checked_dispatch_many(client, WH, AS_OF, SKUS, names)
        self.assertEqual(client.calls, 2)
        unit_calls = 0
        for sku in SKUS:
            unit = Sql(supply_datasets(folder))
            self.assertEqual(many[sku], S.checked_dispatch(unit, WH, AS_OF, sku, names))
            unit_calls += unit.calls
        self.assertEqual(unit_calls, 6)
        with open(os.environ["IS50_EXPECTED"], encoding="utf-8") as handle:
            self.assertEqual(many["PART001"], json.load(handle))


if __name__ == "__main__":
    unittest.main()
