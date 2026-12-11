"""Verify the saved strict-policy risk alternative against a locally exported SCO snapshot."""
from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.oracle import score_plan
from rushproof.recovery import residual_snapshot
from rushproof.recovery_verify import verify
from tools.build_judge_promise_receipt import canonical_digest, verify_export


def read_json(path: Path) -> dict:
    return json.loads(path.read_bytes())


def verify_risk_alternative(snapshot, baseline, paired, receipt):
    verified_paired = verify_export(snapshot, baseline, paired)
    identity = ("snapshot_sha256", "case_id", "source_commit", "receipt", "policy")
    if (
        receipt["kind"] != "rushproof_strict_risk_alternative_v1"
        or receipt["physical_expiry_confirmed"] is not False
        or any(receipt[field] != paired[field] for field in identity)
    ):
        raise ValueError("Strict policy, source, snapshot, target or hypothetical receipt differs.")

    stock = {**snapshot, "min_shelf_life_days": 21}
    scenario = {**stock, "lots": [*stock["lots"], receipt["receipt"]]}
    protected = set(baseline["protected_order_ids"])
    original = allocate(stock, priority_sku=PRIORITY_SKU)
    fixed = [line for line in original if line["order_id"] in protected]
    due_date = {row["id"]: row["ship_by"] for row in stock["orders"]}
    fefo = fixed + allocate(
        residual_snapshot(scenario, fixed, set(due_date) - protected), priority_sku=PRIORITY_SKU
    )
    alternative = receipt["allocations"]
    problems = verify(scenario, original, alternative, protected)
    if problems:
        raise ValueError("Invalid allocation: " + "; ".join(problems))
    if canonical_digest(alternative) != receipt["allocation_sha256"]:
        raise ValueError("Allocation digest mismatch.")

    fefo_ids = {line["order_id"] for line in fefo}
    paired_ids = {line["order_id"] for line in paired["alternative"]["allocations"]}
    chosen_ids = {line["order_id"] for line in alternative}
    fefo_count, fefo_risk = score_plan(scenario, fefo)
    chosen_count, chosen_risk = score_plan(scenario, alternative)
    _, paired_risk = score_plan(scenario, paired["alternative"]["allocations"])

    def dated(ids):
        return [{"id": oid, "ship_by": due_date[oid]}
                for oid in sorted(ids, key=lambda oid: (due_date[oid], oid))]

    lost = fefo_ids - chosen_ids
    lost_by_date = Counter(due_date[oid] for oid in lost)
    paired_losses_by_date = Counter(due_date[oid] for oid in fefo_ids - paired_ids)
    outcomes = {
        "complete_orders": chosen_count,
        "fefo_complete_orders": fefo_count,
        "kept_fefo_promises": len(chosen_ids & fefo_ids),
        "protected_orders": len(protected),
        "target_complete": receipt["case_id"] in chosen_ids,
        "fefo_units_at_risk": fefo_risk,
        "paired_units_at_risk": paired_risk,
        "alternative_units_at_risk": chosen_risk,
        "delta_units_at_risk_vs_fefo": chosen_risk - fefo_risk,
        "delta_units_at_risk_vs_public_paired": chosen_risk - paired_risk,
        "fefo_losses_by_date": dict(sorted(lost_by_date.items())),
        "paired_only_orders": dated(paired_ids - chosen_ids),
        "risk_alternative_only_orders": dated(chosen_ids - paired_ids),
    }
    if (
        outcomes != receipt["outcomes"]
        or chosen_count != verified_paired["orders"]
        or outcomes["kept_fefo_promises"] != verified_paired["kept_fefo"]
        or not outcomes["target_complete"]
        or not chosen_risk < paired_risk
        or lost_by_date != paired_losses_by_date
    ):
        raise ValueError("Risk, whole-order coverage, FEFO promises or per-date losses disagree.")
    return outcomes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--root", type=Path, default=Path("judge-demo"))
    parser.add_argument("--receipt", type=Path,
                        default=Path("docs/evidence/strict-risk-alternative.json"))
    args = parser.parse_args()
    reference = args.root / "receipts"
    print(json.dumps(verify_risk_alternative(
        read_json(args.snapshot), read_json(reference / "strict.json"),
        read_json(reference / "paired-promises.json"), read_json(args.receipt)
    ), indent=2))


if __name__ == "__main__":
    main()
