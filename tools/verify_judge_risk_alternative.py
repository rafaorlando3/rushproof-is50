"""Verify the saved strict-policy risk alternative against a locally exported SCO snapshot."""
from __future__ import annotations

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import sys

from rushproof.baseline import allocate
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.oracle import score_plan
from rushproof.recovery import residual_snapshot
from rushproof.recovery_verify import verify
from tools.build_judge_promise_receipt import (
    MANIFEST, PAIRED, RECEIPT_LIMIT, SNAPSHOT_LIMIT, STRICT, ReceiptRefused, canonical_digest, strict_json,
    verify_export,
)

# SHA-256 of judge-demo/verify-manifest.json as published in docs/judge-online.md ("Verify the published evidence").
MANIFEST_SHA256 = "d0451d9bd735660b29434f26111e9cd710f3e95a4b4c8fc06195ac00167d6d66"
MANIFEST_LIMIT = 64 << 10

RISK_KIND = "rushproof_strict_risk_alternative_v1"
PAIRED_KIND = "rushproof_paired_promise_receipt_v1"
GET_RISK = ("Download strict-risk-alternative.json from the guide section 'Alternative with 74 fewer units at risk' "
            "and pass it unchanged with --receipt.")
GET_SNAPSHOT = "Export the snapshot from the SCO package as docs/judge-online.md shows and pass it with --snapshot."
GET_REFERENCE = "Pass --root with the unmodified judge-demo folder from a fresh copy of this version."
RECEIPT_FIELDS = {
    "kind": str, "snapshot_sha256": str, "case_id": str, "source_commit": str, "policy": dict,
    "receipt": dict, "allocation_sha256": str, "allocations": list, "outcomes": dict,
}
LOT_FIELDS = ("available_on", "expires_on", "id", "quantity", "sku")
REASONS = (
    ("Strict policy, source, snapshot", "The receipt does not match the published strict case "
                                        "(snapshot, source, target or arrival lot differs)."),
    ("Invalid allocation", "The receipt allocation breaks stock, shelf-life or reservation rules."),
    ("Allocation digest mismatch", "The receipt allocation does not match its recorded digest, so the file changed."),
    ("Risk, whole-order coverage", "The receipt totals disagree with the recomputed plan."),
)


def read_json(path: Path) -> dict:
    return json.loads(path.read_bytes())


def _read_raw(path, limit, what, next_step):
    """Read at most limit bytes once. Refusals name the cause and next step, never the path."""
    try:
        with open(path, "rb") as stream:
            raw = stream.read(limit + 1)
    except OSError:
        raise ReceiptRefused(f"The {what} cannot be read. Check the file and permissions. {next_step}")
    if len(raw) > limit:
        raise ReceiptRefused(f"The {what} is too large. {next_step}")
    return raw


def _parse(raw, what, next_step):
    try:
        return strict_json(raw, what)
    except ReceiptRefused as error:
        raise ReceiptRefused(f"{error} {next_step}")


def _read(path, limit, what, next_step):
    """Read at most limit bytes and parse strict JSON."""
    return _parse(_read_raw(path, limit, what, next_step), what, next_step)


def load_references(root):
    """Return (strict, paired) after checking them against the published manifest, before any calculation.

    Each of the three files is read once, with a size limit, and parsed from the bytes that were hashed.
    The manifest must be the published one. The other four files it pins are not needed here, and the
    risk receipt is deliberately not in it. This proves the references are the published bytes, not that
    any physical delivery happened."""
    raw = _read_raw(root / MANIFEST, MANIFEST_LIMIT, "local verify-manifest.json", GET_REFERENCE)
    if sha256(raw).hexdigest() != MANIFEST_SHA256:
        raise ReceiptRefused("The local verify-manifest.json is not the published manifest. " + GET_REFERENCE)
    pins = _parse(raw, "local verify-manifest.json", GET_REFERENCE)["files"]
    references = []
    for relative, what in ((STRICT, "local strict receipt"), (PAIRED, "local paired receipt")):
        raw = _read_raw(root / relative, RECEIPT_LIMIT, what, GET_REFERENCE)
        if sha256(raw).hexdigest() != pins[relative]:
            raise ReceiptRefused(f"The {what} does not match the published manifest. " + GET_REFERENCE)
        references.append(_parse(raw, what, GET_REFERENCE))
    return tuple(references)


def _well_formed(receipt):
    if any(not isinstance(receipt.get(field), kind) for field, kind in RECEIPT_FIELDS.items()):
        return False
    if receipt.get("physical_expiry_confirmed") is not False or any(f not in receipt["receipt"] for f in LOT_FIELDS):
        return False
    return all(
        isinstance(line, dict) and isinstance(line.get("lot_id"), str) and isinstance(line.get("order_id"), str)
        and type(line.get("quantity")) is int
        for line in receipt["allocations"]
    )


def load_risk_receipt(path):
    """Read the chosen risk receipt and refuse, with a fixed reason, anything that is not one."""
    receipt = _read(path, RECEIPT_LIMIT, "receipt", GET_RISK)
    if isinstance(receipt, dict) and receipt.get("kind") == PAIRED_KIND:
        raise ReceiptRefused("This is the paired-plan receipt (paired-promises.json), which the demo already checks. "
                             + GET_RISK)
    if not isinstance(receipt, dict) or receipt.get("kind") != RISK_KIND:
        raise ReceiptRefused("The file is not a strict risk-alternative receipt. " + GET_RISK)
    if receipt.get("physical_expiry_confirmed") is True:
        raise ReceiptRefused("The receipt claims a confirmed physical expiry, but the arrival lot is hypothetical, "
                             "so the file changed. " + GET_RISK)
    if not _well_formed(receipt):
        raise ReceiptRefused("The receipt has missing or malformed fields. " + GET_RISK)
    return receipt


def compare_shared_lots(paired_allocations, alternative_allocations):
    """Compare lot multisets on orders present in both plans; incoming/outgoing orders are excluded."""
    paired_by_order = {}
    for line in paired_allocations:
        paired_by_order.setdefault(line["order_id"], Counter())[line["lot_id"]] += line["quantity"]
    alt_by_order = {}
    for line in alternative_allocations:
        alt_by_order.setdefault(line["order_id"], Counter())[line["lot_id"]] += line["quantity"]

    shared_ids = sorted(set(paired_by_order) & set(alt_by_order))
    changed_order_ids = []
    reassigned = 0
    for oid in shared_ids:
        p_lots = paired_by_order[oid]
        a_lots = alt_by_order[oid]
        if p_lots != a_lots:
            changed_order_ids.append(oid)
            diff = sum(abs(p_lots[lid] - a_lots[lid]) for lid in set(p_lots) | set(a_lots))
            if diff % 2 != 0:
                raise ValueError(f"Shared order {oid} totals disagree between plans.")
            reassigned += diff // 2
    return {
        "shared_orders": len(shared_ids),
        "unchanged_orders": len(shared_ids) - len(changed_order_ids),
        "changed_orders": len(changed_order_ids),
        "reassigned_component_units": reassigned,
        "changed_order_ids": changed_order_ids,
        "physical_expiry_confirmed": False,
        "release_allowed": False,
    }


def _checked(args):
    receipt = load_risk_receipt(args.receipt)
    baseline, paired = load_references(args.root)
    snapshot = _read(args.snapshot, SNAPSHOT_LIMIT, "snapshot", GET_SNAPSHOT)
    if not (isinstance(snapshot, dict) and isinstance(snapshot.get("lots"), list)
            and isinstance(snapshot.get("orders"), list)):
        raise ReceiptRefused("The snapshot does not have the SCO export structure. " + GET_SNAPSHOT)
    try:
        verified_paired = verify_export(snapshot, baseline, paired)
    except ValueError:
        raise ReceiptRefused("The snapshot does not match the published strict and paired receipts. " + GET_SNAPSHOT)
    except (KeyError, TypeError, AttributeError):
        raise ReceiptRefused("The snapshot does not have the SCO export structure. " + GET_SNAPSHOT)
    try:
        # JSON booleans and numbers compare equal in Python. Require the same JSON types too.
        for field in ("policy", "receipt"):
            if canonical_digest(receipt[field]) != canonical_digest(paired[field]):
                raise ValueError("Strict policy, source, snapshot or arrival lot differs.")
        result = _verify_plan(snapshot, baseline, paired, receipt, verified_paired)
        if canonical_digest(receipt["outcomes"]) != canonical_digest(result):
            raise ValueError("Risk, whole-order coverage or result types differ.")
        if getattr(args, "compare_lots", False):
            return {
                **result,
                "lot_comparison": compare_shared_lots(
                    paired["alternative"]["allocations"],
                    receipt["allocations"],
                ),
            }
        return result
    except ValueError as error:
        reason = next((text for prefix, text in REASONS if str(error).startswith(prefix)),
                      "The receipt does not pass verification.")
        raise ReceiptRefused(f"{reason} {GET_RISK}")
    except (KeyError, TypeError, AttributeError):
        raise ReceiptRefused("The receipt has missing or malformed fields. " + GET_RISK)


def verify_risk_alternative(snapshot, baseline, paired, receipt):
    verified_paired = verify_export(snapshot, baseline, paired)
    return _verify_plan(snapshot, baseline, paired, receipt, verified_paired)


def _verify_plan(snapshot, baseline, paired, receipt, verified_paired):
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


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--root", type=Path, default=Path("judge-demo"))
    parser.add_argument("--receipt", type=Path,
                        default=Path("docs/evidence/strict-risk-alternative.json"))
    parser.add_argument("--compare-lots", action="store_true",
                        help="Compare lot assignments on orders shared with the paired plan.")
    args = parser.parse_args(argv)
    try:
        outcomes = _checked(args)
    except ReceiptRefused as error:
        print(f"error: {error}", file=sys.stderr)
        raise SystemExit(2)
    print(json.dumps(outcomes, indent=2))


if __name__ == "__main__":
    main()
