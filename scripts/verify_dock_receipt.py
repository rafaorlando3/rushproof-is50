"""Rebuild a conditional dock simulation or check an exported comparison offline.

Run python3 -m scripts.verify_dock_receipt --packet PATH --lead deb80f67
from the checkout. Add --export for JSON, or --verify PATH to check an export
against the independently supplied evidence packet. No inventory is updated.
"""
import argparse
import json
from pathlib import Path

from rushproof.dock_receipt import build_receipt, verify_receipt
from rushproof.dock_replay import replay
from rushproof.triage import json_sha256
from scripts.verify_dual_receipt import _nonfinite, _unique_fields


def read_document(path):
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_unique_fields, parse_constant=_nonfinite)


def reproduce(packet, lead_id):
    """Neither plan, nor the choice of shipment, comes from the export being checked."""
    before, after = replay(packet, lead_id)
    receipt = build_receipt(packet, lead_id, before, after)
    if not verify_receipt(packet, lead_id, before, after, receipt):
        raise ValueError("The calculated plans did not pass the independent checks")
    if receipt["simulation_only"] is not True or receipt["release_allowed"] is not False:
        raise ValueError("Only conditional simulations are supported")
    return {"receipt": receipt, "before": before, "after": after}


def check_export(packet, lead_id, document):
    if not isinstance(document, dict) or document.keys() != {"receipt", "before", "after"}:
        raise ValueError("Expected a receipt and two complete plans")
    if not verify_receipt(packet, lead_id, document["before"], document["after"], document["receipt"]):
        raise ValueError("The comparison failed verification")
    # Bind even a structurally valid alternative to the exact replay algorithm.
    rebuilt = reproduce(packet, lead_id)
    if json_sha256(document) != json_sha256(rebuilt):
        raise ValueError("The plans do not match the independent replay")
    return rebuilt


def explain(packet, document):
    r = document["receipt"]
    first, second = packet["primary"], packet["secondary"]
    message = (
        f"Simulation only. Neither shipment is confirmed. Do not dispatch.\n"
        f"Assume {first['quantity']} {first['sku']} available {first['available_on']} "
        f"(expiry {first['expires_on']}) and {second['quantity']} {second['sku']} "
        f"from {r['lead_id']} available {r['available_on']} (expiry {second['expires_on']}).\n"
        f"Strict rule (>21 days). Same {r['orders']} orders, {r['baskets']} baskets and balance per lot.\n"
        f"Existing orders with changed lot assignments: FEFO {r['changed_before']}, "
        f"candidate {r['changed_after']}. "
    )
    if r["saved"] == 0:
        return message + "No reduction."
    return message + f"{r['saved']} fewer. Confirm arrival, shelf life and free stock first."


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--packet", type=Path, required=True, help="independent, pinned historical input")
    parser.add_argument("--lead", required=True, help="short ID of one secondary shipment")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--verify", type=Path, help="compare a saved export with a fresh replay")
    mode.add_argument("--export", action="store_true", help="emit both plans and the receipt as JSON")
    args = parser.parse_args(argv)
    try:
        packet = read_document(args.packet)
        if args.verify is None:
            result = reproduce(packet, args.lead)
        else:
            result = check_export(packet, args.lead, read_document(args.verify))
        if args.export:
            print(json.dumps(result, sort_keys=True, allow_nan=False, separators=(",", ":")))
        else:
            print(explain(packet, result))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError, OverflowError, RuntimeError) as exc:
        parser.exit(1, f"Dock simulation rejected: {exc}\n")


if __name__ == "__main__":
    main()
