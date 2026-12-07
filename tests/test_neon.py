"""Contract and integration tests for Neon's sco/ adapter and operator/ view."""

from __future__ import annotations

import base64
import csv
import http.server
import importlib.util
import json
import operator
import socket
import tempfile
import threading
import unittest
from pathlib import Path
from typing import Any

from sco import (
    AtelierConfig,
    AtelierSQLClient,
    SC_DATA_SCHEMA,
    SCONativeError,
    SCOSchemaError,
    build_sc_data_queries,
    build_snapshot_from_records,
    extract_snapshot_from_csv_dir,
    extract_snapshot_from_sco,
)

REPO_ROOT = Path(__file__).resolve().parent.parent


def _load_operator_render_module():
    spec = importlib.util.spec_from_file_location("operator_render", REPO_ROOT / "operator" / "render.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class _MockAtelierServer:
    """In-process HTTP server simulating IRIS Atelier /action/query for contract tests."""

    def __init__(self, handler_fn):
        self._handler_fn = handler_fn
        self.requests: list[dict[str, Any]] = []
        parent = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length).decode("utf-8")
                body = json.loads(raw) if raw else {}
                parent.requests.append(
                    {
                        "path": self.path,
                        "auth": self.headers.get("Authorization"),
                        "body": body,
                    }
                )
                status, payload = parent._handler_fn(self.path, body)
                encoded = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def log_message(self, fmt: str, *args: Any) -> None:  # pragma: no cover - silence test logs
                return

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self._thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self) -> "_MockAtelierServer":
        self._thread.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        self.server.shutdown()
        self.server.server_close()
        self._thread.join(timeout=2)


class TestStdlibSafety(unittest.TestCase):
    def test_operator_directory_does_not_shadow_stdlib_operator(self) -> None:
        self.assertTrue(hasattr(operator, "itemgetter"))
        self.assertEqual(operator.add(2, 3), 5)
        self.assertFalse((REPO_ROOT / "operator" / "__init__.py").exists())


class TestAtelierClientContract(unittest.TestCase):
    def test_unreachable_sco_raises_honest_error_without_secret_leak(self) -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind(("127.0.0.1", 0))
            unused_port = sock.getsockname()[1]

        secret_pw = "SUPER_SECRET_PASSWORD_999"
        client = AtelierSQLClient(
            AtelierConfig(host="127.0.0.1", port=unused_port, namespace="SC", user="superuser", password=secret_pw, timeout_seconds=1.0)
        )
        with self.assertRaises(SCONativeError) as ctx:
            client.introspect_sc_data_schema()

        self.assertEqual(ctx.exception.code, "SCO_UNREACHABLE")
        self.assertNotIn(secret_pw, str(ctx.exception))
        self.assertNotIn(secret_pw, json.dumps(ctx.exception.to_dict()))

    def test_http_401_and_iris_sql_errors_raise_sco_native_error(self) -> None:
        with _MockAtelierServer(lambda _p, _b: (401, {"error": "unauthorized"})) as srv:
            client = AtelierSQLClient(AtelierConfig(host="127.0.0.1", port=srv.port, namespace="SC"))
            with self.assertRaises(SCONativeError) as ctx:
                client.query("SELECT 1")
            self.assertEqual(ctx.exception.code, "SCO_HTTP_ERROR")
            self.assertEqual(ctx.exception.status_code, 401)

        def sql_err_handler(_p: str, _b: dict[str, Any]):
            return 200, {"status": {"errors": [{"code": 5540, "error": "SQLCODE -30"}], "summary": "Table not found"}, "result": {"content": []}}

        with _MockAtelierServer(sql_err_handler) as srv:
            client = AtelierSQLClient(AtelierConfig(host="127.0.0.1", port=srv.port, namespace="SC"))
            with self.assertRaises(SCONativeError) as ctx:
                client.query("SELECT * FROM SC_Data.Missing")
            self.assertEqual(ctx.exception.code, "SCO_SQL_ERROR")

    def test_build_sc_data_queries_handles_casing_variants_and_missing_tables(self) -> None:
        schema = {
            "ProductInventory": ["uid", "siteLocationId", "productId", "quantity", "expirationDate"],
            "BOM": ["uid", "productId", "itemId", "quantity", "isAlternate"],
            "SalesOrder": ["uid", "orderStatus", "customerID", "committedShipDate", "requestedShipDate"],
            "SalesOrderLine": ["uid", "salesOrderId", "productId", "quantity", "status"],
        }
        queries = build_sc_data_queries(schema, warehouse_id="LOC-WARE-001")
        self.assertEqual(set(queries.keys()), {"ProductInventory", "BOM", "SalesOrder", "SalesOrderLine"})
        inv_sql, inv_params = queries["ProductInventory"]
        self.assertIn(f'FROM {SC_DATA_SCHEMA}."ProductInventory"', inv_sql)
        self.assertIn('"siteLocationId" = ?', inv_sql)
        self.assertEqual(inv_params, ["LOC-WARE-001"])

        with self.assertRaises(SCOSchemaError):
            build_sc_data_queries({"ProductInventory": ["uid", "productId", "quantity"]})


class TestSCONativeExtraction(unittest.TestCase):
    def test_extract_snapshot_from_sco_end_to_end_via_mock_atelier(self) -> None:
        schema_rows = [
            {"TABLE_NAME": "ProductInventory", "COLUMN_NAME": "uid"},
            {"TABLE_NAME": "ProductInventory", "COLUMN_NAME": "siteLocationId"},
            {"TABLE_NAME": "ProductInventory", "COLUMN_NAME": "productId"},
            {"TABLE_NAME": "ProductInventory", "COLUMN_NAME": "quantity"},
            {"TABLE_NAME": "ProductInventory", "COLUMN_NAME": "expirationDate"},
            {"TABLE_NAME": "BOM", "COLUMN_NAME": "uid"},
            {"TABLE_NAME": "BOM", "COLUMN_NAME": "productId"},
            {"TABLE_NAME": "BOM", "COLUMN_NAME": "itemId"},
            {"TABLE_NAME": "BOM", "COLUMN_NAME": "quantity"},
            {"TABLE_NAME": "BOM", "COLUMN_NAME": "isAlternate"},
            {"TABLE_NAME": "SalesOrder", "COLUMN_NAME": "uid"},
            {"TABLE_NAME": "SalesOrder", "COLUMN_NAME": "orderStatus"},
            {"TABLE_NAME": "SalesOrder", "COLUMN_NAME": "committedShipDate"},
            {"TABLE_NAME": "SalesOrderLine", "COLUMN_NAME": "uid"},
            {"TABLE_NAME": "SalesOrderLine", "COLUMN_NAME": "salesOrderId"},
            {"TABLE_NAME": "SalesOrderLine", "COLUMN_NAME": "productId"},
            {"TABLE_NAME": "SalesOrderLine", "COLUMN_NAME": "quantity"},
            {"TABLE_NAME": "SalesOrderLine", "COLUMN_NAME": "status"},
        ]

        def handler(path: str, body: dict[str, Any]):
            sql = body.get("query", "")
            if "INFORMATION_SCHEMA.COLUMNS" in sql:
                return 200, {"status": {"errors": []}, "result": {"content": schema_rows}}
            if 'FROM SC_Data."ProductInventory"' in sql:
                return 200, {
                    "status": {"errors": []},
                    "result": {
                        "content": [
                            {"id": "LOT-2", "location_id": "LOC-WARE-001", "sku": "PART001", "quantity": 12, "expires_on": "2027-02-15 00:00:00"},
                            {"id": "LOT-1", "location_id": "LOC-WARE-001", "sku": "PART002", "quantity": 8, "expires_on": "2027-01-20"},
                            {"id": "LOT-UNDATED", "location_id": "LOC-WARE-001", "sku": "PART001", "quantity": 50, "expires_on": ""},
                        ]
                    },
                }
            if 'FROM SC_Data."BOM"' in sql:
                return 200, {
                    "status": {"errors": []},
                    "result": {
                        "content": [
                            {"id": "BOM-1", "product_id": "PROD001", "item_id": "PART001", "quantity": 2, "is_alternate": 0},
                            {"id": "BOM-2", "product_id": "PROD001", "item_id": "PART002", "quantity": 1, "is_alternate": 0},
                            {"id": "BOM-ALT", "product_id": "PROD001", "item_id": "PART999", "quantity": 1, "is_alternate": 1},
                        ]
                    },
                }
            if 'FROM SC_Data."SalesOrder"' in sql:
                return 200, {
                    "status": {"errors": []},
                    "result": {
                        "content": [
                            {"id": "SO-2", "status": "Open", "committed_ship_date": "2026-12-20"},
                            {"id": "SO-1", "status": "Open", "committed_ship_date": "2026-12-15"},
                            {"id": "SO-PAST", "status": "Open", "committed_ship_date": "2026-12-01"},
                            {"id": "SO-CLOSED", "status": "Shipped", "committed_ship_date": "2026-12-18"},
                        ]
                    },
                }
            if 'FROM SC_Data."SalesOrderLine"' in sql:
                return 200, {
                    "status": {"errors": []},
                    "result": {
                        "content": [
                            {"id": "L1", "order_id": "SO-1", "product_id": "PROD001", "quantity": 2, "status": "Active"},
                            {"id": "L2", "order_id": "SO-1", "product_id": "PROD001", "quantity": 1, "status": "Active"},
                            {"id": "L3", "order_id": "SO-2", "product_id": "PROD001", "quantity": 1, "status": "Active"},
                        ]
                    },
                }
            raise AssertionError(f"Unexpected SQL: {sql}")

        with _MockAtelierServer(handler) as srv:
            client = AtelierSQLClient(
                AtelierConfig(host="127.0.0.1", port=srv.port, namespace="SC", user="superuser", password="SYS")
            )
            snapshot, source = extract_snapshot_from_sco(
                client,
                as_of="2026-12-11",
                risk_through="2027-01-31",
                min_shelf_life_days=21,
                warehouse_id="LOC-WARE-001",
            )

            expected_auth = "Basic " + base64.b64encode(b"superuser:SYS").decode("ascii")
            self.assertEqual(srv.requests[0]["path"], "/api/atelier/v1/SC/action/query")
            self.assertEqual(srv.requests[0]["auth"], expected_auth)

        # Contract check: exact top-level fields and aggregated BOM demand
        self.assertEqual(snapshot["as_of"], "2026-12-11")
        self.assertEqual(snapshot["risk_through"], "2027-01-31")
        self.assertEqual(snapshot["min_shelf_life_days"], 21)
        self.assertEqual(
            snapshot["orders"],
            [
                {"id": "SO-1", "ship_by": "2026-12-15", "demand": {"PART001": 6, "PART002": 3}},
                {"id": "SO-2", "ship_by": "2026-12-20", "demand": {"PART001": 2, "PART002": 1}},
            ],
        )
        self.assertEqual(
            snapshot["lots"],
            [
                {"id": "LOT-1", "sku": "PART002", "quantity": 8, "available_on": "2026-12-11", "expires_on": "2027-01-20"},
                {"id": "LOT-2", "sku": "PART001", "quantity": 12, "available_on": "2026-12-11", "expires_on": "2027-02-15"},
            ],
        )

        # Provenance & omission audit
        self.assertEqual(source["mode"], "sco_native")
        self.assertTrue(source["sco_connected"])
        omissions_by_id = {o["record_id"]: o["reason"] for o in source["omissions"]}
        self.assertEqual(omissions_by_id["LOT-UNDATED"], "undated_lot")
        self.assertEqual(omissions_by_id["BOM-ALT"], "alternate_bom_omitted")
        self.assertEqual(omissions_by_id["SO-PAST"], "ship_by_before_as_of")
        self.assertEqual(omissions_by_id["SO-CLOSED"], "closed_order_status")


class TestCsvFixtureExtraction(unittest.TestCase):
    def test_csv_extraction_marks_offline_mode_and_omits_undated_future_shipments(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._write_csv(
                root / "BOM.csv",
                ["bomid", "ProductId", "ItemId", "Parent Item Id", "Quantity", "Unit of Measure", "Is Alternate", "SubstituteFor"],
                [
                    ["BOM-0", "PROD001", "PART003", "", "2", "EACH", "NO", ""],
                    ["BOM-1", "PROD001", "PART016", "", "1", "EACH", "NO", ""],
                ],
            )
            self._write_csv(
                root / "productInventory.csv",
                ["id", "LocationId", "ProductId", "Quantity", "UoM", "ExpirationDate"],
                [
                    ["L-OK", "LOC-WARE-001", "PART003", "10", "Each", "2027-02-01 10:00:00"],
                    ["L-BOX", "LOC-WARE-001", "PART016", "5", "Each", "2028-01-01 00:00:00"],
                    ["L-NODATE", "LOC-WARE-001", "PART003", "99", "Each", ""],
                ],
            )
            self._write_csv(
                root / "salesOrders.csv",
                ["ID", "CustomerId", "Status", "Type", "PlacedDate", "ShipTo", "OrderValue", "ValueCurrency", "RequestShipDate", "RequestedDeliveryDate", "CommittedShipDate", "CommittedDeliveryDate"],
                [["SO-100", "CUST1", "Open", "Sales", "2026-12-08", "LOC-C1", "39.99", "USD", "2026-12-18", "2026-12-20", "2026-12-19", "2026-12-22"]],
            )
            self._write_csv(
                root / "salesOrderLines.csv",
                ["ID", "OrderId", "lineNumber", "ProductId", "Quantity", "UoM", "Status", "Value", "Currency"],
                [["SO-100-10", "SO-100", "10", "PROD001", "2", "Each", "Active", "79.98", "USD"]],
            )
            self._write_csv(
                root / "supplyShipments.csv",
                ["ID", "SupplierId", "Status", "DestinationId", "ETA", "CommittedDeliveryDate"],
                [["SH-1", "SUP-1", "Shipped", "LOC-WARE-001", "2026-12-14 09:00:00", "2026-12-15 09:00:00"]],
            )
            self._write_csv(
                root / "supplyShipmentLines.csv",
                ["ID", "ShipmentId", "ProductId", "Quantity"],
                [["SH-1-10", "SH-1", "PART003", "50"]],
            )

            snapshot, source = extract_snapshot_from_csv_dir(
                root,
                as_of="2026-12-11",
                risk_through="2027-01-31",
                min_shelf_life_days=21,
                warehouse_id="LOC-WARE-001",
                include_confirmed_future_lots=True,
            )

        self.assertEqual(source["mode"], "csv_fixture")
        self.assertFalse(source["sco_connected"])
        self.assertEqual(snapshot["orders"], [{"id": "SO-100", "ship_by": "2026-12-19", "demand": {"PART003": 4, "PART016": 2}}])
        self.assertEqual(len(snapshot["lots"]), 2)
        reasons = {o["record_id"]: o["reason"] for o in source["omissions"]}
        self.assertEqual(reasons["L-NODATE"], "undated_lot")
        self.assertEqual(reasons["SH-1-10"], "undated_future_shipment")

    @staticmethod
    def _write_csv(path: Path, headers: list[str], rows: list[list[str]]) -> None:
        with path.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle)
            writer.writerow(headers)
            writer.writerows(rows)


class TestOperatorViewBundle(unittest.TestCase):
    def test_render_standalone_html_consumes_all_cli_report_fields(self) -> None:
        render_mod = _load_operator_render_module()
        report = {
            "source": {
                "mode": "sco_native",
                "sco_connected": True,
                "as_of": "2026-12-11",
                "omissions": [{"entity": "lot", "record_id": "LOT-X", "reason": "undated_lot", "detail": "missing date"}],
            },
            "baseline": {
                "summary": {"complete_orders": 1, "rejected_orders": ["SO-2"], "remaining_at_risk": 5, "feasible": True},
                "allocations": [{"order_id": "SO-1", "lot_id": "LOT-1", "quantity": 4}],
            },
            "candidate": {
                "summary": {"complete_orders": 2, "rejected_orders": [], "remaining_at_risk": 1, "feasible": True},
                "allocations": [
                    {"order_id": "SO-1", "lot_id": "LOT-1", "quantity": 4},
                    {"order_id": "SO-2", "lot_id": "LOT-2", "quantity": 2},
                ],
            },
            "oracle": {
                "optimal_complete_orders": 2,
                "optimal_remaining_at_risk": 1,
                "candidate_is_optimal": True,
            },
            "comparison": {
                "complete_orders_delta": 1,
                "remaining_at_risk_delta": -4,
            },
        }
        html = render_mod.render_standalone_html(report)
        self.assertIn("Monday Morning Basket Recovery", html)
        self.assertIn('"sco_native"', html)
        self.assertIn('"complete_orders_delta": 1', html)
        self.assertIn('"order_id": "SO-2"', html)
        self.assertIn("undated_lot", html)

    def test_validate_cli_report_rejects_missing_required_keys(self) -> None:
        render_mod = _load_operator_render_module()
        with self.assertRaises(ValueError) as ctx:
            render_mod.validate_cli_report({"source": {}, "baseline": {}})
        self.assertIn("candidate", str(ctx.exception))
        self.assertIn("oracle", str(ctx.exception))
        self.assertIn("comparison", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
