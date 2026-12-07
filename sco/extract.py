"""Snapshot extraction and normalization for the Holiday Rush proof contract.

Supports two explicit, non-conflated extraction modes:
1. `extract_snapshot_from_sco(...)` — live native extraction from InterSystems
   SCO `SC_Data` tables via Atelier SQL (`source.mode == "sco_native"`).
2. `extract_snapshot_from_csv_dir(...)` — offline extraction from the official
   CrunchCo CSV dataset (`source.mode == "csv_fixture"`), never masquerading as
   a live SCO connection.

Contract invariants enforced here:
- `as_of` and `risk_through` are ISO dates (`YYYY-MM-DD`, `risk_through >= as_of`).
- `min_shelf_life_days` is a nonnegative integer.
- Each order's `demand` is materialized by expanding its basket BOM across all
  active order lines and aggregating component quantities (strictly positive ints).
- Undated lots (missing or invalid `expires_on`) are omitted and explicitly
  recorded in `source.omissions` with `reason = "undated_lot"`.
- Undated future supply shipments are omitted and explicitly recorded with
  `reason = "undated_future_shipment"`.
"""

from __future__ import annotations

import csv
import datetime as dt
from dataclasses import asdict, dataclass
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Mapping, Sequence

from .client import AtelierSQLClient, SC_DATA_SCHEMA, build_sc_data_queries

CLOSED_ORDER_STATUSES = frozenset({"closed", "cancelled", "canceled", "shipped", "delivered", "completed"})
INACTIVE_LINE_STATUSES = frozenset({"cancelled", "canceled", "closed", "inactive"})
CONFIRMED_SHIPMENT_STATUSES = frozenset({"shipped", "in transit", "intransit", "confirmed", "scheduled", "open"})


@dataclass(frozen=True)
class OmissionRecord:
    entity: str
    record_id: str
    reason: str
    detail: str = ""

    def to_dict(self) -> dict[str, str]:
        return asdict(self)


def parse_iso_date(value: Any) -> str | None:
    """Parse ISO date or timestamp (`YYYY-MM-DD` or `YYYY-MM-DD HH:MM:SS`) -> `YYYY-MM-DD`."""
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    date_part = text[:10]
    try:
        parsed = dt.date.fromisoformat(date_part)
    except ValueError:
        return None
    return parsed.isoformat()


def _parse_positive_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        num = float(text)
    except ValueError:
        return None
    if num <= 0 or not num.is_integer():
        return None
    return int(num)


def _is_truthy_alternate(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return False
    return str(value).strip().lower() in {"1", "yes", "true", "y"}


def _pick(row: Mapping[str, Any], *keys: str) -> Any:
    for key in keys:
        if key in row and row[key] is not None and str(row[key]).strip() != "":
            return row[key]
    return None


def build_snapshot_from_records(
    *,
    as_of: str,
    risk_through: str,
    min_shelf_life_days: int,
    inventory_rows: Sequence[Mapping[str, Any]],
    bom_rows: Sequence[Mapping[str, Any]],
    sales_order_rows: Sequence[Mapping[str, Any]],
    sales_order_line_rows: Sequence[Mapping[str, Any]],
    supply_shipment_rows: Sequence[Mapping[str, Any]] = (),
    supply_shipment_line_rows: Sequence[Mapping[str, Any]] = (),
    warehouse_id: str | None = None,
    include_confirmed_future_lots: bool = False,
    source_mode: str = "records",
    source_details: Mapping[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Normalize raw SCO or CSV records into the exact Holiday Rush Input JSON + source audit."""
    as_of_iso = parse_iso_date(as_of)
    risk_through_iso = parse_iso_date(risk_through)
    if not as_of_iso:
        raise ValueError(f"Invalid as_of ISO date: {as_of!r}")
    if not risk_through_iso:
        raise ValueError(f"Invalid risk_through ISO date: {risk_through!r}")
    if risk_through_iso < as_of_iso:
        raise ValueError(f"risk_through ({risk_through_iso}) must be >= as_of ({as_of_iso})")
    if isinstance(min_shelf_life_days, bool) or not isinstance(min_shelf_life_days, int) or min_shelf_life_days < 0:
        raise ValueError(f"min_shelf_life_days must be a nonnegative integer, got {min_shelf_life_days!r}")

    omissions: list[OmissionRecord] = []

    # 1. Build primary BOM map: product_id -> list[(component_sku, qty_per_unit)]
    bom_by_product: dict[str, list[tuple[str, int]]] = {}
    for idx, row in enumerate(bom_rows):
        bom_id = str(_pick(row, "id", "bomid", "uid", "ID") or f"bom-row-{idx}")
        if _is_truthy_alternate(_pick(row, "is_alternate", "Is Alternate", "isAlternate")):
            omissions.append(
                OmissionRecord(
                    entity="bom",
                    record_id=bom_id,
                    reason="alternate_bom_omitted",
                    detail="Primary proof uses primary BOM lines only (isAlternate=true skipped).",
                )
            )
            continue
        product_id = str(_pick(row, "product_id", "ProductId", "productId") or "").strip()
        item_id = str(_pick(row, "item_id", "ItemId", "itemId") or "").strip()
        qty = _parse_positive_int(_pick(row, "quantity", "Quantity"))
        if not product_id or not item_id or qty is None:
            omissions.append(
                OmissionRecord(
                    entity="bom",
                    record_id=bom_id,
                    reason="invalid_bom_row",
                    detail="Missing product_id, item_id, or positive integer quantity.",
                )
            )
            continue
        bom_by_product.setdefault(product_id, []).append((item_id, qty))

    # 2. Index active sales order lines by order_id
    lines_by_order: dict[str, list[Mapping[str, Any]]] = {}
    for row in sales_order_line_rows:
        order_id = str(_pick(row, "order_id", "OrderId", "salesOrderId") or "").strip()
        if not order_id:
            continue
        line_status = str(_pick(row, "status", "Status") or "").strip().lower()
        if line_status in INACTIVE_LINE_STATUSES:
            continue
        lines_by_order.setdefault(order_id, []).append(row)

    # 3. Materialize orders with BOM expansion
    orders: list[dict[str, Any]] = []
    seen_order_ids: set[str] = set()
    for idx, row in enumerate(sales_order_rows):
        order_id = str(_pick(row, "id", "ID", "uid") or f"order-row-{idx}").strip()
        if order_id in seen_order_ids:
            omissions.append(
                OmissionRecord(
                    entity="order",
                    record_id=order_id,
                    reason="duplicate_order_id",
                    detail="Duplicate order ID omitted to preserve unique order IDs.",
                )
            )
            continue

        status = str(_pick(row, "status", "Status", "orderStatus") or "").strip().lower()
        if status in CLOSED_ORDER_STATUSES:
            omissions.append(
                OmissionRecord(
                    entity="order",
                    record_id=order_id,
                    reason="closed_order_status",
                    detail=f"Order status {status!r} is not open for dispatch.",
                )
            )
            continue

        ship_by = parse_iso_date(
            _pick(
                row,
                "committed_ship_date",
                "CommittedShipDate",
                "request_ship_date",
                "RequestShipDate",
                "requestedShipDate",
            )
        )
        if not ship_by:
            omissions.append(
                OmissionRecord(
                    entity="order",
                    record_id=order_id,
                    reason="undated_order_ship_by",
                    detail="Missing valid CommittedShipDate and RequestShipDate.",
                )
            )
            continue
        if ship_by < as_of_iso:
            omissions.append(
                OmissionRecord(
                    entity="order",
                    record_id=order_id,
                    reason="ship_by_before_as_of",
                    detail=f"ship_by={ship_by} is before as_of={as_of_iso}.",
                )
            )
            continue

        order_lines = lines_by_order.get(order_id, [])
        if not order_lines:
            omissions.append(
                OmissionRecord(
                    entity="order",
                    record_id=order_id,
                    reason="no_active_order_lines",
                    detail="Open order has no active sales order lines.",
                )
            )
            continue

        demand: dict[str, int] = {}
        bom_missing_skus: list[str] = []
        invalid_line = False
        for line in order_lines:
            prod_id = str(_pick(line, "product_id", "ProductId", "itemId") or "").strip()
            line_qty = _parse_positive_int(_pick(line, "quantity", "Quantity"))
            if not prod_id or line_qty is None:
                invalid_line = True
                break
            components = bom_by_product.get(prod_id)
            if not components:
                bom_missing_skus.append(prod_id)
                continue
            for comp_sku, comp_qty in components:
                demand[comp_sku] = demand.get(comp_sku, 0) + (line_qty * comp_qty)

        if invalid_line:
            omissions.append(
                OmissionRecord(
                    entity="order",
                    record_id=order_id,
                    reason="invalid_order_line",
                    detail="Order contains a line with missing product_id or non-positive integer quantity.",
                )
            )
            continue
        if bom_missing_skus:
            omissions.append(
                OmissionRecord(
                    entity="order",
                    record_id=order_id,
                    reason="missing_bom_for_product",
                    detail=f"No primary BOM rows found for product(s): {', '.join(sorted(set(bom_missing_skus)))}.",
                )
            )
            continue
        if not demand:
            omissions.append(
                OmissionRecord(
                    entity="order",
                    record_id=order_id,
                    reason="empty_demand",
                    detail="Expanded BOM demand is empty.",
                )
            )
            continue

        seen_order_ids.add(order_id)
        orders.append(
            {
                "id": order_id,
                "ship_by": ship_by,
                "demand": dict(sorted(demand.items())),
            }
        )

    # 4. Materialize on-hand inventory lots
    lots: list[dict[str, Any]] = []
    seen_lot_ids: set[str] = set()
    for idx, row in enumerate(inventory_rows):
        lot_id = str(_pick(row, "id", "uid", "ID") or f"lot-row-{idx}").strip()
        if lot_id in seen_lot_ids:
            omissions.append(
                OmissionRecord(
                    entity="lot",
                    record_id=lot_id,
                    reason="duplicate_lot_id",
                    detail="Duplicate lot ID omitted to preserve unique lot IDs.",
                )
            )
            continue

        loc_id = str(_pick(row, "location_id", "LocationId", "siteLocationId") or "").strip()
        if warehouse_id and loc_id and loc_id != warehouse_id:
            omissions.append(
                OmissionRecord(
                    entity="lot",
                    record_id=lot_id,
                    reason="other_warehouse",
                    detail=f"Location {loc_id!r} excluded by warehouse filter {warehouse_id!r}.",
                )
            )
            continue

        sku = str(_pick(row, "sku", "ProductId", "productId", "ItemId") or "").strip()
        qty = _parse_positive_int(_pick(row, "quantity", "Quantity"))
        if not sku or qty is None:
            omissions.append(
                OmissionRecord(
                    entity="lot",
                    record_id=lot_id,
                    reason="invalid_lot_sku_or_quantity",
                    detail="Missing SKU or non-positive integer quantity.",
                )
            )
            continue

        expires_on = parse_iso_date(_pick(row, "expires_on", "ExpirationDate", "expirationDate"))
        if not expires_on:
            omissions.append(
                OmissionRecord(
                    entity="lot",
                    record_id=lot_id,
                    reason="undated_lot",
                    detail="Lot omitted because ExpirationDate is missing or invalid.",
                )
            )
            continue

        seen_lot_ids.add(lot_id)
        lots.append(
            {
                "id": lot_id,
                "sku": sku,
                "quantity": qty,
                "available_on": as_of_iso,
                "expires_on": expires_on,
            }
        )

    # 5. Optional dated, confirmed future lots from SupplyShipment + SupplyShipmentLine
    if include_confirmed_future_lots and supply_shipment_rows:
        shipments_by_id: dict[str, Mapping[str, Any]] = {}
        for row in supply_shipment_rows:
            sid = str(_pick(row, "id", "ID", "uid") or "").strip()
            if sid:
                shipments_by_id[sid] = row

        for idx, line in enumerate(supply_shipment_line_rows):
            line_id = str(_pick(line, "id", "ID", "uid") or f"ship-line-{idx}").strip()
            shipment_id = str(_pick(line, "shipment_id", "ShipmentId", "supplyShipmentId") or "").strip()
            header = shipments_by_id.get(shipment_id)
            if not header:
                omissions.append(
                    OmissionRecord(
                        entity="future_lot",
                        record_id=line_id,
                        reason="orphan_shipment_line",
                        detail=f"No SupplyShipment header found for {shipment_id!r}.",
                    )
                )
                continue

            status = str(_pick(header, "status", "Status") or "").strip().lower()
            if status and status not in CONFIRMED_SHIPMENT_STATUSES:
                omissions.append(
                    OmissionRecord(
                        entity="future_lot",
                        record_id=line_id,
                        reason="unconfirmed_future_shipment",
                        detail=f"Shipment status {status!r} is not confirmed/in-transit.",
                    )
                )
                continue

            dest = str(_pick(header, "destination_id", "DestinationId", "destinationLocationId") or "").strip()
            if warehouse_id and dest and dest != warehouse_id:
                continue

            available_on = parse_iso_date(
                _pick(header, "eta", "ETA", "committed_delivery_date", "CommittedDeliveryDate")
            )
            expires_on = parse_iso_date(_pick(line, "expires_on", "ExpirationDate", "expirationDate"))
            if not available_on or not expires_on:
                omissions.append(
                    OmissionRecord(
                        entity="future_lot",
                        record_id=line_id,
                        reason="undated_future_shipment",
                        detail="Future supply shipment line omitted because ETA or ExpirationDate is missing.",
                    )
                )
                continue

            sku = str(_pick(line, "sku", "ProductId", "productId", "ItemId") or "").strip()
            qty = _parse_positive_int(_pick(line, "quantity", "Quantity"))
            lot_id = f"future:{line_id}"
            if not sku or qty is None or lot_id in seen_lot_ids:
                omissions.append(
                    OmissionRecord(
                        entity="future_lot",
                        record_id=line_id,
                        reason="invalid_future_lot",
                        detail="Missing SKU, non-positive quantity, or duplicate future lot ID.",
                    )
                )
                continue

            seen_lot_ids.add(lot_id)
            lots.append(
                {
                    "id": lot_id,
                    "sku": sku,
                    "quantity": qty,
                    "available_on": available_on,
                    "expires_on": expires_on,
                }
            )

    orders.sort(key=lambda o: (o["ship_by"], o["id"]))
    lots.sort(key=lambda l: (l["expires_on"], l["id"]))

    snapshot = {
        "as_of": as_of_iso,
        "risk_through": risk_through_iso,
        "min_shelf_life_days": min_shelf_life_days,
        "orders": orders,
        "lots": lots,
    }

    omission_counts: dict[str, int] = {}
    for rec in omissions:
        omission_counts[rec.reason] = omission_counts.get(rec.reason, 0) + 1

    source_meta: dict[str, Any] = {
        "mode": source_mode,
        "sco_connected": source_mode == "sco_native",
        "as_of": as_of_iso,
        "risk_through": risk_through_iso,
        "min_shelf_life_days": min_shelf_life_days,
        "warehouse_filter": warehouse_id,
        "include_confirmed_future_lots": include_confirmed_future_lots,
        "counts": {
            "orders_included": len(orders),
            "lots_included": len(lots),
            "omissions_total": len(omissions),
            "omissions_by_reason": dict(sorted(omission_counts.items())),
        },
        "omissions": [rec.to_dict() for rec in omissions],
    }
    if source_details:
        source_meta.update(dict(source_details))

    return snapshot, source_meta


def _native_lot_storage_dates(inventory, lots, warehouse):
    """Capture physical storage dates when normalized inventory covers the REST scope."""
    if not warehouse or not inventory:
        return None
    normalized = {lot["id"]: lot for lot in lots}
    storage = {}
    for row in inventory:
        if row.get("location_id") != warehouse or "storage_date" not in row:
            return None
        if row.get("quantity") in (None, "") or row.get("expires_on") in (None, ""):
            continue  # SQL excludes NULL quantity and expiry.
        try:
            quantity = Decimal(str(row["quantity"]))
        except InvalidOperation:
            return None
        if not quantity.is_finite():
            return None
        if quantity <= 0:
            continue
        lot_id = row.get("id")
        lot = normalized.get(lot_id)
        if (
            not lot or lot_id in storage or lot["sku"] != row.get("sku")
            or lot["expires_on"] != parse_iso_date(row["expires_on"])
            or lot["quantity"] != quantity or quantity > 2**53 - 1
        ):
            return None
        stored_on = parse_iso_date(row["storage_date"])
        if stored_on is None and row["storage_date"] not in (None, ""):
            return None
        storage[lot_id] = stored_on
    return storage if storage.keys() == normalized.keys() else None


def extract_snapshot_from_sco(
    client: AtelierSQLClient,
    *,
    as_of: str,
    risk_through: str,
    min_shelf_life_days: int = 21,
    warehouse_id: str | None = None,
    include_confirmed_future_lots: bool = False,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Extract a Holiday Rush snapshot directly from a live InterSystems SCO instance."""
    schema_columns = client.introspect_sc_data_schema()
    queries = build_sc_data_queries(
        schema_columns,
        warehouse_id=warehouse_id,
        include_future_supply=include_confirmed_future_lots,
    )

    rows_by_table: dict[str, list[dict[str, Any]]] = {}
    for table_name, (sql, params) in queries.items():
        rows_by_table[table_name] = client.query(sql, params)

    inventory = rows_by_table.get("ProductInventory", ())
    snapshot, source = build_snapshot_from_records(
        as_of=as_of,
        risk_through=risk_through,
        min_shelf_life_days=min_shelf_life_days,
        inventory_rows=inventory,
        bom_rows=rows_by_table.get("BOM", ()),
        sales_order_rows=rows_by_table.get("SalesOrder", ()),
        sales_order_line_rows=rows_by_table.get("SalesOrderLine", ()),
        supply_shipment_rows=rows_by_table.get("SupplyShipment", ()),
        supply_shipment_line_rows=rows_by_table.get("SupplyShipmentLine", ()),
        warehouse_id=warehouse_id,
        include_confirmed_future_lots=include_confirmed_future_lots,
        source_mode="sco_native",
        source_details={
            "endpoint": client.config.safe_endpoint,
            "namespace": client.config.namespace,
            "schema": SC_DATA_SCHEMA,
            "tables_queried": sorted(queries.keys()),
        },
    )
    if not include_confirmed_future_lots:
        storage = _native_lot_storage_dates(inventory, snapshot["lots"], warehouse_id)
        if storage is not None:
            source["native_lot_storage_dates"] = storage
    return snapshot, source


def _read_csv_rows(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def extract_snapshot_from_csv_dir(
    dataset_dir: str | Path,
    *,
    as_of: str,
    risk_through: str,
    min_shelf_life_days: int = 21,
    warehouse_id: str | None = None,
    include_confirmed_future_lots: bool = False,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Extract a Holiday Rush snapshot from local CrunchCo CSV files (offline fixture mode)."""
    root = Path(dataset_dir)
    required_files = {
        "inventory": root / "productInventory.csv",
        "bom": root / "BOM.csv",
        "orders": root / "salesOrders.csv",
        "order_lines": root / "salesOrderLines.csv",
    }
    missing = [str(p.name) for p in required_files.values() if not p.is_file()]
    if missing:
        raise FileNotFoundError(f"Missing required CrunchCo CSV files in {root}: {', '.join(missing)}")

    supply_shipments: list[dict[str, str]] = []
    supply_shipment_lines: list[dict[str, str]] = []
    if include_confirmed_future_lots:
        ss_path = root / "supplyShipments.csv"
        ssl_path = root / "supplyShipmentLines.csv"
        if ss_path.is_file() and ssl_path.is_file():
            supply_shipments = _read_csv_rows(ss_path)
            supply_shipment_lines = _read_csv_rows(ssl_path)

    return build_snapshot_from_records(
        as_of=as_of,
        risk_through=risk_through,
        min_shelf_life_days=min_shelf_life_days,
        inventory_rows=_read_csv_rows(required_files["inventory"]),
        bom_rows=_read_csv_rows(required_files["bom"]),
        sales_order_rows=_read_csv_rows(required_files["orders"]),
        sales_order_line_rows=_read_csv_rows(required_files["order_lines"]),
        supply_shipment_rows=supply_shipments,
        supply_shipment_line_rows=supply_shipment_lines,
        warehouse_id=warehouse_id,
        include_confirmed_future_lots=include_confirmed_future_lots,
        source_mode="csv_fixture",
        source_details={
            "dataset_dir": str(root),
            "note": "Offline CSV fixture extraction; does not claim live SCO connectivity.",
        },
    )
