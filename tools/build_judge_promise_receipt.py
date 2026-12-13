"""Export the audited strict-policy alternative without changing the reference receipts."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys


def canonical_digest(value):
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    return sha256(encoded).hexdigest()


def build(source, baseline):
    raw = (source / "paired.json").read_bytes()
    paired = json.loads(raw)
    certificate = json.loads((source / "certificate.json").read_bytes())
    if sha256(raw).hexdigest() != certificate["paired_file_sha256"]:
        raise ValueError("The paired run does not match the audit certificate.")
    strict, _ = paired["policies"]
    preferred = certificate["strict_preferred"]
    plan = next(row for row in strict["plans"] if row["name"] == "no_new_fefo_loss_min_public_churn")
    original = strict["published"]
    if (
        strict["days"] != baseline["policy"]["minimum_days"]
        or baseline["policy"]["accept_day_21"] is not False
        or paired["physical_expiry_confirmed"] is not False
        or paired["receipt"] != baseline["receipt"]
        or paired["target"] != baseline["case_id"]
        or paired["snapshot_sha256"] != baseline["snapshot_sha256"]
        or strict["fefo"] != baseline["totals"]["fefo"]
        or original["complete_orders"] != baseline["totals"]["rushproof"]
        or original["risk_delta"] != baseline["totals"]["risk_delta"]
        or set(original["fefo_only"]) != {row["id"] for row in baseline["fefo_only"]}
    ):
        raise ValueError("The run and reference receipt do not describe the same case and policy.")

    fixed_ids = {row["order_id"] for row in strict["fixed_lines"]}
    candidate_ids = {row["order_id"] for row in plan["allocations"]}
    fefo_ids = {row["order_id"] for row in strict["fefo_lines"]}
    baseline_ids = fefo_ids.difference(original["fefo_only"]).union(original["candidate_only"])
    restored = preferred["restored_fefo"]
    removed = preferred["removed_from_previous_rushproof_only"]
    if (
        plan["decision"] != "verified"
        or plan["allocation_sha256"] != preferred["allocation_sha256"]
        or canonical_digest(plan["allocations"]) != preferred["allocation_sha256"]
        or candidate_ids - baseline_ids != {row["id"] for row in restored}
        or baseline_ids - candidate_ids != {row["id"] for row in removed}
        or not fixed_ids.issubset(candidate_ids)
        or fixed_ids != set(baseline["protected_order_ids"])
        or paired["target"] not in candidate_ids
    ):
        raise ValueError("The alternative does not match the audited dispatch commitments.")

    return {
        "kind": "rushproof_paired_promise_receipt_v1",
        "case_id": paired["target"],
        "snapshot_sha256": paired["snapshot_sha256"],
        "source_commit": baseline["source_commit"],
        "paired_run_sha256": certificate["paired_file_sha256"],
        "physical_expiry_confirmed": False,
        "policy": baseline["policy"],
        "receipt": paired["receipt"],
        "protected_count": len(fixed_ids),
        "fefo_orders": len(fefo_ids),
        "published_plan": {
            "orders": len(baseline_ids),
            "kept_fefo": len(baseline_ids & fefo_ids),
            "risk_delta_vs_fefo": original["risk_delta"],
        },
        "alternative": {
            "orders": len(candidate_ids),
            "kept_fefo": len(candidate_ids & fefo_ids),
            "risk_delta_vs_fefo": plan["risk_delta"],
            "target_complete": True,
            "restored_fefo": restored,
            "replaced_from_published": removed,
            "lost_fefo_by_date": plan["lost_by_date"],
            "allocation_sha256": preferred["allocation_sha256"],
            "allocations": plan["allocations"],
        },
    }


def verify_export(snapshot, baseline, payload):
    """Recompute feasibility and promise deltas from the SCO snapshot and a saved witness."""
    from collections import Counter

    from rushproof.baseline import allocate
    from rushproof.inbound_recovery import PRIORITY_SKU
    from rushproof.oracle import score_plan
    from rushproof.recovery import residual_snapshot
    from rushproof.recovery_verify import verify

    snapshot_digest = canonical_digest({key: value for key, value in snapshot.items() if key != "source"})
    if (
        payload["kind"] != "rushproof_paired_promise_receipt_v1"
        or payload["physical_expiry_confirmed"] is not False
        or payload["snapshot_sha256"] != snapshot_digest
        or baseline["snapshot_sha256"] != snapshot_digest
        or payload["receipt"] != baseline["receipt"]
        or payload["policy"] != baseline["policy"]
        or payload["policy"]["id"] != "strict"
        or payload["policy"]["minimum_days"] != 21
        or payload["policy"]["accept_day_21"] is not False
        or payload["case_id"] != baseline["case_id"]
        or payload["source_commit"] != baseline["source_commit"]
    ):
        raise ValueError("Receipt, snapshot or strict-policy assumptions disagree.")

    planning = {**snapshot, "min_shelf_life_days": 21}
    stock = {**planning, "lots": [*planning["lots"], payload["receipt"]]}
    due = {order["id"]: order["ship_by"] for order in planning["orders"]}
    initial = allocate(planning, priority_sku=PRIORITY_SKU)
    protected = set(baseline["protected_order_ids"])
    fixed = [line for line in initial if line["order_id"] in protected]
    if canonical_digest(fixed) != baseline["protected_lot_lines_sha256"]:
        raise ValueError("Protected lot lines differ from the published reference.")
    fefo = fixed + allocate(residual_snapshot(stock, fixed, set(due) - protected), priority_sku=PRIORITY_SKU)
    alternative = payload["alternative"]
    if canonical_digest(alternative["allocations"]) != alternative["allocation_sha256"]:
        raise ValueError("Allocation digest mismatch.")
    for lines in (fefo, alternative["allocations"]):
        problems = verify(stock, initial, lines, protected)
        if problems:
            raise ValueError("Allocation failed verification: " + "; ".join(problems))

    fefo_count, fefo_risk = score_plan(stock, fefo)
    count, risk = score_plan(stock, alternative["allocations"])
    fefo_ids = {row["order_id"] for row in fefo}
    chosen = {row["order_id"] for row in alternative["allocations"]}
    public = fefo_ids.difference(row["id"] for row in baseline["fefo_only"]).union(
        row["id"] for row in baseline["rushproof_only"]
    )

    def dated(identities):
        return [{"id": oid, "ship_by": due[oid]} for oid in sorted(identities, key=lambda oid: (due[oid], oid))]

    kept = len(chosen & fefo_ids)
    lost_by_date = Counter(due[oid] for oid in fefo_ids - chosen)
    target_complete = payload["case_id"] in chosen
    expected_baseline = {"orders": len(public), "kept_fefo": len(public & fefo_ids),
                         "risk_delta_vs_fefo": baseline["totals"]["risk_delta"]}
    actual = {
        "orders": count, "kept_fefo": kept, "risk_delta_vs_fefo": risk - fefo_risk,
        "target_complete": target_complete, "restored_fefo": dated(chosen - public),
        "replaced_from_published": dated(public - chosen), "lost_fefo_by_date": dict(lost_by_date),
    }
    if (
        fefo_count != baseline["totals"]["fefo"]
        or fefo_count != payload["fefo_orders"]
        or len(protected) != payload["protected_count"]
        or expected_baseline != payload["published_plan"]
        or any(actual[key] != alternative[key] for key in actual)
        or not target_complete
        or count != len(public)
        or not (chosen - public).issubset(fefo_ids)
        or (public - chosen) & fefo_ids
        or any(left > right for left, right in zip(
            sorted(due[oid] for oid in chosen), sorted(due[oid] for oid in public)
        ))
    ):
        raise ValueError("Recomputed promise, risk or deadline comparison disagrees with the receipt.")
    return {"orders": count, "fefo": fefo_count, "kept_fefo": kept,
            "protected": len(protected), "risk_delta_vs_fefo": risk - fefo_risk}


MANIFEST = "verify-manifest.json"
PAIRED = "receipts/paired-promises.json"
STRICT = "receipts/strict.json"
RECEIPT_LIMIT = 8 << 20


class ReceiptRefused(ValueError):
    """A chosen receipt that is not the pinned strict paired receipt. The message names the cause only."""


MAX_DEPTH = 32
SNAPSHOT_LIMIT = 64 << 20


def _no_duplicates(pairs):
    keys = [key for key, _ in pairs]
    if len(keys) != len(set(keys)):
        raise ReceiptRefused("duplicate keys")
    return dict(pairs)


def _reject_number(_):
    raise ValueError("Invalid JSON number")


def strict_json(raw, what):
    """Parse JSON refusing duplicate keys and nesting deeper than MAX_DEPTH, with a plain reason."""
    try:
        value = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_duplicates, parse_constant=_reject_number)
    except ReceiptRefused:
        raise ReceiptRefused(f"The {what} has duplicate keys.")
    except RecursionError:
        raise ReceiptRefused(f"The {what} is nested too deeply.")
    except (UnicodeDecodeError, ValueError):
        raise ReceiptRefused(f"The {what} is not valid UTF-8 JSON.")
    stack = [(value, 1)]
    while stack:
        node, depth = stack.pop()
        if depth > MAX_DEPTH:
            raise ReceiptRefused(f"The {what} is nested deeper than {MAX_DEPTH} levels.")
        children = node.values() if isinstance(node, dict) else node if isinstance(node, list) else ()
        stack.extend((child, depth + 1) for child in children if isinstance(child, (dict, list)))
    return value


def load_native_snapshot(path):
    """Read the snapshot for --receipt. The declared source must be the native SCO export. This checks the
    declaration only: a hand-edited file can still claim it, and verify_export then checks the stock digest."""
    from rushproof.operator_receipt import require_native_snapshot

    try:
        with open(path, "rb") as stream:
            raw = stream.read(SNAPSHOT_LIMIT + 1)
    except OSError as error:
        raise ReceiptRefused(f"The snapshot cannot be read ({error.strerror or 'unreadable'}).")
    if len(raw) > SNAPSHOT_LIMIT:
        raise ReceiptRefused("The snapshot is too large.")
    snapshot = strict_json(raw, "snapshot")
    try:
        require_native_snapshot(snapshot)
    except ValueError:
        raise ReceiptRefused("The snapshot does not declare a native SCO source (source.mode sco_native, "
                             "sco_connected true, no confirmed future lots). Use the snapshot exported by the SCO setup.")
    return snapshot


def load_pinned_receipt(path, root):
    """Read the chosen bytes and accept them only if they are the paired receipt pinned by the local manifest.

    The manifest pins bytes, not truth: it proves the file is the one this checkout publishes, and verify_export
    then recomputes the claims from the snapshot. Returns (baseline, payload)."""
    try:
        manifest = strict_json((root / MANIFEST).read_bytes(), "local manifest")
        pins = manifest["files"]
        expected, strict_pin = pins[PAIRED], pins[STRICT]
        if manifest.get("schema") != "rushproof.judge-integrity.v1":
            raise KeyError("schema")
    except (OSError, ValueError, KeyError, TypeError):
        raise ReceiptRefused("The local verify-manifest.json is missing or does not pin the strict and paired receipts.")
    try:
        strict_raw = (root / STRICT).read_bytes()
    except OSError:
        raise ReceiptRefused("The local strict receipt cannot be read.")
    if sha256(strict_raw).hexdigest() != strict_pin:
        raise ReceiptRefused("The local strict receipt does not match verify-manifest.json.")
    try:
        with open(path, "rb") as stream:
            raw = stream.read(RECEIPT_LIMIT + 1)
    except OSError as error:
        raise ReceiptRefused(f"The chosen receipt cannot be read ({error.strerror or 'unreadable'}).")
    if len(raw) > RECEIPT_LIMIT:
        raise ReceiptRefused("The chosen receipt is too large to be the paired receipt.")
    if sha256(raw).hexdigest() != expected:
        raise ReceiptRefused("The chosen file is not the strict paired receipt pinned by verify-manifest.json. "
                             "Download the paired-plan receipt from the Strict panel and keep its original bytes.")
    return strict_json(strict_raw, "strict receipt"), strict_json(raw, "chosen receipt")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--evidence", type=Path, help="Directory with paired.json and certificate.json")
    mode.add_argument("--snapshot", type=Path, help="Verify the saved receipt against an exported SCO snapshot")
    parser.add_argument("--receipt", type=Path, help="With --snapshot: verify this downloaded paired receipt instead")
    parser.add_argument("--root", type=Path, default=Path("judge-demo"))
    args = parser.parse_args(argv)
    if args.receipt is not None and not args.snapshot:
        parser.error("--receipt needs --snapshot and cannot be used with --evidence")
    receipts = args.root / "receipts"
    if args.receipt is not None:
        try:
            baseline, payload = load_pinned_receipt(args.receipt, args.root)
            snapshot = load_native_snapshot(args.snapshot)
            try:
                result = verify_export(snapshot, baseline, payload)
            except (KeyError, TypeError, AttributeError):
                raise ReceiptRefused("The snapshot does not have the expected SCO export structure.")
            print(json.dumps(result))
        except ValueError as error:
            print(f"error: {error}", file=sys.stderr)
            raise SystemExit(2)
        return
    baseline = json.loads((receipts / "strict.json").read_bytes())
    target = receipts / "paired-promises.json"
    if args.snapshot:
        payload = json.loads(target.read_bytes())
        print(json.dumps(verify_export(json.loads(args.snapshot.read_bytes()), baseline, payload)))
    else:
        payload = build(args.evidence, baseline)
        target.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
