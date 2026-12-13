"""Rebuild and verify the minimal dock-identity receipt from the SCO export and paired receipt.

CLI:
  python3 -m scripts.verify_dock_identity --snapshot PATH --dataset DIR
      [--paired PATH|-] [--check PATH] [--json]

Pass --paired - to read paired-promises.json from standard input (for Docker
containers that do not bundle judge-demo). Compares the two 137-order pre-plans
(advance vs wait) under strict >21 and inclusive >=21 shelf-life rules when a
hypothetical 9-unit PART004 receipt (expiring 2027-01-10) arrives on 2026-12-19
or slips to 2026-12-20.
"""

from __future__ import annotations

import argparse
from datetime import date
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

from rushproof.dock_inputs import PacketRefused
from rushproof.dock_replay import packet_sha256
from scripts.verify_dock_example import (
    ROOT,
    SNAPSHOT,
    build_packet,
    original_fefo_ids,
    read_json,
)

DEFAULT_PAIRED = ROOT / "judge-demo" / "receipts" / "paired-promises.json"
FORMAT_ID = "rushproof_dock_identity_v1"
EXPECTED_CASES = frozenset(
    f"{plan}|{policy}|{day}|10|9"
    for plan in ("advance", "wait")
    for policy in (21, 20)
    for day in (19, 20)
)
_HEX64 = re.compile(r"^[0-9a-f]{64}$")
_CASE_INT_KEYS = ("orders", "baskets", "reference_131", "fefo_126")
_CASE_LIST_KEYS = ("previous_131_missing", "changed_lot_orders")
_CASE_HEX_KEYS = ("source_plan", "closed_sha", "new_plan", "stock_sha")


def _canonical_json(obj: dict) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _typed_equal(a: object, b: object) -> bool:
    if type(a) is not type(b):
        return False
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(_typed_equal(a[k], b[k]) for k in a)
    if isinstance(a, list):
        return len(a) == len(b) and all(_typed_equal(x, y) for x, y in zip(a, b))
    return a == b


def _is_nonneg_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _is_hex64(value: object) -> bool:
    return isinstance(value, str) and bool(_HEX64.fullmatch(value))


def _validate_identity(result: object, expected_packet_sha: str) -> dict:
    if not isinstance(result, dict):
        raise ValueError("Identity receipt must be a JSON object")
    if result.get("format") != FORMAT_ID:
        raise ValueError(f"Unexpected identity format: {result.get('format')!r}")
    if (
        result.get("simulation_only") is not True
        or result.get("release_allowed") is not False
        or result.get("physical_confirmation") is not False
    ):
        raise ValueError("Invalid simulation safety flags")
    if result.get("packet_sha256") != expected_packet_sha:
        raise ValueError("packet_sha256 mismatch")

    cases = result.get("cases")
    if not isinstance(cases, dict) or set(cases.keys()) != EXPECTED_CASES:
        raise ValueError("Identity cases do not match the 8 required scenarios")

    for key, row in cases.items():
        if not isinstance(row, dict):
            raise ValueError(f"Case {key} must be a dict")
        for field in _CASE_INT_KEYS:
            if not _is_nonneg_int(row.get(field)):
                raise ValueError(f"Case {key}.{field} must be a non-negative int")
        for field in _CASE_LIST_KEYS:
            val = row.get(field)
            if not isinstance(val, list) or not all(isinstance(x, str) and x for x in val):
                raise ValueError(f"Case {key}.{field} must be a list of non-empty strings")
        for field in _CASE_HEX_KEYS:
            if not _is_hex64(row.get(field)):
                raise ValueError(f"Case {key}.{field} must be a 64-char hex digest")
    return result


def verify(snapshot: dict, dataset: Path, paired: dict, check_path: Path | None = None) -> tuple[dict, dict]:
    """Rebuild the identity receipt from verified inputs and optionally check a saved JSON file."""
    from rushproof.dock_identity import build_identity

    packet = build_packet(snapshot, dataset, paired)
    fefo_ids = original_fefo_ids(packet["snapshot"], paired["receipt"])
    rebuilt = _validate_identity(build_identity(packet, fefo_ids), packet_sha256(packet))
    canonical = _canonical_json(rebuilt)

    if check_path is not None:
        with check_path.open("rb") as stream:
            candidate = read_json(stream, 512 * 1024)
        _validate_identity(candidate, rebuilt["packet_sha256"])
        if not _typed_equal(candidate, rebuilt) or _canonical_json(candidate) != canonical:
            raise ValueError("Checked identity file differs from reconstructed receipt")
    return rebuilt, packet


def _format_text(result: dict, packet: dict, checked: bool) -> str:
    cases = result["cases"]
    adv_delay = cases["advance|21|20|10|9"]
    wait_delay = cases["wait|21|20|10|9"]
    adv_inc = cases["advance|20|20|10|9"]
    wait_inc = cases["wait|20|20|10|9"]

    primary = packet.get("primary") if isinstance(packet.get("primary"), dict) else {}
    p_qty = primary.get("quantity", 117)
    p_sku = primary.get("sku", "PART001")
    p_avail = primary.get("available_on", "2026-12-15")
    p_exp = primary.get("expires_on", "2027-01-13")

    hyp = result.get("hypothesis") if isinstance(result.get("hypothesis"), dict) else {}
    sec = packet.get("secondary") if isinstance(packet.get("secondary"), dict) else {}
    s_qty = hyp.get("quantity", sec.get("quantity", 9))
    s_sku = hyp.get("sku", sec.get("sku", "PART004"))
    s_exp = hyp.get("expires_on", sec.get("expires_on", "2027-01-10"))
    arrivals = hyp.get("arrivals") if isinstance(hyp.get("arrivals"), list) and len(hyp["arrivals"]) == 2 else ["2026-12-19", "2026-12-20"]
    arr_on_time, arr_late = arrivals[0], arrivals[1]
    days_left_late = (date.fromisoformat(s_exp) - date.fromisoformat(arr_late)).days

    missing_ids = adv_delay["previous_131_missing"]
    dropped_ref = len(missing_ids)
    missing_short = ", ".join(oid[:8] for oid in missing_ids) or "none"
    noun = "order" if dropped_ref == 1 else "orders"

    lines = [
        "Simulation only. Wait without physical confirmation and never dispatch.",
        (
            f"Hypotheses: {p_qty} {p_sku} available {p_avail} exp. {p_exp}, "
            f"and {s_qty} {s_sku} exp. {s_exp} slipping from {arr_on_time} to {arr_late}."
        ),
        (
            f"Delay rule: on {arr_late}, {s_sku} has {days_left_late} days left, "
            f"which fails strict >21 days and only qualifies under inclusive >=21 days."
        ),
        (
            f"Advancing on 2026-12-17 vs waiting: on strict {arr_late}, both end at "
            f"{adv_delay['orders']} vs {wait_delay['orders']} total orders, but wait keeps "
            f"{wait_delay['reference_131']}/131 reference orders while advance loses "
            f"{dropped_ref} reference {noun} ({missing_short}), keeping {adv_delay['reference_131']}/131."
        ),
        (
            f"Inclusive >=21 on {arr_late}: advance {adv_inc['orders']} orders "
            f"({adv_inc['reference_131']}/131 reference), wait {wait_inc['orders']} orders "
            f"({wait_inc['reference_131']}/131 reference)."
        ),
    ]
    if checked:
        digest = sha256((_canonical_json(result) + "\n").encode("utf-8")).hexdigest()
        lines.append(
            f"Checked receipt matches reconstructed canonical JSON (packet {result['packet_sha256'][:12]}, "
            f"identity {digest[:12]})."
        )
    else:
        lines.append(f"Verified packet {result['packet_sha256'][:12]}.")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, default=SNAPSHOT, help="native SCO snapshot exported by setup")
    parser.add_argument("--dataset", type=Path, default=ROOT / "dataset", help="official CSV directory")
    parser.add_argument(
        "--paired",
        type=str,
        default=str(DEFAULT_PAIRED),
        help="paired-promises.json path, or '-' to read from standard input",
    )
    parser.add_argument("--check", type=Path, default=None, help="verify an existing identity JSON file")
    parser.add_argument("--json", action="store_true", help="emit only canonical JSON to stdout")
    args = parser.parse_args(argv)

    phase = "paired receipt"
    try:
        if args.paired == "-":
            paired = read_json(sys.stdin.buffer, 512 * 1024)
        else:
            with Path(args.paired).open("rb") as stream:
                paired = read_json(stream, 512 * 1024)
        phase = "native SCO snapshot"
        with args.snapshot.open("rb") as stream:
            snapshot = read_json(stream, 2 * 1024 * 1024)
        phase = "dock identity reconstruction and check"
        result, packet = verify(snapshot, args.dataset, paired, check_path=args.check)
    except PacketRefused as error:
        parser.exit(1, f"Dock identity rejected. {error}. No shipment is confirmed.\n")
    except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError, OverflowError, RuntimeError, ImportError):
        parser.exit(1, f"Dock identity rejected. Check the {phase}. No shipment is confirmed.\n")

    if args.json:
        print(_canonical_json(result))
        return
    print(_format_text(result, packet, checked=args.check is not None))


if __name__ == "__main__":
    main()
