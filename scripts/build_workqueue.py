"""Build the blocked-order queue and its read-only review evidence."""

import argparse
import json
from pathlib import Path
import subprocess

from rushproof import dispatch_carriers
from rushproof.frozen_lot import frozen_lot_check
from rushproof.inbound_recovery import PRIORITY_SKU, build_for_order
from rushproof.operator_queue import CAUSES, blocked_components, project
from rushproof.recovery import PreparedRecovery
from rushproof.rescue_certificate import certify_report
from rushproof.triage import json_sha256
from sco.terminal import TerminalConfig, TerminalSQLClient
from scripts.build_supplier_coverage import (
    coverage_case, pending_by_sku, read_supplier_names, receipt_performance,
)
from scripts.build_triage_scenarios import WAREHOUSE


def order_case(cert, supplier_available, *, snapshot=None):
    order_id, ship_by = cert["order_id"], cert["ship_by"]
    blocked = blocked_components(cert)
    structural = cert["classification"] == "structural_shortage"
    # Use a component that actually exhibits the basket's stated cause.
    measure = "short_at_origin" if structural else "short_after_allocation"
    item = min(
        (part for part in blocked if part[measure] > 0),
        key=lambda part: (-part[measure], part["sku"]),
    )
    sku = item["sku"]
    cutoff = cert["expiry_cutoff_exclusive"]
    evidence = [
        {"id": "demand", "label": "Basket requirements",
         "detail": f"This order requires {item['required']} units of {sku} by {ship_by}."},
        {"id": "validity", "label": "Shelf-life boundary",
         "detail": f"A replacement lot must expire after {cutoff}."},
        {"id": "allocation", "label": "Before and after the pick plan",
         "detail": f"{sku}: {item['eligible_at_origin']} eligible before the plan; "
                   f"{item['eligible_after_allocation']} left after it."},
        {"id": "release_certificate", "label": "Eligible stock still short after the pick plan",
         "detail": ", ".join(f"{part['short_after_allocation']} × {part['sku']}" for part in blocked) + "."},
    ]
    if structural:
        title = "Eligible stock shortage"
        reason = "At least one ingredient lacks enough eligible stock before the pick plan."
        action_id = "escalate_fresh_supply"
        action = "Confirm enough eligible fresh stock for every short ingredient. Keep the basket on hold."
    else:
        title = "Stock already assigned"
        reason = "Eligible stock was available before the plan. Other orders now hold some of the required units."
        action_id = "review_allocation"
        action = "Review the allocations for this basket and protect orders already assigned stock."
    scenario = {
        "id": order_id, "title": title, "focus": "Choose a safe next action for this blocked order.",
        "description": f"Review the stock and allocation evidence for order {order_id}, due {ship_by}.",
        "plain_reason": reason, "certificate": cert, "evidence": evidence,
        "supplier_available": supplier_available,
        "lot_query": {"sku": sku, "warehouse": WAREHOUSE, "as_of": ship_by},
        "candidates": [
            {"id": action_id, "label": action, "priority": 1,
             "evidence_ids": ["demand", "validity", "allocation", "release_certificate"]},
            {"id": "hold_for_manual_review", "label": "Keep the basket on hold for manual review",
             "priority": 2, "evidence_ids": ["demand", "release_certificate"]},
        ],
    }
    frozen = frozen_lot_check(snapshot, scenario["lot_query"])
    if frozen is not None and frozen["cutoff_exclusive"] == cutoff:
        scenario["frozen_lot_check"] = frozen
    return {**scenario, "sha256": json_sha256(scenario)}


def build(report, client, supplier_names=None, *, snapshot=None, guarded_capacity=False):
    names = supplier_names or {}
    as_of = report["snapshot"]["as_of"]
    certs = {cert["order_id"]: cert for cert in certify_report(report)["certificates"]
             if cert["classification"] in CAUSES}
    pending = pending_by_sku(client, WAREHOUSE, names)
    suppliers = {}
    for order_id, cert in certs.items():
        blocked = blocked_components(cert)
        if len(blocked) == 1:
            sku = blocked[0]["sku"]
            suppliers[order_id] = coverage_case(cert, WAREHOUSE, as_of, pending.get(sku, []), names)
    queue = project(report, supplier_order_ids=suppliers)
    inbound_recovery = {}
    if snapshot is not None:
        prepared = PreparedRecovery(snapshot, priority_sku=PRIORITY_SKU, protected_order_ids=None)
        if snapshot.get("as_of") != as_of or prepared.snapshot_sha256 != queue["snapshot"]["sha256"]:
            raise ValueError("Inbound recovery snapshot does not match the order queue")
        for order_id, supplier in suppliers.items():
            scenarios = build_for_order(snapshot, certs[order_id], supplier,
                                        protected_order_ids=prepared.protected_order_ids, prepared=prepared,
                                        pending=pending, warehouse=WAREHOUSE, guarded_capacity=guarded_capacity)
            if scenarios is not None:
                inbound_recovery[order_id] = scenarios
    return {
        "queue": queue,
        "cases": {
            row["order_id"]: order_case(certs[row["order_id"]], row["supplier_available"], snapshot=snapshot)
            for row in queue["orders"]
        },
        "suppliers": suppliers,
        "inbound_recovery": inbound_recovery,
        "supplier_performance": receipt_performance(client, WAREHOUSE, as_of, names),
    }


def carrier_rows(client, as_of, names, supplier_names_path):
    """Verified carrier rows for overdue purchase shipments, or None when they cannot be verified."""
    if supplier_names_path is None:
        return None
    try:
        return dispatch_carriers.checked_carriers(client, WAREHOUSE, as_of, names, Path(supplier_names_path).parent)
    except (ValueError, OSError, RuntimeError, subprocess.SubprocessError):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--docker-context", default="default")
    parser.add_argument("--container", required=True)
    parser.add_argument("--supplier-names", type=Path)
    parser.add_argument("--snapshot", type=Path)
    parser.add_argument("--guarded-capacity", action="store_true",
                        help="test eligible-capacity allocation only when neither coverage nor expiry risk worsens")
    args = parser.parse_args()
    if args.guarded_capacity and args.snapshot is None:
        parser.error("--guarded-capacity requires --snapshot")
    client = TerminalSQLClient(TerminalConfig.for_target(args.docker_context, args.container))
    snapshot = json.loads(args.snapshot.read_text(encoding="utf-8")) if args.snapshot else None
    report = json.loads(args.report.read_text(encoding="utf-8"))
    names = read_supplier_names(args.supplier_names)
    workqueue = build(report, client, names, snapshot=snapshot, guarded_capacity=args.guarded_capacity)
    rows = carrier_rows(client, report["snapshot"]["as_of"], names, args.supplier_names)
    if rows is not None:
        workqueue["carrier_rows"] = rows
    args.output.write_text(json.dumps(workqueue, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
