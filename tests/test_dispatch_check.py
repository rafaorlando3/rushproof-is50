"""Dispatch check before buying: synthetic contract tests, plus an optional CSV replay of the official dataset.
CSV replay runs only when IS50_DATASET points to the organizer CSV folder and IS50_EXPECTED to qa/expected.json."""
import csv
import json
import os
import unittest

from rushproof.dispatch_check import build_dispatch

WH, AS_OF, SKU = "WH", "2026-12-11", "PART001"
NAMES = {"S1": "Acme", "S2": "Beta"}


class FakeClient:
    def __init__(self, orders, legs):
        self.orders, self.legs, self.queries = orders, legs, []

    def query(self, sql, parameters):
        self.queries.append((sql, list(parameters)))
        return [dict(row) for row in (self.legs if "SupplyShipmentLine" in sql else self.orders)]


def line(po, line_id, number, sku, quantity, supplier="S1", due="2026-12-09 00:00:00", warehouse=WH):
    return dict(PO_ID=po, SUPPLIER_ID=supplier, WAREHOUSE_ID=warehouse, DUE=due, LINE_ID=line_id, LINE_PO_ID=po,
                LINE_NUMBER=number, SKU=sku, QUANTITY=str(quantity))


def leg(leg_id, po, line_id, sku, quantity, shipment="SH", status="Shipped", eta="2026-12-08 09:00:00",
        delivered=None, supplier="S1", warehouse=WH, known=True):
    return dict(SHIPMENT_LINE_ID=leg_id, SHIPMENT_ID=shipment, PO_ID=po, LINE_ID=line_id, SKU=sku, QUANTITY=quantity,
                SHIPMENT_UID=shipment if known else None, SUPPLIER_ID=supplier if known else None,
                STATUS=status if known else None, WAREHOUSE_ID=warehouse if known else None,
                ETA=eta if known else None, DELIVERED_ON=delivered if known else None)


def scenario():
    orders = [
        line("U", "U-10", 10, "PART014", 210, supplier="S2", due="2026-12-11 00:00:00"),
        line("U", "U-20", 20, "PART011", 110, supplier="S2", due="2026-12-11 00:00:00"),
        line("T", "T-10", 10, SKU, 500), line("T", "T-20", 20, "PART002", 30),
        line("P", "P-10", 10, SKU, 100),                     # partial leg: 40 < missing 100
        line("D", "D-10", 10, SKU, 100),                     # split in two legs
        line("F", "F-10", 10, SKU, 50),                      # ETA on the cutoff day, not before
        line("L", "L-10", 10, SKU, 80),                      # delivered after the cutoff does not count
        line("X", "X-10", 10, SKU, 60),                      # unknown shipment header
        line("O", "O-10", 10, SKU, 70),                      # leg linked to the order but not to a line
        line("W", "W-10", 10, SKU, 90),                      # shipped to another warehouse
        line("C", "C-10", 10, SKU, 20),                      # fully delivered by the cutoff
        line("N", "N-10", 10, SKU, 5, due="2026-12-12 00:00:00"),          # not due yet
        line("Z", "Z-10", 10, SKU, 5, warehouse="WH2"),                    # other warehouse
    ]
    legs = [
        leg("T-a", "T", "T-10", SKU, 60, shipment="SH-T0", status="Delivered", delivered="2026-12-05 10:00:00"),
        leg("T-b", "T", "T-10", SKU, 440, shipment="SH-T1"),
        leg("T-c", "T", "T-20", "PART002", 30, shipment="SH-T2", status="Delivered", delivered="2026-12-11 09:00:00"),
        leg("P-a", "P", "P-10", SKU, 40, shipment="SH-P"),
        leg("D-a", "D", "D-10", SKU, 50, shipment="SH-D1"), leg("D-b", "D", "D-10", SKU, 50, shipment="SH-D2"),
        leg("F-a", "F", "F-10", SKU, 50, shipment="SH-F", eta="2026-12-11 09:00:00"),
        leg("L-a", "L", "L-10", SKU, 80, shipment="SH-L", status="Delivered", delivered="2026-12-12 09:00:00"),
        leg("X-a", "X", "X-10", SKU, 60, shipment="SH-X", known=False),
        leg("O-a", "O", None, SKU, 70, shipment="SH-O"),
        leg("W-a", "W", "W-10", SKU, 90, shipment="SH-W", warehouse="WH2"),
        leg("C-a", "C", "C-10", SKU, 20, shipment="SH-C", status="Delivered", delivered="2026-12-10 09:00:00"),
    ]
    return orders, legs


class TestDispatchCheck(unittest.TestCase):
    def test_contract_on_synthetic_rows(self):
        orders, legs = scenario()
        client = FakeClient(orders, legs)
        result = build_dispatch(client, WH, AS_OF, SKU, NAMES)
        self.assertEqual(list(result), ["as_of", "mode", "scope", "sku", "unlinked", "trace"])
        self.assertEqual(result["unlinked"], [{"po": "U", "supplier": "S2", "name": "Beta", "due": "2026-12-11", "lines": [
            {"sku": "PART014", "missing": 210, "shipment": None, "eta": None},
            {"sku": "PART011", "missing": 110, "shipment": None, "eta": None}]}])
        self.assertEqual(result["trace"], [{"po": "T", "supplier": "S1", "name": "Acme", "due": "2026-12-09", "lines": [
            {"sku": SKU, "missing": 440, "shipment": "SH-T1", "eta": "2026-12-08"}]}])
        self.assertEqual(len(client.queries), 2)
        self.assertTrue(all(params == [WH, "2026-12-12 00:00:00"] for _, params in client.queries))

    def test_incoherent_or_ambiguous_rows_raise(self):
        cases = {
            "conflicting duplicate line": lambda o, l: o.append(line("T", "T-10", 10, SKU, 999)),
            "two lines with the same number": lambda o, l: o.append(line("T", "T-99", 10, SKU, 1)),
            "supplier mismatch": lambda o, l: l.append(leg("T-z", "T", "T-10", SKU, 1, supplier="S2")),
            "product mismatch": lambda o, l: l.append(leg("T-z", "T", "T-10", "PART009", 1)),
            "line of another order": lambda o, l: l.append(leg("T-z", "T", "P-10", SKU, 1)),
            "delivered without date": lambda o, l: l.append(leg("T-z", "T", "T-10", SKU, 1, status="Delivered")),
            "fractional quantity": lambda o, l: l.append(leg("T-z", "T", "T-10", SKU, "1.5")),
            "conflicting duplicate leg": lambda o, l: l.append(leg("T-b", "T", "T-10", SKU, 400, shipment="SH-T1")),
            "missing identity": lambda o, l: l.append(leg(" ", "T", "T-10", SKU, 1)),
        }
        for name, mutate in cases.items():
            with self.subTest(name):
                orders, legs = scenario()
                mutate(orders, legs)
                with self.assertRaises(ValueError):
                    build_dispatch(FakeClient(orders, legs), WH, AS_OF, SKU, NAMES)

    def test_identical_duplicates_from_joins_are_merged(self):
        orders, legs = scenario()
        result = build_dispatch(FakeClient(orders + orders[:3], legs + legs[:2]), WH, AS_OF, SKU, NAMES)
        self.assertEqual(result, build_dispatch(FakeClient(orders, legs), WH, AS_OF, SKU, NAMES))


class CsvClient:
    """Replays the two queries on the organizer CSV files (same joins and filters, in Python)."""

    def __init__(self, folder):
        def read(name):
            with open(os.path.join(folder, name + ".csv"), encoding="utf-8-sig", newline="") as handle:
                return list(csv.DictReader(handle))
        self.po, self.pol = read("purchaseOrders"), read("purchaseOrderLines")
        self.ss, self.sl = {r["ID"]: r for r in read("supplyShipments")}, read("supplyShipmentLines")
        self.queries = []

    def query(self, sql, parameters):
        self.queries.append(sql)
        warehouse, before = parameters
        due = {r["ID"]: r for r in self.po if r["ShipTo"] == warehouse and r["RequestedDeliveryDate"] + " 00:00:00" < before}
        if "SupplyShipmentLine" not in sql:
            return [dict(po_id=p["ID"], supplier_id=p["SupplierId"], warehouse_id=p["ShipTo"], due=p["RequestedDeliveryDate"],
                         line_id=l["ID"], line_po_id=l["OrderId"], line_number=l["lineNumber"], sku=l["ProductId"],
                         quantity=l["Quantity"]) for l in self.pol for p in [due.get(l["OrderId"])] if p]
        rows = []
        for l in self.sl:
            if l["OrderId"] not in due:
                continue
            s = self.ss.get(l["ShipmentId"])
            rows.append(dict(shipment_line_id=l["ID"], shipment_id=l["ShipmentId"], po_id=l["OrderId"], line_id=l["OrderLineId"],
                             sku=l["ProductId"], quantity=l["Quantity"], shipment_uid=s and s["ID"], supplier_id=s and s["SupplierId"],
                             status=s and s["Status"], warehouse_id=s and s["DestinationId"], eta=s and (s["ETA"] or None),
                             delivered_on=s and (s["DeliveryDate"] or None)))
        return rows


@unittest.skipUnless(os.environ.get("IS50_DATASET") and os.environ.get("IS50_EXPECTED"), "set IS50_DATASET and IS50_EXPECTED")
class TestDispatchCsvReplay(unittest.TestCase):
    def test_official_snapshot_matches_expected(self):
        folder = os.environ["IS50_DATASET"]
        with open(os.path.join(folder, "suppliers.csv"), encoding="utf-8-sig", newline="") as handle:
            names = {r["ID"]: r["Name"] for r in csv.DictReader(handle)}
        client = CsvClient(folder)
        result = build_dispatch(client, "LOC-WARE-001", "2026-12-11", "PART001", names)
        with open(os.environ["IS50_EXPECTED"], encoding="utf-8") as handle:
            self.assertEqual(result, json.load(handle))
        self.assertEqual(len(client.queries), 2)


if __name__ == "__main__":
    unittest.main()
