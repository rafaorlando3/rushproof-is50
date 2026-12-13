"""Rebuild the optional dock example from the installed SCO export and the paired receipt.

Run from the checkout after the reviewer panel is ready:
docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.verify_dock_example < judge-demo/receipts/paired-promises.json
"""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys

from rushproof.baseline import allocate
from rushproof.dock_inputs import PacketRefused, build_packet
from rushproof.dock_replay import PRIMARY_LEAD, packet_sha256
from rushproof.dock_summary import FEFO_IDS_SHA256, derive_summary
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.recovery import residual_snapshot
from rushproof.triage import json_sha256
from scripts.serve_triage import DOCK_EXAMPLE_SHA256
from scripts.verify_dock_receipt import reproduce
from scripts.verify_dual_receipt import _nonfinite, _unique_fields


ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = Path("/proof/runtime/snapshot.json")


def read_json(stream, limit):
    raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("Input exceeds the example size limit")
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_fields, parse_constant=_nonfinite)
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return value


def original_fefo_ids(snapshot, receipt):
    # Only the original comparison uses the 11 December assumption. The dock
    # scenario starts with 15 December and cannot change the historical cohort.
    fixed = allocate(snapshot, priority_sku=PRIORITY_SKU)
    remaining = {o["id"] for o in snapshot["orders"]} - {line["order_id"] for line in fixed}
    stock = {**snapshot, "lots": [*snapshot["lots"], receipt]}
    plan = fixed + allocate(residual_snapshot(stock, fixed, remaining), priority_sku=PRIORITY_SKU)
    ids = {line["order_id"] for line in plan}
    if json_sha256(sorted(ids)) != FEFO_IDS_SHA256:
        raise ValueError("Initial FEFO order set changed")
    return ids


def verify(snapshot, dataset, paired, example_path):
    packet = build_packet(snapshot, dataset, paired)
    initial = original_fefo_ids(packet["snapshot"], paired["receipt"])
    leads = sorted(set(packet["leads"]) - {PRIMARY_LEAD})
    exports = [reproduce(packet, lead) for lead in leads]
    summary = derive_summary(packet, initial, exports)
    # A re-hashed edited file, or even True in place of 1, must not pass.
    raw = (json.dumps(summary, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    if sha256(raw).hexdigest() != DOCK_EXAMPLE_SHA256:
        raise ValueError("Rebuilt example does not match the independent pin")
    with example_path.open("rb") as stream:
        if stream.read(len(raw) + 1) != raw:
            raise ValueError("Installed example differs from the reconstructed one")
    return {
        "simulation_only": True,
        "release_allowed": False,
        "packet_sha256": packet_sha256(packet),
        "example_sha256": DOCK_EXAMPLE_SHA256,
        "initial_fefo_orders": len(initial),
        "retained_by_paired": len(initial & {line["order_id"] for line in packet["paired"]}),
        "receipts": {e["receipt"]["lead_id"]: e["receipt"]["receipt_sha256"] for e in exports},
        "summary": summary,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, default=SNAPSHOT, help="native SCO snapshot exported by setup")
    parser.add_argument("--dataset", type=Path, default=ROOT / "dataset", help="official CSV directory pinned in Dockerfile")
    parser.add_argument("--paired", type=Path, help="paired-promises.json (default: standard input)")
    parser.add_argument("--json", action="store_true", help="include the four dates and six receipt digests")
    args = parser.parse_args(argv)
    phase = "paired receipt"
    try:
        if args.paired:
            with args.paired.open("rb") as stream:
                paired = read_json(stream, 512 * 1024)
        elif sys.stdin.isatty():
            parser.error("Provide --paired or pipe the paired receipt to standard input")
        else:
            paired = read_json(sys.stdin.buffer, 512 * 1024)
        phase = "native SCO snapshot"
        with args.snapshot.open("rb") as stream:
            snapshot = read_json(stream, 2 * 1024 * 1024)
        phase = "official data, receipt and installed dock example"
        result = verify(snapshot, args.dataset, paired, ROOT / "operator" / "dock-example.json")
    except PacketRefused as error:
        # PacketRefused only contains controlled messages or pinned CSV identifiers.
        parser.exit(1, f"Dock example rejected. {error}. No shipment is confirmed.\n")
    except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError, OverflowError, RuntimeError):
        parser.exit(1, f"Dock example rejected. Check the {phase}. No shipment is confirmed.\n")
    if args.json:
        print(json.dumps(result, sort_keys=True, separators=(",", ":"), allow_nan=False))
        return
    print("Simulation only. Confirm receipt, expiry and free stock before dispatch.")
    print("Verified six alternatives over four dates. Same orders and lot balances within each pair.")
    print("Dates assume both receipts pass inspection. Strict shelf life exceeds 21 days.")
    for row in result["summary"]["days"]:
        print(
            f"{row['day']}  {row['orders']} orders. Changes to planned orders: "
            f"FEFO {row['before']}, proposal {row['after']}. Missed: {', '.join(row['late'])}."
        )
    print("Verified example SHA-256", result["example_sha256"])


if __name__ == "__main__":
    main()
