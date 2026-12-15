"""Reconcile distinct delivered shipments and sample the most recent late arrivals."""

from collections import defaultdict
from datetime import date


MAX_SHIPMENTS = 5


class EvidenceError(ValueError):
    """Shipment evidence and verified KPI counts cannot be reconciled."""


def text(value):
    if not isinstance(value, str) or not value or value != value.strip():
        raise EvidenceError("Expected a non-empty, trimmed identifier")
    return value


def day(value):
    try:
        parsed = date.fromisoformat(value)
    except (TypeError, ValueError) as exc:
        raise EvidenceError("Expected a valid civil calendar day") from exc
    if parsed.isoformat() != value:
        raise EvidenceError("Expected a calendar day in YYYY-MM-DD format")
    return parsed


def build_evidence(rows, performance, warehouse):
    """Build a read-only excerpt for each supplier with exact counts from the verified KPI."""
    try:
        return _build_evidence(rows, performance, text(warehouse))
    except (KeyError, TypeError) as exc:
        raise EvidenceError("Incomplete shipment evidence or KPI reference") from exc


def _build_evidence(rows, performance, warehouse):
    cutoff = day(performance["as_of"])
    expected = {}
    for supplier in performance["suppliers"]:
        supplier_id = text(supplier["supplier_id"])
        counts = {name: supplier[name] for name in ("eligible", "on_time", "late")}
        if supplier_id in expected or any(type(count) is not int or count < 0 for count in counts.values()):
            raise EvidenceError("Duplicate supplier or invalid KPI counts")
        expected[supplier_id] = counts

    shipments = {}
    for row in rows:
        shipment_id = text(row["shipment_id"])
        supplier_id = text(row["supplier_id"])
        purchase_order = text(row["purchase_order_id"])
        committed = day(row["committed_on"])
        delivered = day(row["delivered_on"]) if row["delivered_on"] is not None else None
        if supplier_id not in expected or (delivered is not None and delivered > cutoff):
            raise EvidenceError("Shipment is outside the verified supplier snapshot")
        identity = (supplier_id, committed, delivered)
        previous, purchase_orders = shipments.setdefault(shipment_id, (identity, set()))
        if previous != identity:
            raise EvidenceError("Conflicting supplier or dates for a shipment")
        purchase_orders.add(purchase_order)

    delivered_count = defaultdict(int)
    late_shipments = defaultdict(list)
    for shipment_id, ((supplier_id, committed, delivered), purchase_orders) in shipments.items():
        if delivered is None:
            continue
        delivered_count[supplier_id] += 1
        if delivered > committed:
            late_shipments[supplier_id].append((shipment_id, delivered, committed, purchase_orders))

    result = {}
    for supplier_id, reference in expected.items():
        late = late_shipments[supplier_id]
        eligible = delivered_count[supplier_id]
        counts = {"eligible": eligible, "on_time": eligible - len(late), "late": len(late)}
        if counts != reference:
            raise EvidenceError(f"Delivery evidence for {supplier_id} differs from the verified KPI")
        sample = sorted(late, key=lambda row: (-row[1].toordinal(), row[0]))[:MAX_SHIPMENTS]
        result[supplier_id] = {
            "status": "ready", "supplier_id": supplier_id,
            "as_of": cutoff.isoformat(), "warehouse_id": warehouse, "counts": counts,
            "shipments": [
                {
                    "shipment_id": shipment_id, "purchase_order_ids": sorted(purchase_orders),
                    "committed_on": committed.isoformat(), "delivered_on": delivered.isoformat(),
                    "days_late": (delivered - committed).days,
                }
                for shipment_id, delivered, committed, purchase_orders in sample
            ],
        }
    return result


COUNT_KEYS = ("eligible", "on_time", "late")


def matches_native(performance, evidence, cube):
    """True when a natively verified supplier history agrees, ID by ID, with the saved delivery excerpts.

    A history without native_verification is legacy and is not judged here. Counts must be exact
    integers (no bool), every supplier must appear once in both, and the totals must add up.
    """
    if not isinstance(performance, dict) or "native_verification" not in performance:
        return True
    try:
        native = performance["native_verification"]
        as_of = day(performance["as_of"]).isoformat()
        warehouse = text(native["warehouse_id"])
        count, rows = native["supplier_count"], performance["suppliers"]
        if (native["cube"] != cube or native["as_of"] != as_of or type(count) is not int or count < 1
                or not isinstance(rows, list)
                or not isinstance(evidence, dict) or len(evidence) != len(rows)):
            return False
        totals, seen = dict.fromkeys(COUNT_KEYS, 0), set()
        for row in rows:
            supplier_id = text(row["supplier_id"])
            counts = {key: row[key] for key in COUNT_KEYS}
            if (supplier_id in seen or any(type(value) is not int or value < 0 for value in counts.values())
                    or counts["eligible"] != counts["on_time"] + counts["late"]):
                return False
            seen.add(supplier_id)
            excerpt = evidence.get(supplier_id)
            if not (isinstance(excerpt, dict) and excerpt.get("status") == "ready"
                    and excerpt.get("supplier_id") == supplier_id and excerpt.get("as_of") == as_of
                    and excerpt.get("warehouse_id") == warehouse):
                return False
            saved = excerpt.get("counts")
            if not (isinstance(saved, dict) and set(saved) == set(COUNT_KEYS)
                    and all(type(saved[key]) is int and saved[key] == counts[key] for key in COUNT_KEYS)):
                return False
            for key in COUNT_KEYS:
                totals[key] += counts[key]
        overall = performance["overall"]
        # reconcile_counts reports only suppliers with eligible deliveries.
        eligible_count = sum(row["eligible"] > 0 for row in rows)
        return (set(evidence) == seen and eligible_count == count
                and all(type(overall[key]) is int and overall[key] == totals[key] for key in COUNT_KEYS))
    except (KeyError, TypeError, AttributeError, EvidenceError):
        return False
