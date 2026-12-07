#!/usr/bin/env python3
"""Emit an IRIS terminal script to seed the isolated SCO proof."""

import argparse
import csv
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
import sys


def csv_rows(directory, name):
    with (directory / f"{name}.csv").open(encoding="utf-8-sig", newline="") as stream:
        yield from csv.DictReader(stream)


def timestamp(value):
    return datetime.fromisoformat(value).isoformat(sep=" ") if value else None


def whole_units(raw):
    value = Decimal(raw)
    if value != value.to_integral_value():
        raise ValueError(f"Nonintegral quantity in EACH: {raw}")
    return int(value)


def datasets(directory, as_of):
    open_orders = [
        row for row in csv_rows(directory, "salesOrders")
        if row["Status"] == "Open" and date.fromisoformat(row["PlacedDate"]) <= as_of
    ]
    order_ids = {row["ID"] for row in open_orders}
    yield (
        "BOM", "uid,productId,itemId,quantity,unitOfMeasure,isAlternate",
        [(row["bomid"], row["ProductId"], row["ItemId"], whole_units(row["Quantity"]),
          row["Unit of Measure"], 0)
         for row in csv_rows(directory, "BOM")
         if row["Is Alternate"] == "NO" and not row["Parent Item Id"]],
    )
    yield (
        "ProductInventory", "uid,lotNumber,siteLocationId,productId,quantity,quantityUom,expirationDate,storageDate",
        [(row["id"], row["id"], row["LocationId"], row["ProductId"], whole_units(row["Quantity"]),
          row["UoM"], timestamp(row["ExpirationDate"]), timestamp(as_of.isoformat()))
         for row in csv_rows(directory, "productInventory")],
    )
    yield (
        "SalesOrder", "uid,sourceOrderId,orderStatus,orderPlacedDate,requestedShipDate,committedShipDate",
        [(row["ID"], row["ID"], row["Status"], timestamp(row["PlacedDate"]),
          timestamp(row["RequestShipDate"]), timestamp(row["CommittedShipDate"]))
         for row in open_orders],
    )
    yield (
        "SalesOrderLine", "uid,salesOrderId,lineNumber,productId,quantity,unitOfMeasure,status",
        [(row["ID"], row["OrderId"], row["lineNumber"], row["ProductId"], whole_units(row["Quantity"]),
          row["UoM"], row["Status"])
         for row in csv_rows(directory, "salesOrderLines") if row["OrderId"] in order_ids],
    )


def supply_datasets(directory):
    yield (
        "PurchaseOrder",
        "uid,sourceOrderId,supplierId,orderStatus,orderPlacedDate,shipToLocationId,requestedShipDate,requestedDeliveryDate",
        [(r["ID"], r["ID"], r["SupplierId"], r["Status"], timestamp(r["PlacedDate"]), r["ShipTo"],
          timestamp(r["RequestShipDate"]), timestamp(r["RequestedDeliveryDate"]))
         for r in csv_rows(directory, "purchaseOrders")],
    )
    yield (
        "PurchaseOrderLine", "uid,purchaseOrderId,lineNumber,productId,quantity,unitOfMeasure,status",
        [(r["ID"], r["OrderId"], int(r["lineNumber"]), r["ProductId"], whole_units(r["Quantity"]),
          r["UoM"], r["Status"]) for r in csv_rows(directory, "purchaseOrderLines")],
    )
    yield (
        "SupplyShipment",
        "uid,supplierId,status,originLocationId,destinationLocationId,actualShipDate,estimatedTimeOfArrival,deliveredDateTime,committedTimeOfArrival",
        [(r["ID"], r["SupplierId"], r["Status"], r["OriginId"], r["DestinationId"], timestamp(r["ShipDate"]),
          timestamp(r["ETA"]), timestamp(r["DeliveryDate"]), timestamp(r["CommittedDeliveryDate"]))
         for r in csv_rows(directory, "supplyShipments")],
    )
    yield (
        "SupplyShipmentLine",
        "uid,supplyShipmentId,lineNumber,purchaseOrderLineId,purchaseOrderId,purchaseOrderLineNumber,productId,quantityShipped,unitOfMeasure",
        [(r["ID"], r["ShipmentId"], int(r["lineNumber"]), r["OrderLineId"], r["OrderId"],
          int(r["OrderLineNumber"]), r["ProductId"], whole_units(r["Quantity"]), r["UoM"])
         for r in csv_rows(directory, "supplyShipmentLines")],
    )


def literal(value):
    if value is None:
        return '""'
    if isinstance(value, int):
        return str(value)
    if any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise ValueError("Control character in official dataset")
    return '"' + value.replace('"', '""') + '"'


def emit(directory, as_of, stream, include_supply=False):
    seed = list(datasets(directory, as_of))
    if include_supply:
        seed.extend(supply_datasets(directory))
    print('set sc=0', file=stream)
    for table, _, _ in seed:
        sql = f"select count(*) from SC_Data.{table}"
        print(f"set r=##class(%SQL.Statement).%ExecDirect(,{literal(sql)}) "
              f'if (r.%SQLCODE<0)!(\'r.%Next())!(r.%GetData(1)\'=0) {{ write "IS50_IMPORT_REFUSED:{table}",! halt }}',
              file=stream)
    print("tstart", file=stream)
    for table, columns, rows in seed:
        parameters = ",".join("?" for _ in columns.split(","))
        sql = f"insert into SC_Data.{table} ({columns}) values ({parameters})"
        print(f"set stmt=##class(%SQL.Statement).%New() set sc=stmt.%Prepare({literal(sql)}) "
              f'if $SYSTEM.Status.IsError(sc) {{ write "IS50_PREPARE_FAILED:{table} ",$SYSTEM.Status.GetErrorText(sc),! trollback halt }}',
              file=stream)
        for index, row in enumerate(rows, 1):
            arguments = ",".join(map(literal, row))
            print(f"set r=stmt.%Execute({arguments}) "
                  f'if (r.%SQLCODE<0)!(r.%ROWCOUNT\'=1) {{ write "IS50_INSERT_FAILED:{table}:{index} ",r.%SQLCODE," ",r.%Message,! trollback halt }}',
                  file=stream)
    print('tcommit', file=stream)
    print('write "IS50_IMPORT_OK",!', file=stream)
    print("halt", file=stream)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--as-of", type=date.fromisoformat, default=date(2026, 12, 11))
    parser.add_argument("--include-supply", action="store_true")
    args = parser.parse_args()
    emit(args.dataset, args.as_of, sys.stdout, include_supply=args.include_supply)
