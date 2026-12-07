"""Verify and replay a two-receipt rehearsal against its SCO stock snapshot."""

import argparse
import json
from pathlib import Path

from rushproof.dual_receipt import KIND, PRIMARY_FIELDS, build_dual_receipt
from rushproof.inbound_recovery import COVERAGE_REPAIR_ID, PRIORITY_SKU
from rushproof.recovery import PreparedRecovery
from rushproof.triage import json_sha256
from scripts.verify_recovery_receipt import verify_receipt

_RECEIPT_FIELDS = {"schema_version", "kind", "primary", "shortage", "secondary", "receipt_sha256"}


def verify_dual_receipt(record, snapshot, *, native_order=None, rehearse_shorter_expiry=False,
                        rehearse_partial_receipt=False):
    if not isinstance(snapshot, dict):
        raise ValueError("Two-receipt replay requires the original SCO snapshot")
    if (
        not isinstance(record, dict) or record.keys() != _RECEIPT_FIELDS
        or type(record["schema_version"]) is not int or record["schema_version"] != 1
        or record["kind"] != KIND
    ):
        raise ValueError("Unsupported two-receipt envelope")
    body = {key: value for key, value in record.items() if key != "receipt_sha256"}
    if json_sha256(body) != record["receipt_sha256"]:
        raise ValueError("The two-receipt fingerprint does not match its contents")

    if native_order is not None:
        reference = build_dual_receipt(native_order)
        if reference is None or reference["receipt_sha256"] != record["receipt_sha256"]:
            raise ValueError("The receipt differs from the independently captured SCO order")

    primary, shortage, secondary = record["primary"], record["shortage"], record["secondary"]
    if not isinstance(primary, dict) or primary.keys() != set(PRIMARY_FIELDS):
        raise ValueError("The primary receipt must include its original shipment context")
    if not isinstance(shortage, dict) or not isinstance(secondary, dict):
        raise ValueError("The shortage and second receipt must be objects")
    scenario = primary["scenario"]
    if not isinstance(scenario, dict) or scenario.get("id") != COVERAGE_REPAIR_ID:
        raise ValueError("The primary receipt must use the coverage repair scenario")
    if (
        shortage.get("scenario_id") != COVERAGE_REPAIR_ID or secondary.get("scenario_id") != COVERAGE_REPAIR_ID
        or shortage.get("sku") != secondary.get("sku")
        or secondary["shipment_id"] == primary["native_lead"]["shipment_id"]
    ):
        raise ValueError("The two shipments must be distinct and use the recorded scenario")
    result = verify_receipt(primary, snapshot)
    if result["status"] != "recoverable":
        raise ValueError("The original coverage repair did not replay")

    simulation = scenario["simulation"]
    prepared = PreparedRecovery(snapshot, priority_sku=PRIORITY_SKU, protected_order_ids=None)
    if list(prepared.protected_order_ids) != simulation["protected_order_ids"]:
        raise ValueError("The primary simulation uses a different set of existing reservations")

    # The embedded lead is treated as captured input to the rehearsal.
    # This replay performs no query for the current shipment status or received stock.
    sku = secondary["sku"]
    replay_warehouse = "offline-replay"
    lead = {key: secondary[key] for key in ("shipment_id", "purchase_order_id", "supplier_id", "supplier_name", "eta")}
    lead.update(sku=sku, warehouse_id=replay_warehouse, status="Shipped", quantity=secondary["announced_quantity"])
    rebuilt_shortage, rebuilt_secondary = prepared.dispatch_details_for(
        result["order_id"], simulation["proposal"], simulation["same_input_fefo"],
        pending={sku: [lead]}, warehouse=replay_warehouse,
    )
    if rebuilt_shortage is None or json_sha256(rebuilt_shortage) != json_sha256(shortage):
        raise ValueError("Replaying the eligible stock shortage produced a different result")
    if rebuilt_secondary is None or json_sha256(rebuilt_secondary) != json_sha256(secondary):
        raise ValueError("Replaying the second receipt produced a different result")

    checks = {
        "order_id": result["order_id"],
        "receipt_sha256": record["receipt_sha256"],
        "snapshot_sha256": simulation["snapshot_sha256"],
        "snapshot_replayed": True,
        "native_source_rechecked": False,
        "native_catalog_matched": native_order is not None,
        "captured_secondary": {
            key: secondary[key] for key in ("shipment_id", "purchase_order_id", "supplier_id", "eta", "announced_quantity")
        },
        "protected_count": rebuilt_secondary["protected_count"],
        "cohort_order_count": rebuilt_secondary["cohort_order_count"],
        "hypothetical_minimum_expiry": rebuilt_secondary["hypothetical_minimum_expiry"],
    }
    if rehearse_shorter_expiry:
        boundary = prepared.dispatch_boundary_for(
            result["order_id"], simulation["proposal"], simulation["same_input_fefo"], rebuilt_secondary,
        )
        if boundary is None:
            raise ValueError("The shorter shelf-life rehearsal could not be verified")
        captured_boundary = native_order is not None and "dispatch_expiry_boundary" in native_order
        if captured_boundary and json_sha256(boundary) != json_sha256(native_order["dispatch_expiry_boundary"]):
            raise ValueError("The shorter shelf-life rehearsal differs from the captured SCO order")
        checks["shorter_expiry_rehearsal"] = boundary
        checks["shorter_expiry_capture_matched"] = captured_boundary
    if rehearse_partial_receipt:
        partial = prepared.dispatch_partial_receipt_for(
            result["order_id"], simulation["proposal"], simulation["same_input_fefo"], rebuilt_secondary,
        )
        if partial is None:
            raise ValueError("The partial receipt rehearsal could not be verified")
        captured_partial = native_order is not None and "dispatch_partial_receipt" in native_order
        if captured_partial and json_sha256(partial) != json_sha256(native_order["dispatch_partial_receipt"]):
            raise ValueError("The partial receipt rehearsal differs from the captured SCO order")
        checks["partial_receipt_rehearsal"] = partial
        checks["partial_receipt_capture_matched"] = captured_partial
    return checks


def _unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("JSON contains duplicate fields")
    return result


def _nonfinite(value):
    raise ValueError(f"JSON contains a non-finite value: {value}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("--snapshot", type=Path, required=True, help="the original exported SCO stock snapshot")
    parser.add_argument("--native-order", type=Path, help="an independently saved SCO order catalog entry")
    parser.add_argument("--rehearse-shorter-expiry", action="store_true",
                        help="rebuild the result if the second lot expires one day earlier")
    parser.add_argument("--rehearse-partial-receipt", action="store_true",
                        help="rebuild the result if one fewer eligible unit arrives from the second shipment")
    args = parser.parse_args()
    try:
        receipt = json.loads(args.receipt.read_text(encoding="utf-8"), object_pairs_hook=_unique_fields, parse_constant=_nonfinite)
        snapshot = json.loads(args.snapshot.read_text(encoding="utf-8"), object_pairs_hook=_unique_fields, parse_constant=_nonfinite)
        native_order = (json.loads(args.native_order.read_text(encoding="utf-8"),
                                  object_pairs_hook=_unique_fields, parse_constant=_nonfinite)
                        if args.native_order else None)
        if args.native_order and not isinstance(native_order, dict):
            raise ValueError("The independent SCO order must be a JSON object")
        result = verify_dual_receipt(
            receipt, snapshot, native_order=native_order, rehearse_shorter_expiry=args.rehearse_shorter_expiry,
            rehearse_partial_receipt=args.rehearse_partial_receipt,
        )
    except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError) as exc:
        parser.exit(1, f"Could not verify the two-receipt rehearsal: {exc}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
