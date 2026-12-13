"""Carrier to chase per critical ingredient, for overdue shipments only (simulation only).

checked_carriers(client, warehouse, as_of, names, directory) calls dispatch_tasks.checked_tasks once (two
verified queries, origin checked against the pinned base) and keeps only the trace tasks: Shipped shipments
whose ETA day is before the cut-off. Watch and reconcile tasks are never charged to a carrier.

The SCO query does not carry the carrier, so it comes from the official supplyShipments.csv and carriers.csv in
`directory`, each accepted only when the bytes read match CSV_SHA256 (pinned here, never passed in). Every trace
shipment must exist in that file as Shipped, to the same warehouse, with the same ETA day, and its carrier must be
a known Active carrier. Anything else raises ValueError with the reason: nothing is guessed.

Result: one row per (sku, carrier_id) with the units of that SKU on that carrier's overdue shipments and their full
IDs, sorted by sku, units descending, carrier_id. A shipment that carries several SKUs appears under each SKU with
that SKU's units only, so no mixed load is added up. It says whom to ask, not that stock exists or arrives.
"""
import csv
import hashlib
import io
import re
from datetime import datetime
from pathlib import Path

from rushproof import dispatch_tasks

__all__ = ["checked_carriers", "CSV_SHA256"]

CSV_SHA256 = {
    "supplyShipments.csv": "e36b47be75ba9384c4f289753d9b31daa949ffcf823e5a4809be90283b7cdf88",
    "carriers.csv": "d695064972435872dfd46cdd3e29888eba22b99d1dc3c247952b970f65859d34",
}
_COLUMNS = {"supplyShipments.csv": ("ID", "CarrierID", "Status", "DestinationId", "ETA"),
            "carriers.csv": ("ID", "Name", "Status")}
_STAMP = re.compile(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", re.ASCII)
_MAX_BYTES = 8 * 1024 * 1024


def _table(directory, name):
    """Rows keyed by ID, from bytes read once and checked against the pin."""
    try:
        with (Path(directory) / name).open("rb") as stream:
            raw = stream.read(_MAX_BYTES + 1)
    except (OSError, TypeError) as error:
        raise ValueError(f"{name} cannot be read: {type(error).__name__}") from None
    if len(raw) > _MAX_BYTES or hashlib.sha256(raw).hexdigest() != CSV_SHA256[name]:
        raise ValueError(f"{name} does not match its pinned bytes")
    reader = csv.DictReader(io.StringIO(raw.decode("utf-8-sig"), newline=""))
    fields = reader.fieldnames or []
    if len(fields) != len(set(fields)) or not set(_COLUMNS[name]) <= set(fields):
        raise ValueError(f"{name} must have the columns {', '.join(_COLUMNS[name])} exactly once")
    rows = {}
    for row in reader:
        key = row["ID"]
        if not key or key in rows:
            raise ValueError(f"{name} has an empty or repeated ID {key!r}")
        rows[key] = row
    return rows


def checked_carriers(client, warehouse, as_of, names, directory):
    shipments = _table(directory, "supplyShipments.csv")
    carriers = _table(directory, "carriers.csv")
    totals = {}
    for task in dispatch_tasks.checked_tasks(client, warehouse, as_of, names):
        if task["kind"] != "trace":
            continue
        sid = task["shipment"]
        row = shipments.get(sid)
        if row is None:
            raise ValueError(f"trace shipment {sid} is not in supplyShipments.csv")
        eta = row["ETA"] or ""
        try:
            if not _STAMP.fullmatch(eta):
                raise ValueError
            datetime.strptime(eta, "%Y-%m-%d %H:%M:%S")
        except ValueError:
            raise ValueError(f"shipment {sid} has a non-canonical ETA {eta!r}") from None
        if row["Status"] != "Shipped" or row["DestinationId"] != warehouse or eta[:10] != task["eta"]:
            raise ValueError(f"shipment {sid} disagrees with the verified trace task on status, destination or ETA")
        carrier_id = row["CarrierID"] or ""
        carrier = carriers.get(carrier_id)
        if carrier is None or carrier["Status"] != "Active" or not carrier["Name"]:
            raise ValueError(f"shipment {sid} has an unknown or inactive carrier {carrier_id!r}")
        for part in task["parts"]:
            entry = totals.setdefault((part["sku"], carrier_id), {
                "sku": part["sku"], "carrier_id": carrier_id, "carrier_name": carrier["Name"], "units": 0,
                "shipments": set(), "source": "official_csv"})
            entry["units"] += part["units"]
            entry["shipments"].add(sid)
    result = [dict(entry, shipments=sorted(entry["shipments"])) for entry in totals.values()]
    return sorted(result, key=lambda e: (e["sku"], -e["units"], e["carrier_id"]))
