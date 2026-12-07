"""Order queue envelope for GET /api/order-queue (Claude, IS50-QUEUE-A).

``project(report, *, supplier_order_ids=())`` turns a
``rushproof.triage.classify_open_orders`` report into::

    {"snapshot": {"as_of", "sha256"},
     "orders": [{"order_id", "ship_by", "cause", "shortfall_sku_count",
                 "supplier_available"}],
     "omitted_by_class": {...}}

Every row is first re-checked by ``rescue_certificate.certify_report``, so a
report with contradictory counts, duplicate SKUs, a cutoff before the ship
date or a repeated order id is refused instead of being queued.

Only the two blocking causes are queued: ``structural_shortage`` and
``allocation_competition``. Rows where eligible stock was left
(``unallocated_with_eligible_stock``) are not a stock problem; they are
counted in ``omitted_by_class`` and never shown as shortages.

``shortfall_sku_count`` counts every ingredient blocked in the current plan.
``supplier_available`` is true only when the caller says supplier coverage
was built for that order *and* exactly one SKU is short, the only case the
supplier view supports. Nothing else from the certificate is exposed.

Order: ``ship_by`` ascending, then ``order_id``.
"""

from __future__ import annotations

import re
from datetime import date

from rushproof.rescue_certificate import certify_report

__all__ = ["CAUSES", "blocked_components", "project"]

CAUSES = ("structural_shortage", "allocation_competition")
_SHA256 = re.compile(r"^[0-9a-f]{64}$")


def _snapshot(report):
    snap = report.get("snapshot") if isinstance(report, dict) else None
    if not isinstance(snap, dict):
        raise ValueError("report.snapshot is required")
    as_of, digest = snap.get("as_of"), snap.get("sha256")
    try:
        if not isinstance(as_of, str) or date.fromisoformat(as_of).isoformat() != as_of:
            raise ValueError
    except ValueError:
        raise ValueError("report.snapshot.as_of must be YYYY-MM-DD") from None
    if not isinstance(digest, str) or not _SHA256.match(digest):
        raise ValueError("report.snapshot.sha256 must be 64 lowercase hex characters")
    return {"as_of": as_of, "sha256": digest}


def blocked_components(certificate):
    """Include shortages at origin and shortages introduced by the pick plan."""
    return [part for part in certificate["components"] if part["short_after_allocation"] > 0]


def project(report, *, supplier_order_ids=()):
    snapshot = _snapshot(report)
    if isinstance(supplier_order_ids, (str, bytes)):
        raise ValueError("supplier_order_ids must be a collection of order ids")
    suppliers = set(supplier_order_ids)

    certified = certify_report(report)  # validates every row and the class counts
    queue, omitted = [], {}
    for cert in certified["certificates"]:
        if cert["ship_by"] < snapshot["as_of"]:
            raise ValueError(f"{cert['order_id']}: ship_by is before the snapshot date")
        cause = cert["classification"]
        if cause not in CAUSES:
            omitted[cause] = omitted.get(cause, 0) + 1
            continue
        count = len(blocked_components(cert))
        if count == 0:
            raise ValueError(f"{cert['order_id']}: blocked order without a positive shortfall")
        queue.append({
            "order_id": cert["order_id"],
            "ship_by": cert["ship_by"],
            "cause": cause,
            "shortfall_sku_count": count,
            "supplier_available": cert["order_id"] in suppliers and count == 1,
        })
    unknown = suppliers - {row["order_id"] for row in queue}
    if unknown:
        raise ValueError(f"supplier coverage given for orders not in the queue: {sorted(unknown)}")
    queue.sort(key=lambda row: (row["ship_by"], row["order_id"]))
    return {"snapshot": snapshot, "orders": queue, "omitted_by_class": dict(sorted(omitted.items()))}
