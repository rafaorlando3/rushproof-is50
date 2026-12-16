"""Item 8 replay: every open basket, one decision, verified basket by basket (Claude, IS50 Monday panel).

This is a REPLAY, not a native run. It needs two inputs that are not stored in the repository:

* ``IS50_NATIVE_SNAPSHOT``: the stock snapshot captured from SCO (``stock.json``);
* ``IS50_DATASET``: the folder of official source CSVs the SCO instance was loaded from.

The announced lines are read with the production reader (``read_monday_inputs``) through a client that
answers its two SQL statements from the CSVs with the same join predicates (shipment line, shipment,
purchase order with the same supplier, purchase order line with the same order and product, status
'Shipped', destination warehouse). That replays the reader, not SCO itself: whether SCO accepts the same
lines is checked only by a run against a clean native install.

For every basket the production engine (``build_monday``) and the independent decision report
(``scripts.monday_decisions``, protected joint allocation from ``rushproof.group_oracle`` checked by
``rushproof.oracle.check_plan``) must give the same decision. Nothing is written to SCO or to the inputs.
"""

from __future__ import annotations

import copy
import csv
import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path

from rushproof.monday import _accept_lines, _day, build_monday
from rushproof.monday_oracle import check
from scripts.build_supplier_coverage import read_monday_inputs
from scripts.monday_decisions import INPUT_FILES, incoming_lots, main, run
from scripts.supplier_inputs import _load_inbound_via_sqlite

SNAPSHOT = os.environ.get("IS50_NATIVE_SNAPSHOT", "")
DATASET = os.environ.get("IS50_DATASET", "")
WAREHOUSE = "LOC-WARE-001"
CSV_FILES = ("supplyShipments.csv", "supplyShipmentLines.csv", "purchaseOrders.csv", "purchaseOrderLines.csv")
# The capture used for the Monday panel on 02/12/2026 (as_of 2026-12-11).
KNOWN_CAPTURE = "9109d3faf87e240234c7a2175e506ca462e2175caebddc42f3d898e3ef249a8c"


def _missing_inputs():
    if not SNAPSHOT or not DATASET:
        return "set IS50_NATIVE_SNAPSHOT and IS50_DATASET to replay the full list (inputs are not in the repository)"
    if not Path(SNAPSHOT).is_file():
        return f"IS50_NATIVE_SNAPSHOT is not a file: {SNAPSHOT}"
    absent = [name for name in CSV_FILES if not (Path(DATASET) / name).is_file()]
    if absent:
        return f"IS50_DATASET lacks {', '.join(absent)}"
    return None


def _sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class CsvReplayClient:
    """Answers the reader's two SQL statements from the official CSVs, with the same predicates."""

    def __init__(self, dataset):
        def read(name):
            with (Path(dataset) / name).open(encoding="utf-8-sig", newline="") as source:
                return list(csv.DictReader(source))

        self.shipments = {row["ID"]: row for row in read("supplyShipments.csv")}
        self.lines = read("supplyShipmentLines.csv")
        self.orders = {row["ID"]: row for row in read("purchaseOrders.csv")}
        self.order_lines = {row["ID"]: row for row in read("purchaseOrderLines.csv")}
        self.queries = []

    def query(self, sql, parameters):
        self.queries.append(sql)
        if "SC_Data.SupplyShipmentLine" in sql:
            (warehouse,) = parameters
            rows = []
            for line in self.lines:
                shipment = self.shipments.get(line["ShipmentId"])
                order = self.orders.get(line["OrderId"])
                order_line = self.order_lines.get(line["OrderLineId"])
                if not (shipment and order and order_line):
                    continue
                if (shipment["DestinationId"] != warehouse or shipment["Status"] != "Shipped"
                        or order["SupplierId"] != shipment["SupplierId"]
                        or order_line["OrderId"] != order["ID"] or order_line["ProductId"] != line["ProductId"]):
                    continue
                rows.append({"SHIPMENT_LINE_ID": line["ID"], "PURCHASE_ORDER_LINE_ID": order_line["ID"],
                             "SHIPMENT_ID": shipment["ID"], "PURCHASE_ORDER_ID": order["ID"],
                             "SUPPLIER_ID": shipment["SupplierId"], "STATUS": shipment["Status"],
                             "SKU": line["ProductId"], "WAREHOUSE_ID": warehouse, "ETA": shipment["ETA"],
                             "QUANTITY": line["Quantity"], "SHIPMENT_UOM": line["UoM"],
                             "PURCHASE_UOM": order_line["UoM"]})
            return rows
        if "SC_Data.SupplyShipment" in sql:
            (warehouse,) = parameters
            return [{"ID": row["ID"], "SUPPLIER_ID": row["SupplierId"], "STATUS": row["Status"], "ETA": row["ETA"],
                     "DELIVERED_ON": row["DeliveryDate"], "COMMITTED_ON": row["CommittedDeliveryDate"]}
                    for row in self.shipments.values() if row["DestinationId"] == warehouse]
        raise AssertionError("unexpected query: " + sql[:80])


@unittest.skipIf(_missing_inputs(), _missing_inputs() or "")
class FullListReplayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.snapshot_bytes = Path(SNAPSHOT).read_bytes()
        cls.csv_hashes = {name: _sha(Path(DATASET) / name) for name in CSV_FILES}
        cls.snapshot = json.loads(cls.snapshot_bytes)
        cls.pristine = copy.deepcopy(cls.snapshot)
        cls.client = CsvReplayClient(DATASET)
        cls.inputs = read_monday_inputs(cls.client, WAREHOUSE, cls.snapshot["as_of"])
        cls.forecast = build_monday(cls.snapshot, **cls.inputs)
        cls.life = cls.forecast["assumed_life_days"]
        cls.report = run(cls.snapshot, DATASET, cls.life)
        cls.decision = {row["order_id"]: row["decision"] for row in cls.report["decisions"]}

    def test_every_open_basket_has_exactly_one_decision(self):
        ids = [order["id"] for order in self.snapshot["orders"]]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(len(self.report["decisions"]), len(ids))
        self.assertEqual(set(self.decision), set(ids))
        self.assertEqual(set(self.decision.values()) - {"complete_today", "conditional", "held"}, set())
        self.assertEqual(sum(self.report["counts"].values()), len(ids))

    def test_engine_and_oracle_agree_basket_by_basket(self):
        today = {oid for oid, d in self.decision.items() if d == "complete_today"}
        conditional = {oid for oid, d in self.decision.items() if d == "conditional"}
        held = {oid for oid, d in self.decision.items() if d == "held"}
        self.assertEqual(today, set(self.forecast["reality"]["protected_order_ids"]))
        self.assertEqual(conditional, set(self.forecast["projection"]["recovered_order_ids"]))
        self.assertEqual(held, set(self.decision) - today - conditional)
        waterfall = self.forecast["waterfall"]
        self.assertEqual((waterfall["served_today"], waterfall["recoverable_inbound"], waterfall["net_on_time"]),
                         (len(today), len(conditional), len(today) + len(conditional)))

    def test_every_open_basket_has_an_engine_cause(self):
        causes = {row["order_id"]: row["cause"] for row in self.forecast["customers_at_risk"]}
        open_ids = {oid for oid, d in self.decision.items() if d != "complete_today"}
        self.assertEqual(set(causes), open_ids)
        self.assertEqual(set(causes.values()) - {"no_stock", "expiry", "late_inbound", "competition"}, set())

    def test_both_plans_pass_the_independent_checkers(self):
        self.assertEqual(self.report["violations"], {"today": [], "hypothesis": []})
        self.assertTrue(self.report["protected_equals_today"])
        self.assertEqual(self.report["served_today_but_not_in_hypothesis"], [])
        self.assertEqual(check(self.forecast, self.snapshot), [])
        self.assertEqual(self.report["min_life_all_baskets"], self.forecast["min_life_all_baskets"])

    def test_announced_lines_match_the_reader_line_by_line(self):
        as_of_date = _day(self.snapshot["as_of"], "as_of")
        accepted, identity = _accept_lines(self.inputs["inbound"], as_of_date)
        engine = {line["shipment_line_id"]: (line["sku"], line["quantity"], line["eta"].isoformat()) for line in accepted}
        script = {lot["id"].removeprefix("incoming-"): (lot["sku"], lot["quantity"], lot["available_on"])
                  for lot in incoming_lots(DATASET, as_of_date, self.life)}
        self.assertEqual(identity["accepted_lines"], len(engine))
        self.assertEqual(engine, script, "the decision script and the production reader must see the same lines")
        self.assertTrue(any("SC_Data.SupplyShipmentLine" in sql for sql in self.client.queries))

        # Offline SQLite replay of the production 4-CSV SQL join (not a live SCO execution).
        sqlite_inbound = _load_inbound_via_sqlite(Path(DATASET), self.snapshot["as_of"], {})
        self.assertEqual(len(sqlite_inbound), len(self.inputs["inbound"]))
        replay_by_id = {row["shipment_line_id"]: row for row in self.inputs["inbound"]}
        sqlite_by_id = {row["shipment_line_id"]: row for row in sqlite_inbound}
        self.assertEqual(len(sqlite_by_id), len(sqlite_inbound))
        self.assertEqual(set(sqlite_by_id), set(replay_by_id))
        for line_id, row in sqlite_by_id.items():
            self.assertEqual(row, replay_by_id[line_id], f"SQLite 4-CSV mismatch for line {line_id}")
        sqlite_accepted, sqlite_identity = _accept_lines(sqlite_inbound, as_of_date)
        sqlite_map = {
            line["shipment_line_id"]: (line["sku"], line["quantity"], line["eta"].isoformat())
            for line in sqlite_accepted
        }
        self.assertEqual(sqlite_identity, identity)
        self.assertEqual(sqlite_map, script, "SQLite 4-CSV production SQL must match the 2-CSV decision script line by line")

    def test_inputs_are_not_changed(self):
        self.assertEqual(self.snapshot, self.pristine)
        self.assertEqual(Path(SNAPSHOT).read_bytes(), self.snapshot_bytes)
        self.assertEqual({name: _sha(Path(DATASET) / name) for name in CSV_FILES}, self.csv_hashes)

    def test_the_report_hash_is_reproducible(self):
        with tempfile.TemporaryDirectory() as tmp:
            hashes = []
            for name in ("a.json", "b.json"):
                out = Path(tmp) / name
                self.assertEqual(main([SNAPSHOT, DATASET, str(out), "--life", str(self.life)]), 0)
                body = json.loads(out.read_text())
                self.assertEqual(body["mode"], "simulation")
                self.assertEqual(body["inputs"]["snapshot_sha256"], _sha(SNAPSHOT))
                self.assertEqual({k: body["inputs"][k] for k in INPUT_FILES}, {k: self.csv_hashes[k] for k in INPUT_FILES})
                hashes.append(body["report_sha256"])
        self.assertEqual(hashes[0], hashes[1])

    def test_known_capture_figures(self):
        if _sha(SNAPSHOT) != KNOWN_CAPTURE:
            self.skipTest("figures are pinned only for the 02/12 capture; other snapshots get the checks above")
        self.assertEqual(self.life, 60)
        self.assertEqual(len(self.inputs["inbound"]), 93)
        self.assertEqual(len(self.inputs["history"]), 1667)
        self.assertEqual(self.report["counts"], {"complete_today": 95, "conditional": 271, "held": 23})
        self.assertEqual(self.report["min_life_all_baskets"], 66)
        self.assertTrue(self.report["all_baskets_for_every_longer_life"])


if __name__ == "__main__":
    unittest.main()
