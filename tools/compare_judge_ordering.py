"""Read-only ablation of basket ordering under the published fixed-reservation contract."""
import argparse
from collections import Counter
from fractions import Fraction
import json
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.oracle import score_plan
from rushproof.recovery import residual_snapshot
from rushproof.recovery_verify import verify
from rushproof.triage import json_sha256
from tools.build_judge_promise_receipt import verify_export


def read(path):
    return json.loads(Path(path).read_text())


def units(order):
    return sum(order["demand"].values())


def ablate(snapshot, receipt, paired):
    policy = receipt["policy"]
    days = policy["minimum_days"] - int(policy["accept_day_21"])
    planning = {**snapshot, "min_shelf_life_days": days}
    stock = {**planning, "lots": [*planning["lots"], receipt["receipt"]]}
    target = receipt["case_id"]
    protected = set(receipt["protected_order_ids"])
    original = allocate(planning, priority_sku=PRIORITY_SKU)
    fixed = [row for row in original if row["order_id"] in protected]
    if len(protected) != 96 or json_sha256(fixed) != receipt["protected_lot_lines_sha256"]:
        raise ValueError(f"{policy['id']}: the published reservations do not replay.")
    due = {order["id"]: order["ship_by"] for order in planning["orders"]}
    remaining = residual_snapshot(stock, fixed, set(due) - protected)
    available = Counter()
    for lot in remaining["lots"]:
        available[lot["sku"]] += lot["quantity"]

    def scarcity(order):
        return sum(Fraction(needed, max(1, available[sku])) for sku, needed in order["demand"].items())

    candidates = {
        "FEFO published": fixed + allocate(remaining, priority_sku=PRIORITY_SKU),
    }
    fefo = candidates["FEFO published"]
    fefo_ids = {line["order_id"] for line in fefo}
    fefo_count, fefo_risk = score_plan(stock, fefo)
    if fefo_count != receipt["totals"]["fefo"]:
        raise ValueError(f"{policy['id']}: the published FEFO count does not replay.")
    orders = remaining["orders"]
    rankers = {
        "earliest date then basket units": lambda o: (o["ship_by"], units(o)),
        "basket units then earliest date": lambda o: (units(o), o["ship_by"]),
        "earliest date then aggregate scarcity": lambda o: (o["ship_by"], scarcity(o)),
        "aggregate scarcity then earliest date": lambda o: (scarcity(o), o["ship_by"]),
        "FEFO identities before uncovered then deadline": lambda o: (o["id"] not in fefo_ids, o["ship_by"]),
    }
    for name, ranker in rankers.items():
        for target_first in (False, True):
            ranked = sorted(orders, key=lambda o: (target_first and o["id"] != target, ranker(o), o["id"]))
            priority = {o["id"]: idx for idx, o in enumerate(ranked)}
            name_with_target = name + ("; target first" if target_first else "")
            candidates[name_with_target] = fixed + allocate(remaining, order_priority=priority)

    if not policy["accept_day_21"]:
        verify_export(snapshot, receipt, paired)
        candidates["RushProof paired alternative"] = paired["alternative"]["allocations"]

    rows = []
    for name, plan in candidates.items():
        errors = verify(stock, original, plan, protected)
        if errors:
            raise ValueError(f"{policy['id']}, {name}: {errors}")
        count, risk = score_plan(stock, plan)
        ids = {line["order_id"] for line in plan}
        if count != len(ids) or not protected <= ids:
            raise ValueError(f"{policy['id']}, {name}: incomplete or missing reserved orders.")
        rows.append({
            "rule": name, "orders": count, "kept_fefo": len(ids & fefo_ids),
            "target": target in ids, "risk_delta_vs_fefo": risk-fefo_risk,
            "lost_fefo_by_deadline": dict(sorted(Counter(due[oid] for oid in fefo_ids - ids).items())),
            "allocation_sha256": json_sha256(plan),
        })
    return {"policy": policy, "fixed_reservations": len(protected), "rows": rows}


def check_pair(snapshot, strict, inclusive):
    """A matched pair shares orders and supply, not the lots chosen under each rule."""
    for key in ("case_id", "source_commit", "receipt", "protected_order_ids"):
        if strict[key] != inclusive[key]:
            raise ValueError(f"Strict and inclusive receipts disagree on {key}.")

    for record, name, accept in ((strict, "strict", False), (inclusive, "inclusive", True)):
        policy = record["policy"]
        days = 20 if accept else 21
        if record["kind"] != "rushproof_public_judge_receipt":
            raise ValueError(f"{name}: expected a public judge receipt.")
        if (policy["id"] != name or policy["accept_day_21"] is not accept
                or policy["minimum_days"] != 21
                or policy["allocator_rule"] != f"expires_on > ship_by + {days} days"):
            raise ValueError(f"Expected the {name} 21-day policy in {name}.json.")
        ids = record["protected_order_ids"]
        simulation = record["simulation"]
        planning = {k: v for k, v in snapshot.items() if k != "source"}
        planning["min_shelf_life_days"] = days
        if not (record["planning_snapshot_sha256"] == simulation["snapshot_sha256"] == json_sha256(planning)):
            raise ValueError(f"{name}: planning snapshot does not match its shelf-life policy.")
        if record["totals"]["rushproof"] != simulation["after"]["complete_orders"]:
            raise ValueError(f"{name}: order count disagrees with the recorded simulation.")
        if (len(ids) != len(set(ids)) or ids != simulation["protected_order_ids"]
                or record["case_id"] != simulation["order_id"]):
            raise ValueError(f"{name}: target or reserved orders disagree with the simulation.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", required=True, type=Path)
    parser.add_argument("--demo-root", type=Path, default=Path("judge-demo"))
    args = parser.parse_args()
    snapshot = read(args.snapshot)
    path = args.demo_root / "receipts"
    strict = read(path / "strict.json")
    inclusive = read(path / "inclusive.json")
    paired = read(path / "paired-promises.json")
    digest = json_sha256({key: value for key, value in snapshot.items() if key != "source"})
    if digest != strict["snapshot_sha256"] or digest != inclusive["snapshot_sha256"]:
        parser.error("The snapshot must match both frozen receipts.")
    try:
        check_pair(snapshot, strict, inclusive)
    except KeyError as exc:
        parser.error(f"Invalid receipt pair: missing field {exc.args[0]}.")
    except (TypeError, ValueError) as exc:
        parser.error(f"Invalid receipt pair: {exc}")
    if paired["physical_expiry_confirmed"] is not False:
        parser.error("The paired receipt must explicitly mark physical expiry as unconfirmed.")
    print(json.dumps({
        "snapshot_sha256": digest,
        "receipt": strict["receipt"],
        "physical_expiry_confirmed": False,
        "comparisons": [ablate(snapshot, receipt, paired) for receipt in (strict, inclusive)],
    }, indent=2))


if __name__ == "__main__":
    main()
