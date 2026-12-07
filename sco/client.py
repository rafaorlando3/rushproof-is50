"""Native InterSystems IRIS / SCO Atelier REST SQL client (Python stdlib only).

Connects to InterSystems Supply Chain Orchestrator (SCO) over the IRIS web port
using the Atelier SQL endpoint:
    POST http://{host}:{port}/api/atelier/v1/{namespace}/action/query

Schema references are verified against the official InterSystems SCO data model
(`SC_Data` SQL schema, installed with `intersys/supplychainorchestrator-community`
and documented in `intersystems-community/sco-workbench`). Column spellings are
resolved dynamically from `INFORMATION_SCHEMA.COLUMNS` before querying data
tables, so instance-specific casing differences (e.g. `uid` vs `ID`,
`productId` vs `itemId`) never silently break extraction.

This client NEVER simulates SCO success: any transport, authentication, HTTP,
SQL, or schema error raises `SCONativeError` or `SCOSchemaError`.
"""

from __future__ import annotations

import base64
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

SC_DATA_SCHEMA = "SC_Data"

SCHEMA_INTROSPECTION_SQL = (
    "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE "
    "FROM INFORMATION_SCHEMA.COLUMNS "
    "WHERE TABLE_SCHEMA = ? "
    "ORDER BY TABLE_NAME, ORDINAL_POSITION"
)

# Canonical logical entities needed for the Holiday Rush proof, mapped to
# official SC_Data table names and ordered candidate column spellings
# (resolved against INFORMATION_SCHEMA.COLUMNS at runtime).
REQUIRED_TABLES: dict[str, dict[str, tuple[str, ...]]] = {
    "ProductInventory": {
        "id": ("uid", "ID", "id"),
        "location_id": ("siteLocationId", "locationId", "LocationId"),
        "sku": ("productId", "ProductId", "itemId", "ItemId"),
        "quantity": ("quantity", "Quantity"),
        "uom": ("quantityUom", "uom", "UoM"),
        "expires_on": ("expirationDate", "ExpirationDate", "expiryDate"),
        "storage_date": ("storageDate",),
    },
    "BOM": {
        "id": ("uid", "bomid", "ID", "id"),
        "product_id": ("productId", "ProductId"),
        "item_id": ("itemId", "ItemId", "componentId"),
        "quantity": ("quantity", "Quantity"),
        "is_alternate": ("isAlternate", "Is Alternate", "IsAlternate"),
        "substitute_for": ("substituteFor", "SubstituteFor"),
    },
    "SalesOrder": {
        "id": ("uid", "ID", "id"),
        "status": ("orderStatus", "status", "Status"),
        "customer_id": ("customerId", "customerID", "CustomerId"),
        "placed_date": ("orderPlacedDate", "placedDate", "PlacedDate"),
        "committed_ship_date": ("committedShipDate", "CommittedShipDate"),
        "request_ship_date": ("requestedShipDate", "requestShipDate", "RequestShipDate"),
        "order_value": ("orderValue", "OrderValue"),
    },
    "SalesOrderLine": {
        "id": ("uid", "ID", "id"),
        "order_id": ("salesOrderId", "orderId", "OrderId"),
        "line_number": ("lineNumber", "LineNumber"),
        "product_id": ("productId", "ProductId", "itemId", "ItemId"),
        "quantity": ("quantity", "Quantity"),
        "status": ("status", "Status"),
    },
}

OPTIONAL_FUTURE_SUPPLY_TABLES: dict[str, dict[str, tuple[str, ...]]] = {
    "SupplyShipment": {
        "id": ("uid", "ID", "id"),
        "status": ("status", "Status"),
        "destination_id": ("destinationLocationId", "destinationId", "DestinationId"),
        "eta": ("estimatedTimeOfArrival", "eta", "ETA"),
        "committed_delivery_date": ("committedDeliveryDate", "CommittedDeliveryDate"),
        "delivery_date": ("actualTimeOfArrival", "deliveryDate", "DeliveryDate"),
    },
    "SupplyShipmentLine": {
        "id": ("uid", "ID", "id"),
        "shipment_id": ("supplyShipmentId", "shipmentId", "ShipmentId"),
        "sku": ("productId", "ProductId", "itemId", "ItemId"),
        "quantity": ("quantity", "Quantity"),
        "expires_on": ("expirationDate", "ExpirationDate", "expiryDate"),
    },
}


class SCONativeError(RuntimeError):
    """Raised when the native SCO instance is unreachable or returns an error."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "SCO_NATIVE_ERROR",
        endpoint: str | None = None,
        status_code: int | None = None,
        details: Any = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.endpoint = endpoint
        self.status_code = status_code
        self.details = details

    def to_dict(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "message": str(self),
            "endpoint": self.endpoint,
            "status_code": self.status_code,
            "details": self.details,
        }


class SCOSchemaError(SCONativeError):
    """Raised when expected SC_Data tables or required columns are absent."""

    def __init__(self, message: str, *, details: Any = None) -> None:
        super().__init__(message, code="SCO_SCHEMA_ERROR", details=details)


@dataclass(frozen=True)
class AtelierConfig:
    """Connection settings for an InterSystems IRIS / SCO instance."""

    host: str = "localhost"
    port: int = 52773
    namespace: str = "SC"
    user: str = "superuser"
    password: str = "SYS"
    scheme: str = "http"
    prefix: str = ""
    timeout_seconds: float = 15.0

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "AtelierConfig":
        src = env if env is not None else os.environ
        return cls(
            host=src.get("SCO_HOST", "localhost"),
            port=int(src.get("SCO_WEB_PORT", "52773")),
            namespace=src.get("SCO_NAMESPACE", "SC"),
            user=src.get("SCO_USER", "superuser"),
            password=src.get("SCO_PASSWORD", "SYS"),
            scheme=src.get("SCO_SCHEME", "http"),
            prefix=src.get("SCO_WEB_PREFIX", ""),
            timeout_seconds=float(src.get("SCO_TIMEOUT_SECONDS", "15.0")),
        )

    @property
    def query_url(self) -> str:
        prefix = f"/{self.prefix.strip('/')}" if self.prefix.strip("/") else ""
        ns = urllib.parse.quote(self.namespace, safe="")
        return f"{self.scheme}://{self.host}:{self.port}{prefix}/api/atelier/v1/{ns}/action/query"

    @property
    def safe_endpoint(self) -> str:
        """Endpoint string without credentials, safe for logs and reports."""
        return self.query_url


def _quote_sql_identifier(identifier: str) -> str:
    """Quote an SQL identifier returned by INFORMATION_SCHEMA."""
    if not identifier or "\x00" in identifier:
        raise SCOSchemaError(f"Invalid SQL identifier: {identifier!r}")
    escaped = identifier.replace('"', '""')
    return f'"{escaped}"'


def _normalize_col_key(name: str) -> str:
    return "".join(ch for ch in name.lower() if ch.isalnum())


def resolve_table_columns(
    table_name: str,
    installed_columns: Sequence[str],
    spec: Mapping[str, tuple[str, ...]],
    *,
    required_fields: Sequence[str],
) -> dict[str, str | None]:
    """Resolve logical field names to installed SQL columns for one SC_Data table."""
    exact_lookup = {col: col for col in installed_columns}
    norm_lookup: dict[str, str] = {}
    for col in installed_columns:
        norm = _normalize_col_key(col)
        norm_lookup.setdefault(norm, col)

    resolved: dict[str, str | None] = {}
    missing: list[str] = []
    for field_name, candidates in spec.items():
        match: str | None = None
        for cand in candidates:
            if cand in exact_lookup:
                match = exact_lookup[cand]
                break
        if match is None:
            for cand in candidates:
                norm_cand = _normalize_col_key(cand)
                if norm_cand in norm_lookup:
                    match = norm_lookup[norm_cand]
                    break
        resolved[field_name] = match
        if match is None and field_name in required_fields:
            missing.append(f"{field_name} (tried: {', '.join(candidates)})")

    if missing:
        raise SCOSchemaError(
            f"Table {SC_DATA_SCHEMA}.{table_name} is missing required columns: {'; '.join(missing)}",
            details={"table": f"{SC_DATA_SCHEMA}.{table_name}", "missing": missing},
        )
    return resolved


def build_sc_data_queries(
    schema_columns: Mapping[str, Sequence[str]],
    *,
    warehouse_id: str | None = None,
    include_future_supply: bool = False,
) -> dict[str, tuple[str, list[Any]]]:
    """Build parameterized SQL queries over SC_Data using introspected columns.

    Returns a mapping of logical entity name -> `(sql, parameters)`.
    """
    required_field_rules: dict[str, tuple[str, ...]] = {
        "ProductInventory": ("id", "sku", "quantity"),
        "BOM": ("product_id", "item_id", "quantity"),
        "SalesOrder": ("id",),
        "SalesOrderLine": ("order_id", "product_id", "quantity"),
    }

    missing_tables = [t for t in REQUIRED_TABLES if t not in schema_columns]
    if missing_tables:
        raise SCOSchemaError(
            f"Missing required {SC_DATA_SCHEMA} tables: {', '.join(missing_tables)}",
            details={"missing_tables": missing_tables, "available_tables": sorted(schema_columns)},
        )

    queries: dict[str, tuple[str, list[Any]]] = {}

    for table_name, field_spec in REQUIRED_TABLES.items():
        resolved = resolve_table_columns(
            table_name,
            schema_columns[table_name],
            field_spec,
            required_fields=required_field_rules[table_name],
        )
        select_parts = [
            f"{_quote_sql_identifier(col)} AS {_quote_sql_identifier(alias)}"
            for alias, col in resolved.items()
            if col is not None
        ]
        params: list[Any] = []
        where_clauses: list[str] = []
        if table_name == "ProductInventory" and warehouse_id and resolved.get("location_id"):
            where_clauses.append(f"{_quote_sql_identifier(resolved['location_id'])} = ?")
            params.append(warehouse_id)

        where_sql = f" WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
        order_col = resolved.get("id") or next(c for c in resolved.values() if c is not None)
        sql = (
            f"SELECT {', '.join(select_parts)} "
            f"FROM {SC_DATA_SCHEMA}.{_quote_sql_identifier(table_name)}"
            f"{where_sql} "
            f"ORDER BY {_quote_sql_identifier(order_col)}"
        )
        queries[table_name] = (sql, params)

    if include_future_supply:
        for table_name, field_spec in OPTIONAL_FUTURE_SUPPLY_TABLES.items():
            if table_name not in schema_columns:
                continue
            req = ("id",) if table_name == "SupplyShipment" else ("shipment_id", "sku", "quantity")
            resolved = resolve_table_columns(
                table_name,
                schema_columns[table_name],
                field_spec,
                required_fields=req,
            )
            select_parts = [
                f"{_quote_sql_identifier(col)} AS {_quote_sql_identifier(alias)}"
                for alias, col in resolved.items()
                if col is not None
            ]
            params = []
            where_clauses = []
            if table_name == "SupplyShipment" and warehouse_id and resolved.get("destination_id"):
                where_clauses.append(f"{_quote_sql_identifier(resolved['destination_id'])} = ?")
                params.append(warehouse_id)
            where_sql = f" WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
            order_col = resolved.get("id") or next(c for c in resolved.values() if c is not None)
            sql = (
                f"SELECT {', '.join(select_parts)} "
                f"FROM {SC_DATA_SCHEMA}.{_quote_sql_identifier(table_name)}"
                f"{where_sql} "
                f"ORDER BY {_quote_sql_identifier(order_col)}"
            )
            queries[table_name] = (sql, params)

    return queries


class AtelierSQLClient:
    """Minimal HTTP Basic client for IRIS Atelier `/action/query`."""

    def __init__(self, config: AtelierConfig) -> None:
        self.config = config
        token = base64.b64encode(f"{config.user}:{config.password}".encode("utf-8")).decode("ascii")
        self._auth_header = f"Basic {token}"

    def query(self, sql: str, parameters: Sequence[Any] = ()) -> list[dict[str, Any]]:
        payload = json.dumps({"query": sql, "parameters": list(parameters)}).encode("utf-8")
        req = urllib.request.Request(
            self.config.query_url,
            data=payload,
            method="POST",
            headers={
                "Authorization": self._auth_header,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=self.config.timeout_seconds) as resp:
                raw = resp.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            body_preview = ""
            try:
                body_preview = exc.read().decode("utf-8", errors="replace")[:300]
            except OSError:
                body_preview = ""
            finally:
                exc.close()
            raise SCONativeError(
                f"SCO Atelier HTTP {exc.code} at {self.config.safe_endpoint}",
                code="SCO_HTTP_ERROR",
                endpoint=self.config.safe_endpoint,
                status_code=exc.code,
                details=body_preview or exc.reason,
            ) from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise SCONativeError(
                f"SCO Atelier unreachable at {self.config.safe_endpoint}: {exc}",
                code="SCO_UNREACHABLE",
                endpoint=self.config.safe_endpoint,
                details=str(exc),
            ) from exc

        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise SCONativeError(
                f"SCO Atelier returned invalid JSON from {self.config.safe_endpoint}",
                code="SCO_INVALID_JSON",
                endpoint=self.config.safe_endpoint,
                details=raw[:300],
            ) from exc

        status = parsed.get("status") if isinstance(parsed, dict) else None
        errors = status.get("errors") if isinstance(status, dict) else None
        if errors:
            summary = status.get("summary") if isinstance(status, dict) else str(errors)
            raise SCONativeError(
                f"SCO Atelier SQL error: {summary}",
                code="SCO_SQL_ERROR",
                endpoint=self.config.safe_endpoint,
                details=errors,
            )

        result = parsed.get("result") if isinstance(parsed, dict) else None
        content = result.get("content") if isinstance(result, dict) else None
        if not isinstance(content, list):
            raise SCONativeError(
                "SCO Atelier response missing result.content list",
                code="SCO_UNEXPECTED_RESPONSE",
                endpoint=self.config.safe_endpoint,
                details=parsed,
            )
        return content

    def introspect_sc_data_schema(self) -> dict[str, list[str]]:
        """Query INFORMATION_SCHEMA.COLUMNS for installed SC_Data tables."""
        rows = self.query(SCHEMA_INTROSPECTION_SQL, [SC_DATA_SCHEMA])
        tables: dict[str, list[str]] = {}
        for row in rows:
            table_name = str(row.get("TABLE_NAME") or row.get("table_name") or "").strip()
            col_name = str(row.get("COLUMN_NAME") or row.get("column_name") or "").strip()
            if table_name and col_name:
                tables.setdefault(table_name, []).append(col_name)
        if not tables:
            raise SCOSchemaError(
                f"No tables found in schema {SC_DATA_SCHEMA} on {self.config.safe_endpoint}",
                details={"namespace": self.config.namespace, "schema": SC_DATA_SCHEMA},
            )
        return tables
