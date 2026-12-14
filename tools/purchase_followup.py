"""Purchase follow-up by order (offline simulation over the verified 11 December snapshot).

python3 -m tools.purchase_followup --dataset PATH --as-of 2026-12-25 [--order FULL_ORDER_ID [--brief]]

Reads the five official CSV files through scripts.dispatch_reference (hashes are verified first) and splits every
purchase line with rushproof.dispatch_balance.partition. It lists only incomplete orders. One order can need more
than one action: "mixed" marks orders with unlinked units and also units on a shipment, so queues are not summed.
Units of different SKUs are never added together. Nothing is sent, scheduled or promised.
"""
from __future__ import annotations

import argparse
from datetime import date
import hashlib
import json
import sys

from rushproof import dispatch_balance
from scripts import dispatch_reference

SNAPSHOT_DATE = "2026-12-11"
ALLOWED_DAYS = (SNAPSHOT_DATE, "2026-12-25")
WAREHOUSE = "LOC-WARE-001"
INSTRUCTIONS = {
    "trace": "ETA is before the review day: ask the carrier or supplier where this shipment is.",
    "watch": "ETA is on or after the review day: check it at receiving when it arrives.",
    "unassigned": "No shipment line accounts for these units: reconcile the link with the supplier. "
                  "Do not ask for a new shipment.",
}
LIMITS = ("Simulation. 2026-12-25 reuses the 11 December snapshot with no new deliveries, so trace there means "
          "the announced ETA has passed in this projection, not a confirmed delay. No stock, dispatch or carrier "
          "is inferred.")


def build_report(directory, as_of, order=None):
    if as_of not in ALLOWED_DAYS:
        raise ValueError(f"as_of must be one of {', '.join(ALLOWED_DAYS)}, got {as_of!r}")
    if order is not None and (not isinstance(order, str) or not order or order != order.strip()):
        raise ValueError(f"order must be a full order id, got {order!r}")
    rows = dispatch_reference.build_reference_rows(directory, warehouse=WAREHOUSE, cutoff=date.fromisoformat(as_of))
    # Purchase header from the verified lines: supplier to contact and the requested delivery day.
    headers = {}
    for _line, po_id, supplier_id, _place, due, _number, _sku, _units in rows["orders"]:
        header = {"supplier_id": supplier_id, "requested_delivery_date": due[:10]}
        if headers.setdefault(po_id, header) != header:
            raise ValueError(f"order {po_id} has lines with different supplier or requested delivery date")
    by_po = {}
    for item in dispatch_balance.partition(rows["orders"], rows["legs"], warehouse=WAREHOUSE, as_of=as_of):
        if item["received"] < item["ordered"]:
            by_po.setdefault(item["po"], []).append(item)
    if order is not None:
        if order not in by_po:
            raise ValueError(f"order {order} is not an incomplete order on {as_of} (exact id required)")
        by_po = {order: by_po[order]}
    orders = []
    summary = {"incomplete_orders": 0, "linked_only": 0, "unassigned_only": 0, "mixed": 0}
    for po in sorted(by_po):
        lines = sorted(by_po[po], key=lambda entry: entry["line"])
        has_unassigned = any(entry["unassigned"] for entry in lines)
        has_shipment = any(entry["trace"] or entry["watch"] for entry in lines)
        mixed = has_unassigned and has_shipment
        summary["incomplete_orders"] += 1
        summary["mixed" if mixed else "unassigned_only" if has_unassigned else "linked_only"] += 1
        orders.append({"po": po, **headers[po], "mixed": mixed, "lines": lines})
    return {
        "snapshot_date": SNAPSHOT_DATE,
        "as_of": as_of,
        "projection": as_of != SNAPSHOT_DATE,
        "warehouse": WAREHOUSE,
        "summary": summary,
        "instructions": INSTRUCTIONS,
        "limits": LIMITS,
        "orders": orders,
    }


def render_json(report):
    """The default output: exact bytes written to stdout, LF line ending."""
    return json.dumps(report, indent=1, sort_keys=True) + "\n"


def render_brief(report):
    """Short English reading of one order, ending with the SHA-256 of its default JSON output."""
    if len(report["orders"]) != 1:
        raise ValueError("--brief needs exactly one order")
    order = report["orders"][0]
    if report["projection"]:
        first = f"Projection {report['as_of']} (no new receipts since snapshot {report['snapshot_date']})"
    else:
        first = f"Snapshot {report['as_of']}"
    out = [first, f"PO {order['po']} supplier {order['supplier_id']} requested delivery {order['requested_delivery_date']}"]
    for entry in order["lines"]:
        out.append(f"Line {entry['line']} {entry['sku']}: ordered {entry['ordered']}, received {entry['received']}")
        for leg in entry["open_legs"]:
            out.append(f"  {leg['action'].capitalize()} {leg['units']} units: shipment {leg['shipment']}, ETA {leg['eta']}")
        if entry["unassigned"]:
            out.append(f"  Reconcile {entry['unassigned']} units with {order['supplier_id']}: no shipment line is linked. "
                       "Do not request a new shipment because of the missing link alone.")
    digest = hashlib.sha256(render_json(report).encode("utf-8")).hexdigest()
    out.append(f"SHA-256 {digest}")
    return "\n".join(out) + "\n"


def emit(text):
    """Write UTF-8 with LF only. A real stdout gets raw bytes, so no platform newline translation changes the
    digest. A text-only stream (StringIO in tests) gets the same text."""
    buffer = getattr(sys.stdout, "buffer", None)
    if buffer is None:
        sys.stdout.write(text)
        return
    sys.stdout.flush()
    buffer.write(text.encode("utf-8"))
    buffer.flush()


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python3 -m tools.purchase_followup", description=__doc__.splitlines()[0])
    parser.add_argument("--dataset", required=True, help="folder with the official SCO CSV files")
    parser.add_argument("--as-of", required=True, choices=ALLOWED_DAYS)
    parser.add_argument("--order", help="one full purchase order id")
    parser.add_argument("--brief", action="store_true", help="short English text for the --order purchase")
    args = parser.parse_args(argv)
    if args.brief and args.order is None:
        print("purchase_followup: --brief needs --order with one full purchase order id", file=sys.stderr)
        return 2
    try:
        report = build_report(args.dataset, args.as_of, args.order)
        text = render_brief(report) if args.brief else render_json(report)
    except (ValueError, OSError, KeyError) as error:
        print(f"purchase_followup: {error}", file=sys.stderr)
        return 1
    emit(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
