"""Explain whether an open warehouse order lacks eligible stock or competes for it."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path

from rushproof import baseline
from rushproof.report import plan_summary, validate_snapshot


def json_sha256(value):
    """Hash sorted compact JSON using Python's default JSON character escaping."""
    normalized = json.dumps(value, sort_keys=True, separators=(",", ":"))
    return sha256(normalized.encode("utf-8")).hexdigest()


def classify_open_orders(snapshot, plan):
    """Classify unfilled orders using original and post-allocation stock.

    A competition classification describes the reason under the given plan.
    It does not assert that the order can be recovered without displacing others.
    """
    summary = plan_summary(snapshot, plan)
    orders, lots, deadlines, stock_dates, _, _ = validate_snapshot(snapshot)
    taken = Counter()
    for allocation in plan:
        taken[allocation["lot_id"]] += allocation["quantity"]

    lots_by_sku = defaultdict(list)
    for lot_id, (available, expires) in stock_dates.items():
        lot = lots[lot_id]
        lots_by_sku[lot["sku"]].append((expires, lot_id, available, lot["quantity"]))
    for sku_lots in lots_by_sku.values():
        sku_lots.sort()

    rows = []
    for order_id in summary["rejected_order_ids"]:
        ship_by, cutoff = deadlines[order_id]
        components = []
        original_short = False
        residual_short = False
        for sku, required in sorted(orders[order_id]["demand"].items()):
            counts = dict(original_eligible=0, remaining_eligible=0, arrives_after_ship=0, validity_excluded=0)
            next_lot = None
            for expires, lot_id, available, quantity in lots_by_sku[sku]:
                if available > ship_by:
                    counts["arrives_after_ship"] += quantity
                elif expires <= cutoff:
                    counts["validity_excluded"] += quantity
                else:
                    remaining = quantity - taken[lot_id]
                    counts["original_eligible"] += quantity
                    counts["remaining_eligible"] += remaining
                    if remaining and next_lot is None:
                        next_lot = {"id": lot_id, "expires_on": expires.isoformat(), "remaining": remaining}
            original_short |= counts["original_eligible"] < required
            residual_short |= counts["remaining_eligible"] < required
            components.append({"sku": sku, "required": required, **counts, "next_eligible_lot": next_lot})
        classification = "structural_shortage" if original_short else (
            "allocation_competition" if residual_short else "unallocated_with_eligible_stock"
        )
        rows.append({
            "order_id": order_id,
            "ship_by": ship_by.isoformat(),
            "expiry_cutoff_exclusive": cutoff.isoformat(),
            "classification": classification,
            "components": components,
        })

    return {
        "snapshot": {
            "as_of": snapshot["as_of"],
            "sha256": json_sha256({key: value for key, value in snapshot.items() if key != "source"}),
        },
        "orders": len(orders),
        "complete_orders": summary["complete_orders"],
        "unfilled_by_class": dict(sorted(Counter(row["classification"] for row in rows).items())),
        "unfilled": rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--priority-sku", help="Same-date scarcity tie-break used in the FEFO reference")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    snapshot = json.loads(args.snapshot.read_text(encoding="utf-8"))
    plan = baseline.allocate(snapshot, priority_sku=args.priority_sku)
    result = classify_open_orders(snapshot, plan)
    result["source"] = snapshot.get("source", {"kind": "provided-json", "name": args.snapshot.name})
    result["fefo_priority_sku"] = args.priority_sku
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
