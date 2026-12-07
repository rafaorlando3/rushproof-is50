"""Replay an editable two-shipment rehearsal using the captured SCO snapshot."""
import argparse
from datetime import date
import json
from pathlib import Path

from rushproof.dual_receipt import build_dual_receipt
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.operator_joint_receipt import KIND, SUPPORTED_SCHEMA_VERSIONS, build_joint_receipt, secondary_lead_from_dual
from rushproof.recovery import PreparedRecovery
from rushproof.triage import json_sha256
from scripts.verify_dual_receipt import _nonfinite, _unique_fields
from scripts.verify_recovery_receipt import verify_receipt

_FIELDS = {"schema_version", "kind", "mode", "reference", "secondary_lead", "inputs", "result", "receipt_sha256"}


def verify_joint_receipt(record, snapshot, *, native_order=None):
    """Rebuild the original comparison, then the exact fixed-cohort allocation."""
    if (
        not isinstance(record, dict) or record.keys() != _FIELDS
        or type(record["schema_version"]) is not int or record["schema_version"] not in SUPPORTED_SCHEMA_VERSIONS
        or record["kind"] != KIND or record["mode"] != "hypothetical"
    ):
        raise ValueError("Unsupported editable joint receipt envelope")
    if not isinstance(snapshot, dict):
        raise ValueError("An original SCO stock snapshot is required")
    body = {key: value for key, value in record.items() if key != "receipt_sha256"}
    if json_sha256(body) != record["receipt_sha256"]:
        raise ValueError("The joint receipt fingerprint does not match its contents")

    reference = record["reference"]
    original = verify_receipt(reference, snapshot)
    if original["status"] != "recoverable" or not original.get("ingredient_fit_replayed"):
        raise ValueError("The reference lacks a verified editable ingredient shortage")
    lead = record["secondary_lead"]
    if native_order is not None:
        captured = build_dual_receipt(native_order)
        if (
            captured is None or captured["primary"]["evidence_sha256"] != reference["evidence_sha256"]
            or secondary_lead_from_dual(captured) != lead
        ):
            raise ValueError("The second shipment differs from the captured SCO order")

    prepared = PreparedRecovery(snapshot, priority_sku=PRIORITY_SKU, protected_order_ids=None)
    rebuilt = build_joint_receipt(prepared, reference, lead, record["inputs"], schema_version=record["schema_version"])
    if rebuilt != record:
        raise ValueError("Replaying the joint receipt produced a different allocation or shortage")
    result = rebuilt["result"]
    report = {
        "order_id": original["order_id"], "receipt_sha256": rebuilt["receipt_sha256"],
        "status": result["status"], "cohort_count": len(result["cohort_order_ids"]),
        "protected_count": result["protected_count"], "snapshot_replayed": True,
        "native_shipment_capture_matched": native_order is not None,
        "secondary_date_limits_replayed": result.get("secondary_date_limits") is not None,
    }
    if record["schema_version"] >= 3:
        report["secondary_expiry_recovery_replayed"] = result["secondary_expiry_recovery"] is not None
    return report


def verify_expiry_only_pair(before, after):
    """Bind an independently replayed short receipt to its completing result."""
    before_result, after_result = before["result"], after["result"]
    before_inputs, after_inputs = before["inputs"], after["inputs"]
    tested = before_inputs["secondary"]["expiry"]
    completing = after_inputs["secondary"]["expiry"]
    if any(date.fromisoformat(day).isoformat() != day for day in (tested, completing)) or tested >= completing:
        raise ValueError("The second expiry must advance to a valid date")
    if (
        before["reference"] != after["reference"] or before["secondary_lead"] != after["secondary_lead"]
        or after_inputs != {**before_inputs, "secondary": {**before_inputs["secondary"], "expiry": completing}}
        or any(before_result[key] != after_result[key]
               for key in ("cohort_order_ids", "protected_count", "protected_plan_sha256"))
    ):
        raise ValueError("The two receipts differ beyond the second expiry")
    if (
        before_result["status"] != "cohort_shortage" or after_result["status"] != "cohort_complete"
        or before_result.get("secondary_expiry_recovery") != {
            "tested_expiry_day": tested, "earliest_completing_expiry_day": completing,
        }
    ):
        raise ValueError("The second receipt does not match the earliest completing expiry")
    return completing


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_unique_fields, parse_constant=_nonfinite)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("--snapshot", type=Path, required=True, help="the original SCO stock snapshot")
    parser.add_argument("--native-order", type=Path, help="an independently captured SCO order response")
    parser.add_argument("--completing-receipt", type=Path, help="replay the receipt with just the suggested expiry changed")
    args = parser.parse_args()
    try:
        native = read_json(args.native_order) if args.native_order else None
        snapshot = read_json(args.snapshot)
        receipt = read_json(args.receipt)
        report = verify_joint_receipt(receipt, snapshot, native_order=native)
        if args.completing_receipt is not None:
            completing = read_json(args.completing_receipt)
            verified = verify_joint_receipt(completing, snapshot, native_order=native)
            report["expiry_only_comparison"] = {
                "completing_expiry_day": verify_expiry_only_pair(receipt, completing),
                "completing_receipt_sha256": verified["receipt_sha256"],
            }
    except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError, RuntimeError, RecursionError) as exc:
        parser.exit(1, f"Could not verify the editable joint receipt: {exc}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
