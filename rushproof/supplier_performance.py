"""Supplier on-time KPI from purchase shipments (Claude, IS50-SUPPLIER-A).

Standard library only. ``performance(shipments, *, as_of)`` returns
``{overall, suppliers, exclusions, excluded_shipment_ids}``.

Counting rule, one count per unique shipment:

* counted only when ``status`` is Delivered (case and surrounding spaces
  ignored), ``delivered_on`` is on or before ``as_of`` and ``committed_on``
  exists;
* on time when ``delivered_on <= committed_on`` (same day is on time),
  late otherwise.

Nothing is imputed. An ETA, if present on a record, is never used as a
commitment or a delivery date. A missing date is an exclusion, never a delay.
Every excluded shipment is counted under exactly one reason, checked in this
order: duplicate/conflicting id, missing id, missing supplier, not delivered
(split by whether the commitment has already passed, so open overdue
shipments stay visible), missing or invalid delivery date, delivered after
``as_of``, missing or invalid commitment.

Every supplier present in the input is listed, even with ``eligible == 0``.
"""

from __future__ import annotations

from datetime import date

__all__ = ["REASONS", "performance"]

REASONS = (
    "conflicting_duplicate_id",
    "duplicate_record",
    "missing_shipment_id",
    "missing_supplier",
    "not_delivered",
    "not_delivered_past_commitment",
    "missing_delivery_date",
    "invalid_delivery_date",
    "delivered_after_as_of",
    "missing_commitment",
    "invalid_commitment",
)


def _parse(value):
    """Return (date, ok). None -> (None, True); bad text -> (None, False)."""
    if value is None:
        return None, True
    if not isinstance(value, str):
        return None, False
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        return None, False
    return (parsed, True) if parsed.isoformat() == value else (None, False)


def _text(value):
    return value.strip() if isinstance(value, str) and value.strip() else None


def performance(shipments, *, as_of):
    cutoff, ok = _parse(as_of)
    if cutoff is None or not ok:
        raise ValueError("as_of must be a YYYY-MM-DD date")
    if not isinstance(shipments, list) or not all(isinstance(s, dict) for s in shipments):
        raise ValueError("shipments must be a list of objects")

    excluded = {reason: [] for reason in REASONS}

    # 1. One record per shipment id. Identical copies collapse; conflicting copies are all excluded.
    by_id, order = {}, []
    for record in shipments:
        sid = _text(record.get("id"))
        if sid is None:
            excluded["missing_shipment_id"].append(None)
            continue
        if sid not in by_id:
            by_id[sid] = [record]
            order.append(sid)
        else:
            by_id[sid].append(record)
    unique = []
    for sid in order:
        copies = by_id[sid]
        if any(copy != copies[0] for copy in copies[1:]):
            excluded["conflicting_duplicate_id"].append(sid)
            continue
        excluded["duplicate_record"].extend([sid] * (len(copies) - 1))
        unique.append((sid, copies[0]))

    suppliers = {}
    totals = {"eligible": 0, "on_time": 0, "late": 0}
    for sid, record in unique:
        supplier_id = _text(record.get("supplier_id"))
        if supplier_id is None:
            excluded["missing_supplier"].append(sid)
            continue
        row = suppliers.setdefault(supplier_id, {
            "supplier_id": supplier_id, "supplier_name": _text(record.get("supplier_name")),
            "eligible": 0, "on_time": 0, "late": 0, "_names": set(),
        })
        if _text(record.get("supplier_name")):
            row["_names"].add(_text(record.get("supplier_name")))

        committed, committed_ok = _parse(record.get("committed_on"))
        status = _text(record.get("status"))
        if status is None or status.casefold() != "delivered":
            past = committed_ok and committed is not None and committed < cutoff
            excluded["not_delivered_past_commitment" if past else "not_delivered"].append(sid)
            continue
        delivered, delivered_ok = _parse(record.get("delivered_on"))
        if not delivered_ok:
            excluded["invalid_delivery_date"].append(sid)
            continue
        if delivered is None:
            excluded["missing_delivery_date"].append(sid)
            continue
        if delivered > cutoff:
            excluded["delivered_after_as_of"].append(sid)
            continue
        if not committed_ok:
            excluded["invalid_commitment"].append(sid)
            continue
        if committed is None:
            excluded["missing_commitment"].append(sid)
            continue

        key = "on_time" if delivered <= committed else "late"
        for bucket in (row, totals):
            bucket["eligible"] += 1
            bucket[key] += 1

    rows = []
    for supplier_id in sorted(suppliers):
        row = suppliers[supplier_id]
        names = sorted(row.pop("_names"))
        row["supplier_name"] = row["supplier_name"] or (names[0] if names else None)
        row["name_conflict"] = len(names) > 1
        rows.append(row)

    return {
        "as_of": cutoff.isoformat(),
        "overall": totals,
        "suppliers": rows,
        "exclusions": {reason: len(ids) for reason, ids in excluded.items()},
        "excluded_shipment_ids": {reason: ids for reason, ids in excluded.items() if ids},
    }
