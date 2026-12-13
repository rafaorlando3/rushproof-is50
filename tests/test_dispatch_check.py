"""Dispatch check before buying. The real SQL of rushproof.dispatch_check runs on SQLite in memory (same tables
and columns as SC_Data), so joins, filters and integrity counts are exercised, not mocked. Transport faults are
injected between the database and the function. CSV replay of the official dataset runs when IS50_DATASET and
IS50_EXPECTED are set."""
import csv
import json
import os
import sqlite3
import unittest

from rushproof.dispatch_check import build_dispatch

WH, AS_OF, SKU = "WH", "2026-12-11", "PART001"
NAMES = {"S1": "Acme", "S2": "Beta"}
SCHEMA = {
    "PurchaseOrder": "uid, supplierId, shipToLocationId, requestedDeliveryDate",
    "PurchaseOrderLine": "uid, purchaseOrderId, lineNumber, productId, quantity",
    "SupplyShipment": "uid, supplierId, status, destinationLocationId, estimatedTimeOfArrival, deliveredDateTime",
    "SupplyShipmentLine": "uid, supplyShipmentId, purchaseOrderLineId, purchaseOrderId, productId, quantityShipped",
}


class SqlClient:
    """Executes the module's SQL text unchanged against SQLite, schema SC_Data attached in memory."""

    def __init__(self, tables):
        self.db = sqlite3.connect(":memory:")
        unittest.addModuleCleanup(self.db.close)
        self.db.execute("ATTACH DATABASE ':memory:' AS SC_Data")
        for name, columns in SCHEMA.items():
            self.db.execute(f"CREATE TABLE SC_Data.{name} ({columns})")
            rows = tables.get(name, [])
            if rows:
                marks = ", ".join("?" * len(rows[0]))
                self.db.executemany(f"INSERT INTO SC_Data.{name} VALUES ({marks})", rows)
        for name, column in (("PurchaseOrderLine", "purchaseOrderId"), ("SupplyShipmentLine", "purchaseOrderId"),
                             ("SupplyShipmentLine", "purchaseOrderLineId"), ("PurchaseOrder", "uid"),
                             ("PurchaseOrderLine", "uid"), ("SupplyShipment", "uid")):
            self.db.execute(f"CREATE INDEX SC_Data.ix_{name}_{column} ON {name} ({column})")  # speed only
        for table in ("PurchaseOrderLine", "SupplyShipmentLine"):
            self.db.execute(f"ALTER TABLE SC_Data.{table} ADD COLUMN unitOfMeasure TEXT DEFAULT 'Each'")
        self.queries = []

    def execute(self, sql, *params):
        self.db.execute(sql, params)

    def query(self, sql, parameters):
        self.queries.append((sql, list(parameters)))
        cursor = self.db.execute(sql, list(parameters))
        names = [d[0].upper() for d in cursor.description]
        return [dict(zip(names, row)) for row in cursor.fetchall()]


class Faulty:
    """Wraps a client and alters one answer, like a transport that loses or changes rows."""

    def __init__(self, inner, shipments=False, change=None):
        self.inner, self.shipments, self.change, self.queries = inner, shipments, change, inner.queries

    def query(self, sql, parameters):
        rows = self.inner.query(sql, parameters)
        return self.change(rows) if ("SupplyShipmentLine l" in sql) == self.shipments else rows


def scenario():
    po = lambda uid, sup="S1", due="2026-12-09 00:00:00", wh=WH: (uid, sup, wh, due)
    pol = lambda uid, order, n, sku, q: (uid, order, n, sku, q)
    ss = lambda uid, status="Shipped", eta="2026-12-08 09:00:00", delivered=None, sup="S1", wh=WH: (uid, sup, status, wh, eta, delivered)
    ssl = lambda uid, ship, line, order, sku, q: (uid, ship, line, order, sku, q)
    return {
        "PurchaseOrder": [po("U", "S2", "2026-12-11 00:00:00"), po("T"), po("P"), po("D"), po("F"), po("L"), po("X"), po("O"),
                          po("W"), po("C"), po("N", due="2026-12-12 00:00:00"), po("Z", wh="WH2")],
        "PurchaseOrderLine": [pol("U-10", "U", 10, "PART014", 210), pol("U-20", "U", 20, "PART011", 110),
                              pol("T-10", "T", 10, SKU, 500), pol("T-20", "T", 20, "PART002", 30), pol("P-10", "P", 10, SKU, 100),
                              pol("D-10", "D", 10, SKU, 100), pol("F-10", "F", 10, SKU, 50), pol("L-10", "L", 10, SKU, 80),
                              pol("X-10", "X", 10, SKU, 60), pol("O-10", "O", 10, SKU, 70), pol("W-10", "W", 10, SKU, 90),
                              pol("C-10", "C", 10, SKU, 20), pol("N-10", "N", 10, SKU, 5), pol("Z-10", "Z", 10, SKU, 5)],
        "SupplyShipment": [ss("SH-T0", "Delivered", delivered="2026-12-05 10:00:00"), ss("SH-T1"),
                           ss("SH-T2", "Delivered", delivered="2026-12-11 09:00:00"), ss("SH-P"), ss("SH-D1"), ss("SH-D2"),
                           ss("SH-F", eta="2026-12-11 09:00:00"), ss("SH-L", "Delivered", delivered="2026-12-12 09:00:00"),
                           ss("SH-O"), ss("SH-W", wh="WH2"), ss("SH-C", "Delivered", delivered="2026-12-10 09:00:00")],
        "SupplyShipmentLine": [ssl("T-a", "SH-T0", "T-10", "T", SKU, 60), ssl("T-b", "SH-T1", "T-10", "T", SKU, 440),
                               ssl("T-c", "SH-T2", "T-20", "T", "PART002", 30), ssl("P-a", "SH-P", "P-10", "P", SKU, 40),
                               ssl("D-a", "SH-D1", "D-10", "D", SKU, 50), ssl("D-b", "SH-D2", "D-10", "D", SKU, 50),
                               ssl("F-a", "SH-F", "F-10", "F", SKU, 50), ssl("L-a", "SH-L", "L-10", "L", SKU, 80),
                               ssl("X-a", "SH-X", "X-10", "X", SKU, 60),          # header SH-X does not exist
                               ssl("O-a", "SH-O", None, "O", SKU, 70),            # linked to the order, not to a line
                               ssl("W-a", "SH-W", "W-10", "W", SKU, 90), ssl("C-a", "SH-C", "C-10", "C", SKU, 20)],
    }


EXPECTED = {"as_of": AS_OF, "mode": "simulation", "scope": WH, "sku": SKU,
            "unlinked": [{"po": "U", "supplier": "S2", "name": "Beta", "due": "2026-12-11", "lines": [
                {"sku": "PART014", "missing": 210, "shipment": None, "eta": None},
                {"sku": "PART011", "missing": 110, "shipment": None, "eta": None}]}],
            "trace": [{"po": "T", "supplier": "S1", "name": "Acme", "due": "2026-12-09", "lines": [
                {"sku": SKU, "missing": 440, "shipment": "SH-T1", "eta": "2026-12-08"}]}]}


def run(client):
    return build_dispatch(client, WH, AS_OF, SKU, NAMES)


def drop(predicate):
    return lambda rows: [r for r in rows if not predicate(r)]


class TestDispatchContract(unittest.TestCase):
    def test_contract_runs_the_real_sql_in_two_calls(self):
        client = SqlClient(scenario())
        self.assertEqual(run(client), EXPECTED)
        scope = [WH, "2026-12-12 00:00:00"] * 2
        self.assertEqual([params for _, params in client.queries], [scope, scope + [WH]])

    def test_verified_empty_scope(self):
        result = run(SqlClient({}))
        self.assertEqual(result["unlinked"], [])
        self.assertEqual(result["trace"], [])

    def test_identical_duplicates_from_joins_are_merged(self):
        client = SqlClient(scenario())
        twice = lambda rows: rows + [dict(r) for r in rows]
        self.assertEqual(run(Faulty(Faulty(client, False, twice), True, twice)), EXPECTED)

    def test_database_error_is_not_an_empty_list(self):
        class Broken:
            def query(self, sql, parameters):
                raise ConnectionError("transport closed")
        with self.assertRaises(ConnectionError):
            run(Broken())


class TestDispatchIntegrity(unittest.TestCase):
    def assertRejected(self, client, fragment):
        with self.assertRaises(ValueError) as caught:
            run(client)
        self.assertIn(fragment, str(caught.exception))

    def test_shipment_row_lost_in_transport_is_not_an_unlinked_order(self):
        # P has a single shipment line. Without the count check, losing it would list P as "no shipment".
        self.assertRejected(Faulty(SqlClient(scenario()), True, drop(lambda r: r["SHIPMENT_LINE_ID"] == "P-a")), "were read")
        self.assertRejected(Faulty(SqlClient(scenario()), True, drop(lambda r: r["SHIPMENT_LINE_ID"] == "O-a")), "were read")

    def test_broken_order_id_with_intact_line_id_is_rejected(self):
        for wrong in ("BROKEN", "N", None):   # unknown order, an order that is not due, empty
            with self.subTest(wrong):
                client = SqlClient(scenario())
                client.execute("UPDATE SC_Data.SupplyShipmentLine SET purchaseOrderId = ? WHERE uid = 'P-a'", wrong)
                self.assertRejected(client, "P-a")

    def test_line_id_pointing_elsewhere_is_rejected(self):
        client = SqlClient(scenario())
        client.execute("UPDATE SC_Data.SupplyShipmentLine SET purchaseOrderLineId = 'MISSING' WHERE uid = 'P-a'")
        self.assertRejected(client, "broken link")

    def test_purchase_line_lost_in_transport_is_rejected(self):
        self.assertRejected(Faulty(SqlClient(scenario()), False, drop(lambda r: r["LINE_ID"] == "U-20")), "lines in the database")

    def test_empty_reply_or_omitted_whole_order_is_not_a_verified_scope(self):
        for lose in (lambda rows: [], drop(lambda r: r["PO_ID"] == "U")):
            self.assertRejected(Faulty(SqlClient(scenario()), False, lose), "Incomplete purchase")

    def test_orphan_with_both_references_broken_cannot_create_a_false_unlinked_order(self):
        client = SqlClient(scenario())
        client.execute("UPDATE SC_Data.SupplyShipmentLine SET purchaseOrderId = NULL, "
                       "purchaseOrderLineId = NULL WHERE uid = 'P-a'")
        self.assertRejected(client, "broken link")

    def test_shipment_header_id_divergence(self):
        # Missing header (X-a -> SH-X): still a link, never traced, never "unlinked".
        result = run(SqlClient(scenario()))
        self.assertNotIn("X", [o["po"] for o in result["unlinked"] + result["trace"]])
        # Header returned under another id: rejected.
        swap = lambda rows: [dict(r, SHIPMENT_UID="SH-OTHER") if r["SHIPMENT_LINE_ID"] == "T-b" else r for r in rows]
        self.assertRejected(Faulty(SqlClient(scenario()), True, swap), "header")

    def test_integrity_columns_are_mandatory(self):
        strip = lambda rows: [{k: v for k, v in r.items() if k != "LEGS_BY_ORDER"} for r in rows]
        self.assertRejected(Faulty(SqlClient(scenario()), False, strip), "integrity check cannot run")

    def test_incoherent_rows_raise(self):
        cases = {
            "conflicting duplicate line": ("INSERT INTO SC_Data.PurchaseOrderLine VALUES ('T-99', 'T', 10, 'PART001', 1, 'Each')", ()),
            "supplier mismatch": ("UPDATE SC_Data.SupplyShipment SET supplierId = 'S2' WHERE uid = 'SH-T1'", ()),
            "product mismatch": ("UPDATE SC_Data.SupplyShipmentLine SET productId = 'PART009' WHERE uid = 'T-b'", ()),
            "line of another order": ("UPDATE SC_Data.SupplyShipmentLine SET purchaseOrderLineId = 'P-10' WHERE uid = 'T-b'", ()),
            "delivered without date": ("UPDATE SC_Data.SupplyShipment SET status = 'Delivered' WHERE uid = 'SH-T1'", ()),
            "fractional quantity": ("UPDATE SC_Data.SupplyShipmentLine SET quantityShipped = 1.5 WHERE uid = 'T-b'", ()),
            "duplicate header": ("INSERT INTO SC_Data.SupplyShipment VALUES ('SH-T1', 'S1', 'Shipped', 'WH', '2026-12-09 09:00:00', NULL)", ()),
        }
        for name, (sql, params) in cases.items():
            with self.subTest(name):
                client = SqlClient(scenario())
                client.execute(sql, *params)
                with self.assertRaises(ValueError):
                    run(client)


def CsvClient(folder):
    """Loads the organizer CSV files into the same SQLite tables (columns as scripts/load_crunchco.py)."""
    def read(name):
        with open(os.path.join(folder, name + ".csv"), encoding="utf-8-sig", newline="") as handle:
            return list(csv.DictReader(handle))
    stamp = lambda v: (v if " " in v else v + " 00:00:00") if v else None
    return SqlClient({
        "PurchaseOrder": [(r["ID"], r["SupplierId"], r["ShipTo"], stamp(r["RequestedDeliveryDate"])) for r in read("purchaseOrders")],
        "PurchaseOrderLine": [(r["ID"], r["OrderId"], int(r["lineNumber"]), r["ProductId"], int(r["Quantity"])) for r in read("purchaseOrderLines")],
        "SupplyShipment": [(r["ID"], r["SupplierId"], r["Status"], r["DestinationId"], stamp(r["ETA"]), stamp(r["DeliveryDate"]))
                           for r in read("supplyShipments")],
        "SupplyShipmentLine": [(r["ID"], r["ShipmentId"], r["OrderLineId"], r["OrderId"], r["ProductId"], int(r["Quantity"]))
                               for r in read("supplyShipmentLines")],
    })


@unittest.skipUnless(os.environ.get("IS50_DATASET") and os.environ.get("IS50_EXPECTED"), "set IS50_DATASET and IS50_EXPECTED")
class TestDispatchCsvReplay(unittest.TestCase):
    def setUp(self):
        folder = os.environ["IS50_DATASET"]
        with open(os.path.join(folder, "suppliers.csv"), encoding="utf-8-sig", newline="") as handle:
            self.names = {r["ID"]: r["Name"] for r in csv.DictReader(handle)}
        self.client = CsvClient(folder)
        with open(os.environ["IS50_EXPECTED"], encoding="utf-8") as handle:
            self.expected = json.load(handle)

    def test_official_snapshot_matches_expected(self):
        result = build_dispatch(self.client, "LOC-WARE-001", "2026-12-11", "PART001", self.names)
        self.assertEqual(result, self.expected)
        self.assertEqual(len(self.client.queries), 2)

    def test_official_snapshot_rejects_lost_links(self):
        traced = [line["shipment"] for order in self.expected["trace"] for line in order["lines"]]
        for shipment in traced:
            with self.subTest(shipment):
                faulty = Faulty(self.client, True, drop(lambda r: r["SHIPMENT_ID"] == shipment))
                with self.assertRaises(ValueError):
                    build_dispatch(faulty, "LOC-WARE-001", "2026-12-11", "PART001", self.names)
        for order in self.expected["trace"]:
            with self.subTest(order["po"]):
                client = CsvClient(os.environ["IS50_DATASET"])
                client.execute("UPDATE SC_Data.SupplyShipmentLine SET purchaseOrderId = 'BROKEN' WHERE purchaseOrderId = ?", order["po"])
                with self.assertRaises(ValueError):
                    build_dispatch(client, "LOC-WARE-001", "2026-12-11", "PART001", self.names)


if __name__ == "__main__":
    unittest.main()
