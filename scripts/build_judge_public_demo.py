"""Build the public judge demo data: case.json and one replayable receipt per shelf-life policy.

The same SCO snapshot, the same hypothetical receipt and the same 96 protected order IDs are run under
two readings of the 21-day rule:

* strict:    a lot is eligible when it expires after ship date + 21 days (the published policy);
* inclusive: a lot that expires exactly on ship date + 21 days is also accepted.

Each run goes through PreparedRecovery, so RushProof and FEFO see identical stock and receipt. The lot
lines kept for the protected orders are recomputed under each rule; the receipts record their
fingerprint so the difference is visible. Every total in case.json is read back from its receipt and
re-derived from the snapshot by ``--verify``. Everything is a simulation over the verified snapshot:
no shipment, reservation or SCO change is made.

    python3 -m scripts.build_judge_public_demo --snapshot snapshot.json --context recebimentos.json \\
        --output judge-demo
    python3 -m scripts.build_judge_public_demo --snapshot snapshot.json --context recebimentos.json \\
        --output judge-demo --verify
"""

import argparse
from copy import deepcopy
import json
from pathlib import Path
import sys

from rushproof.baseline import allocate
from rushproof.inbound_recovery import PRIORITY_SKU, scenario_proposal
from rushproof.recovery import PreparedRecovery
from rushproof.triage import json_sha256
from scripts.verify_recovery_receipt import verify_context_against_snapshot


SOURCE_COMMIT = "9634c7482c5ac00b9d0f0780a84ae0042c3c28a4"
CASE_PREFIX = "50e1fd5c"
SCENARIO = "coverage_repair"
POLICIES = (
    # id, minimum shelf life passed to the allocator (expires_on > ship_by + days), accepts day 21
    ("strict", 21, False),
    ("inclusive", 20, True),
)
RECEIPT_URL = "receipts/{}.json"
NOTICE = ("Simulation over the verified SCO snapshot with a hypothetical receipt. No shipment, "
          "reservation or stock change was made.")


def promises(order_ids, ship_by):
    """Exclusive orders as [{id, ship_by}], earliest promise first, then by ID."""
    return [{"id": order_id, "ship_by": ship_by[order_id]}
            for order_id in sorted(order_ids, key=lambda order_id: (ship_by[order_id], order_id))]


def earlier_fefo_only(fefo_only, rushproof_only):
    """FEFO-only orders promised before the earliest RushProof-only order (all of them if none)."""
    if not rushproof_only:
        return len(fefo_only)
    first = rushproof_only[0]["ship_by"]
    return sum(1 for row in fefo_only if row["ship_by"] < first)


def run_policy(snapshot, context, protected_ids, policy_id, minimum_days, accept_day_21):
    """One policy: the simulation, its receipt and its case.json entry."""
    planning = {**deepcopy(snapshot), "min_shelf_life_days": minimum_days}
    planner = PreparedRecovery(planning, priority_sku=PRIORITY_SKU, protected_order_ids=protected_ids)
    proposal = scenario_proposal(context, SCENARIO)
    simulated = planner.simulate(order_id=context["order_id"], proposal=proposal, alternate_coverage=True)
    if simulated["violations"]:
        raise ValueError(f"{policy_id}: the simulation reports violations {simulated['violations']}")
    if tuple(simulated["protected_order_ids"]) != tuple(protected_ids):
        raise ValueError(f"{policy_id}: the protected orders changed")

    ship_by = {order["id"]: order["ship_by"] for order in snapshot["orders"]}
    rushproof_only = promises(simulated["covered_by_candidate_only"], ship_by)
    fefo_only = promises(simulated["covered_by_same_input_fefo_only"], ship_by)
    rushproof_total = simulated["after"]["complete_orders"]
    fefo_total = simulated["same_input_fefo"]["complete_orders"]
    risk_delta = simulated["after"]["remaining_at_risk"] - simulated["same_input_fefo"]["remaining_at_risk"]
    for value in (rushproof_total, fefo_total, risk_delta):
        if type(value) is not int:
            raise ValueError(f"{policy_id}: totals must be whole numbers, got {value!r}")

    protected = set(protected_ids)
    protected_lines = [line for line in allocate(planning, priority_sku=PRIORITY_SKU) if line["order_id"] in protected]
    receipt = {
        "kind": "rushproof_public_judge_receipt",
        "notice": NOTICE,
        "source_commit": SOURCE_COMMIT,
        "case_id": context["order_id"],
        "policy": {"id": policy_id, "minimum_days": 21, "accept_day_21": accept_day_21,
                   "allocator_rule": f"expires_on > ship_by + {minimum_days} days"},
        "snapshot_sha256": json_sha256({k: v for k, v in snapshot.items() if k != "source"}),
        "planning_snapshot_sha256": planner.snapshot_sha256,
        "receipt": proposal["lot"],
        "protected_order_ids": list(protected_ids),
        "protected_lot_lines_sha256": json_sha256(protected_lines),
        "totals": {"rushproof": rushproof_total, "fefo": fefo_total, "risk_delta": risk_delta,
                   "earlier_fefo_only": earlier_fefo_only(fefo_only, rushproof_only)},
        "rushproof_only": rushproof_only,
        "fefo_only": fefo_only,
        "simulation_sha256": simulated["simulation_sha256"],
        "simulation": simulated,
    }
    receipt["receipt_sha256"] = json_sha256({k: v for k, v in receipt.items() if k != "receipt_sha256"})
    entry = {
        "id": policy_id, "minimum_days": 21, "accept_day_21": accept_day_21,
        "rushproof": rushproof_total, "fefo": fefo_total, "risk_delta": risk_delta,
        "earlier_fefo_only": receipt["totals"]["earlier_fefo_only"],
        "rushproof_only": rushproof_only, "fefo_only": fefo_only,
        "receipt_url": RECEIPT_URL.format(policy_id),
        "receipt_sha256": receipt["receipt_sha256"],
        "protected_lot_lines_sha256": receipt["protected_lot_lines_sha256"],
    }
    return entry, receipt


def load_context(path, prefix):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    context = data.get(prefix, data) if isinstance(data, dict) else None
    if not isinstance(context, dict) or not str(context.get("order_id", "")).startswith(prefix):
        raise ValueError(f"No receipt context for case {prefix} in {path}")
    return context


def build(snapshot, context):
    """Return (case, {policy_id: receipt}) for both policies with the same protected order IDs."""
    verify_context_against_snapshot(context, snapshot)
    snapshot_sha256 = json_sha256({k: v for k, v in snapshot.items() if k != "source"})
    if context["snapshot_sha256"] != snapshot_sha256:
        raise ValueError("The receipt context belongs to another snapshot")
    # The published plan's covered orders are the protected IDs for both policies.
    protected_ids = PreparedRecovery(snapshot, priority_sku=PRIORITY_SKU, protected_order_ids=None).protected_order_ids
    entries, receipts = [], {}
    for policy_id, minimum_days, accept_day_21 in POLICIES:
        entry, receipt = run_policy(snapshot, context, protected_ids, policy_id, minimum_days, accept_day_21)
        entries.append(entry)
        receipts[policy_id] = receipt
    lot = receipts["strict"]["receipt"]
    case = {
        "case_id": context["order_id"],
        "source_commit": SOURCE_COMMIT,
        "snapshot_sha256": snapshot_sha256,
        "as_of": snapshot["as_of"],
        "protected_count": len(protected_ids),
        "receipt": {key: lot[key] for key in ("sku", "quantity", "available_on", "expires_on")},
        "notice": NOTICE,
        "policies": entries,
    }
    return case, receipts


def check(case, receipts):
    """Every case.json total must be the one in its receipt; the receipts must be internally intact."""
    entries = case.get("policies")
    if not isinstance(entries, list) or len(entries) != len(POLICIES):
        raise ValueError("case.json must list the strict and inclusive policies in that order")
    protected = None
    for entry, (name, cutoff, accept_day_21) in zip(entries, POLICIES):
        receipt = receipts[name]
        # The exposed minimum is 21 for both rules. Only the allocator offset differs.
        policy = receipt.get("policy")
        for origin, fields in (("case", entry), ("receipt", policy)):
            if (not isinstance(fields, dict) or fields.get("id") != name
                    or type(fields.get("minimum_days")) is not int or fields["minimum_days"] != 21
                    or fields.get("accept_day_21") is not accept_day_21):
                raise ValueError(f"{name}: inconsistent shelf-life policy in {origin}")
        if policy.get("allocator_rule") != f"expires_on > ship_by + {cutoff} days":
            raise ValueError(f"{name}: receipt allocator rule differs from policy")
        body = {k: v for k, v in receipt.items() if k != "receipt_sha256"}
        if json_sha256(body) != receipt["receipt_sha256"] or entry["receipt_sha256"] != receipt["receipt_sha256"]:
            raise ValueError(f"{entry['id']}: receipt fingerprint mismatch")
        if entry["receipt_url"] != RECEIPT_URL.format(entry["id"]):
            raise ValueError(f"{entry['id']}: receipt path must be {RECEIPT_URL.format(entry['id'])}")
        simulated = receipt["simulation"]
        derived = {
            "rushproof": simulated["after"]["complete_orders"],
            "fefo": simulated["same_input_fefo"]["complete_orders"],
            "risk_delta": simulated["after"]["remaining_at_risk"] - simulated["same_input_fefo"]["remaining_at_risk"],
        }
        for key, value in derived.items():
            if entry[key] != value or receipt["totals"][key] != value:
                raise ValueError(f"{entry['id']}: {key} differs between case.json and the receipt")
        if len(entry["rushproof_only"]) != len(simulated["covered_by_candidate_only"]) or \
                len(entry["fefo_only"]) != len(simulated["covered_by_same_input_fefo_only"]):
            raise ValueError(f"{entry['id']}: exclusive orders differ from the simulation")
        for side in ("rushproof_only", "fefo_only"):
            keys = [(row["ship_by"], row["id"]) for row in entry[side]]
            if keys != sorted(keys):
                raise ValueError(f"{entry['id']}: {side} must start with the earliest promise")
        if entry["rushproof"] - entry["fefo"] != len(entry["rushproof_only"]) - len(entry["fefo_only"]):
            raise ValueError(f"{entry['id']}: totals and exclusive orders do not reconcile")
        if receipt["receipt"] != receipts["strict"]["receipt"]:
            raise ValueError("Both policies must use the same hypothetical receipt")
        ids = tuple(receipt["protected_order_ids"])
        if protected is not None and ids != protected:
            raise ValueError("Both policies must protect the same order IDs")
        protected = ids
        if receipt["snapshot_sha256"] != case["snapshot_sha256"] or receipt["source_commit"] != case["source_commit"]:
            raise ValueError(f"{entry['id']}: receipt identity differs from case.json")
    if case["protected_count"] != len(protected):
        raise ValueError("protected_count differs from the receipts")
    return True


def write(case, receipts, output):
    output = Path(output)
    (output / "receipts").mkdir(parents=True, exist_ok=True)
    for policy_id, receipt in receipts.items():
        (output / RECEIPT_URL.format(policy_id)).write_text(json.dumps(receipt, indent=1, sort_keys=True) + "\n",
                                                             encoding="utf-8")
    (output / "case.json").write_text(json.dumps(case, indent=1) + "\n", encoding="utf-8")


def read(output):
    output = Path(output)
    case = json.loads((output / "case.json").read_text(encoding="utf-8"))
    receipts = {}
    for entry in case["policies"]:
        policy_id = entry["id"]
        relative = entry["receipt_url"]
        if policy_id not in {policy[0] for policy in POLICIES} or relative != RECEIPT_URL.format(policy_id):
            raise ValueError(f"Receipt path escapes the expected demo receipts: {relative}")
        receipts[policy_id] = json.loads((output / relative).read_text(encoding="utf-8"))
    return case, receipts


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build or verify the public judge demo data.")
    parser.add_argument("--snapshot", required=True, help="verified SCO planning snapshot (JSON)")
    parser.add_argument("--context", required=True, help="receipt context for the case (JSON)")
    parser.add_argument("--output", required=True, help="judge-demo folder")
    parser.add_argument("--case", default=CASE_PREFIX)
    parser.add_argument("--verify", action="store_true", help="rebuild from the snapshot and compare with --output")
    args = parser.parse_args(argv)
    try:
        snapshot = json.loads(Path(args.snapshot).read_text(encoding="utf-8"))
        case, receipts = build(snapshot, load_context(args.context, args.case))
        check(case, receipts)
        if args.verify:
            saved_case, saved_receipts = read(args.output)
            check(saved_case, saved_receipts)
            if saved_case != case or {k: v["receipt_sha256"] for k, v in saved_receipts.items()} != \
                    {k: v["receipt_sha256"] for k, v in receipts.items()}:
                raise ValueError("The saved demo data differs from a rebuild from this snapshot")
        else:
            write(case, receipts, args.output)
    except (OSError, ValueError, KeyError) as exc:
        print(f"Judge demo data not built: {exc}", file=sys.stderr)
        return 1
    summary = {entry["id"]: [entry["rushproof"], entry["fefo"], entry["risk_delta"], len(entry["rushproof_only"]),
                             len(entry["fefo_only"]), entry["earlier_fefo_only"]] for entry in case["policies"]}
    print(json.dumps({"verified" if args.verify else "written": str(args.output), "case_id": case["case_id"],
                      "snapshot_sha256": case["snapshot_sha256"], "protected_count": case["protected_count"],
                      "rushproof_fefo_risk_only_only_earlier": summary}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
