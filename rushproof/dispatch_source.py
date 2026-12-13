"""Origin check for the dispatch query (contract v1). Simulation only, read only, standard library.

checked_dispatch() and checked_dispatch_many() read through a recorder (dispatch_check.read_dispatch, the same
two queries build_dispatch uses), then projects the two answers the
database actually returned into three canonical sets and compares their SHA-256 with digests pinned here for the
published replay scope (LOC-WARE-001, cut-off 2026-12-11 inclusive, official base 90f15b9):

  orders: [line_id, po_id, supplier_id, warehouse_id, due, line_number, sku, quantity]
  legs:   [shipment_line_id, shipment_id, po_id, line_id, sku, quantity, supplier_id, status, warehouse_id, eta,
           delivered_on]   (the last five come from the shipment header)
  names:  [ID, Name]

Each set: rows sorted by their first field, json.dumps(rows, ensure_ascii=False, separators=(",", ":")).
Dates are "YYYY-MM-DD HH:MM:SS" (a bare date means midnight); blank optional dates become None; quantities and
line numbers are integers; other fields keep their original text. Duplicates, ambiguous dates or quantities, an
unexpected query, a scope without a pin or any digest difference raise ValueError. A shipment line that is
missing a link therefore stays distinguishable from a source that was already corrupted before the query.
No extra query is made, the CSV files are never read at run time and no digest is accepted from the caller.
"""
import hashlib
import json
import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from rushproof import dispatch_check

CONTRACT = "v1"
PINNED_SCOPE = ("LOC-WARE-001", "2026-12-11")
OFFICIAL_BASE = "90f15b90705043aab2cd79092db925acc3604a62"
PINS = {
    # Derived twice from the official CSV (sha256 recorded in scripts/dispatch_reference.py): through the
    # scripts.load_crunchco mapping in SQLite running the real dispatch SQL, and directly in Python. Both agree.
    "orders": ("3a97dd35633f465724404ce87815a96696b9d3b483ec32c5e6d823b92a9f76dc", 2498),
    "legs": ("5578299fba151b6e7781203ebd8c7744c5646fdc5af0e89fbbb454232de977c3", 2629),
    "names": ("6508c9bf1107655619b6b774b5916c5eb78749900fe7aa2e6cad1373aaabcdfd", 6),
}

_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")
_STAMP = re.compile(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}")
_WHOLE = re.compile(r"0|[1-9]\d*")


def _text(value, what, optional=False):
    if value is None and optional:
        return None
    if not isinstance(value, str) or value == "":
        raise ValueError(f"Origin: {what} is not text: {value!r}")
    return value


def _stamp(value, what, optional=False):
    if value is None or value == "":
        if optional:
            return None
        raise ValueError(f"Origin: {what} has no date")
    if isinstance(value, datetime):
        if value.tzinfo is not None or value.microsecond:
            raise ValueError(f"Origin: {what} has an ambiguous date: {value!r}")
        return value.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(value, date):
        return value.strftime("%Y-%m-%d") + " 00:00:00"
    if isinstance(value, str):
        if _STAMP.fullmatch(value):
            datetime.strptime(value, "%Y-%m-%d %H:%M:%S")  # rejects impossible dates
            return value
        if _DAY.fullmatch(value):
            datetime.strptime(value, "%Y-%m-%d")
            return value + " 00:00:00"
    raise ValueError(f"Origin: {what} has an ambiguous date: {value!r}")


def _whole(value, what):
    if isinstance(value, bool):
        raise ValueError(f"Origin: {what} is ambiguous: {value!r}")
    if isinstance(value, int):
        number = value
    elif isinstance(value, str) and _WHOLE.fullmatch(value):
        number = int(value)
    elif isinstance(value, Decimal):
        try:
            if not value.is_finite() or value != value.to_integral_value():
                raise ValueError
        except (InvalidOperation, ValueError):
            raise ValueError(f"Origin: {what} is ambiguous: {value!r}") from None
        number = int(value)
    else:
        raise ValueError(f"Origin: {what} is ambiguous: {value!r}")
    if number < 0:
        raise ValueError(f"Origin: {what} is negative: {value!r}")
    return number


def _normalize_columns(row):
    out = {}
    for key, value in row.items():
        name = str(key).lower()
        if name in out:
            raise ValueError(f"Origin: column {name} appears twice")
        out[name] = value
    return out


def project_orders(rows, warehouse, cutoff):
    out, seen = [], set()
    for raw in rows:
        row = _normalize_columns(raw)
        if row.get("line_id") is None and row.get("po_id") is None:
            continue  # the count-only row of an empty scope carries no purchase line
        if row.get("quantity_uom") != "Each":
            raise ValueError("Origin: purchase quantity unit must be Each")
        line = _text(row.get("line_id"), "purchase line id")
        if line in seen:
            raise ValueError(f"Origin: purchase line {line} is duplicated")
        seen.add(line)
        due = _stamp(row.get("due"), f"due date of {line}")
        place = _text(row.get("warehouse_id"), f"warehouse of {line}")
        if place != warehouse or due[:10] > cutoff:
            raise ValueError(f"Origin: purchase line {line} is outside the scope")
        out.append([line, _text(row.get("po_id"), f"order of {line}"), _text(row.get("supplier_id"), f"supplier of {line}"),
                    place, due, _whole(row.get("line_number"), f"line number of {line}"),
                    _text(row.get("sku"), f"sku of {line}"), _whole(row.get("quantity"), f"quantity of {line}")])
    return sorted(out, key=lambda r: r[0])


def project_legs(rows):
    out, seen = [], set()
    for raw in rows:
        row = _normalize_columns(raw)
        if row.get("quantity_uom") != "Each":
            raise ValueError("Origin: shipment quantity unit must be Each")
        leg = _text(row.get("shipment_line_id"), "shipment line id")
        if leg in seen:
            raise ValueError(f"Origin: shipment line {leg} is duplicated")
        seen.add(leg)
        if _text(row.get("shipment_uid"), "shipment header") != row.get("shipment_id"):
            raise ValueError("Origin: shipment header mismatch")
        out.append([leg, _text(row.get("shipment_id"), f"shipment of {leg}"),
                    _text(row.get("po_id"), f"order of {leg}", optional=True),
                    _text(row.get("line_id"), f"order line of {leg}", optional=True),
                    _text(row.get("sku"), f"sku of {leg}"), _whole(row.get("quantity"), f"quantity of {leg}"),
                    _text(row.get("supplier_id"), f"supplier of {leg}"),
                    _text(row.get("status"), f"status of {leg}"),
                    _text(row.get("warehouse_id"), f"destination of {leg}"),
                    _stamp(row.get("eta"), f"ETA of {leg}", optional=True),
                    _stamp(row.get("delivered_on"), f"delivery of {leg}", optional=True)])
    return sorted(out, key=lambda r: r[0])


def project_names(names):
    if not isinstance(names, dict):
        raise ValueError("Origin: supplier names must be a mapping")
    return sorted(([_text(k, "supplier id"), _text(v, f"name of {k}")] for k, v in names.items()), key=lambda r: r[0])


def digest(rows):
    return hashlib.sha256(json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


class _Recorder:
    def __init__(self, client):
        self.client, self.calls = client, []

    def query(self, sql, parameters):
        rows = [dict(r) for r in self.client.query(sql, parameters)]
        self.calls.append((sql, list(parameters), rows))
        return rows


def projections(calls, warehouse, cutoff):
    """Splits the two recorded answers of build_dispatch into the v1 sets (no new query)."""
    purchase, shipment = dispatch_check._sql(dispatch_check.PURCHASE_LINES), dispatch_check._sql(dispatch_check.SHIPMENT_LINES)
    if [sql for sql, _, _ in calls] != [purchase, shipment]:
        raise ValueError("Origin: build_dispatch did not run exactly its two known queries")
    return {"orders": project_orders(calls[0][2], warehouse, cutoff), "legs": project_legs(calls[1][2])}


def _skus(skus):
    if not isinstance(skus, (list, tuple)) or not skus:
        raise ValueError("skus must be a non-empty list or tuple")
    for value in skus:
        if not isinstance(value, str) or not value or value != value.strip():
            raise ValueError(f"Invalid SKU: {value!r}")
    if len(set(skus)) != len(skus):
        raise ValueError("Repeated SKU")
    return tuple(skus)


def _checked_snapshot(client, warehouse, as_of, names):
    """Validates scope and names before any read, reads once, verifies the origin once."""
    cutoff = date.fromisoformat(str(as_of)).isoformat()
    if (warehouse, cutoff) != PINNED_SCOPE:
        raise ValueError(f"Origin: no pinned source for {warehouse} at {cutoff}; only {PINNED_SCOPE} can be verified")
    supplier_rows = project_names(names)
    recorder = _Recorder(client)
    snapshot = dispatch_check.read_dispatch(recorder, warehouse, cutoff)
    sets = projections(recorder.calls, warehouse, cutoff)
    sets["names"] = supplier_rows
    for name, rows in sets.items():
        expected, count = PINS[name]
        if digest(rows) != expected or len(rows) != count:
            raise ValueError(f"Origin: {name} differ from the published base ({len(rows)} rows, expected {count})")
    return snapshot, dict(supplier_rows)


def checked_dispatch(client, warehouse, as_of, sku, names):
    sku = dispatch_check._id(sku, "sku")  # unchanged unit contract, validated before the first read
    snapshot, labels = _checked_snapshot(client, warehouse, as_of, names)
    return dispatch_check.render_dispatch(snapshot, sku, labels)


def checked_dispatch_many(client, warehouse, as_of, skus, names):
    """Same receipts as checked_dispatch for each SKU, in input order, from one read (two queries) and one
    origin check. Invalid SKUs raise before the first read; any read or origin failure raises without receipts."""
    skus = _skus(skus)
    snapshot, labels = _checked_snapshot(client, warehouse, as_of, names)
    return {sku: dispatch_check.render_dispatch(snapshot, sku, labels) for sku in skus}
