"""Receiving shortfall replay on the pinned conditional receiving plan (offline simulation, expiry never confirmed).

python3 -m tools.receiving_shortfall --snapshot PATH --dataset PATH

Conditions and limits:
- Uses the verified 11 December stock snapshot (389 orders) and the pinned plan operator/receiving-horizon.json.
  Every one of its 17 lines becomes a hypothetical lot at its ETA, with the required quantity and an expiry equal to
  minimum_expiry_inclusive. That expiry is a hypothesis, never a confirmed shelf life.
- Orders ship on ship_by. Allocation is rushproof.baseline.allocate (atomic FEFO by date and ID), the same policy in
  every scenario, so nothing here is a gain over FEFO.
- Only PART001 varies, one lot per comparison: a4d7b9fc delivers 430 or 429, 81b8b7b9 delivers 27 or 28 of its 260
  announced. Announced supply is never increased and unused units of 81b8b7b9 are not counted.
- strict: expiry > ship_by + 21 days. inclusive: expiry >= ship_by + 21 days, run as > 20 days on a copy.
- The official CSVs are hash-checked (scripts.dispatch_reference, cut-off 2026-12-25) and each plan line must match a
  shipment line by shipment, supplier, SKU and ETA day with at least the planned units announced.
Nothing is written, sent or promised.
"""
from __future__ import annotations

import argparse
import copy
from datetime import date, timedelta
import json
from pathlib import Path
import sys

from rushproof import baseline
from rushproof.reviewer_build import snapshot_identity
from rushproof.triage import json_sha256
from scripts import dispatch_reference
from scripts import serve_triage

PLAN_PATH = Path(__file__).resolve().parents[1] / "operator" / "receiving-horizon.json"
FULL = "a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0"
PARTIAL = "81b8b7b9-c823-4381-a91b-d9d44fc91f95"
SKU = "PART001"
POLICIES = {"strict": 21, "inclusive": 20}
SEARCH_FROM, SEARCH_TO = date(2026, 12, 12), date(2027, 12, 31)


def _plan():
    plan = json.loads(PLAN_PATH.read_text(encoding="utf-8"))
    body = {key: value for key, value in plan.items() if key != "evidence_sha256"}
    if json_sha256(body) != plan.get("evidence_sha256") or plan["evidence_sha256"] != serve_triage.LOT_RULE_HORIZON:
        raise ValueError("operator/receiving-horizon.json is not the pinned receiving plan")
    if plan.get("snapshot_sha256") != serve_triage.ARRIVAL_SNAPSHOT:
        raise ValueError("the pinned plan belongs to another snapshot")
    return plan


def _check_lines(plan, dataset):
    rows = dispatch_reference.build_reference_rows(dataset, cutoff=date(2026, 12, 25))
    announced = {}
    for _leg, shipment, _po, _line, sku, units, supplier, _status, _place, eta, _delivered in rows["legs"]:
        key = (shipment, supplier, sku, (eta or "")[:10])
        announced[key] = announced.get(key, 0) + units
    lines = []
    for shipment in plan["shipments"]:
        for line in shipment["lines"]:
            key = (shipment["shipment_id"], shipment["supplier_id"], line["sku"], line["eta"])
            if announced.get(key, 0) < line["required_quantity"]:
                raise ValueError(f"plan line {key} has no matching announced shipment line in the official CSVs")
            lines.append({"shipment": shipment["shipment_id"], "announced": announced[key], **line})
    if len(lines) != 17:
        raise ValueError(f"expected 17 plan lines, found {len(lines)}")
    return lines


def _lots(lines, overrides):
    """Hypothetical lots for the 17 lines. overrides: {shipment: [(suffix, quantity, expiry), ...]} for PART001."""
    lots = []
    for line in lines:
        lot_id = f"arrival:{line['shipment']}:{line['sku']}"
        parts = overrides.get(line["shipment"]) if line["sku"] == SKU else None
        parts = parts or [("", line["required_quantity"], line["minimum_expiry_inclusive"])]
        if sum(part[1] for part in parts) > line["announced"]:
            raise ValueError("split lots may not exceed the announced quantity")
        for suffix, quantity, expiry in parts:
            lots.append({"id": lot_id + suffix, "sku": line["sku"], "quantity": quantity,
                         "available_on": line["eta"], "expires_on": expiry})
    return lots


def _run(snapshot, shelf, lines, overrides):
    case = {**copy.deepcopy(snapshot), "min_shelf_life_days": shelf}
    case["lots"] = case["lots"] + _lots(lines, overrides)
    plan = baseline.allocate(case)
    served = {row["order_id"] for row in plan}
    return {"complete": len(served),
            "missed": sorted(order["id"] for order in snapshot["orders"] if order["id"] not in served),
            "plan_sha256": json_sha256(plan)}


def _min_expiry(snapshot, shelf, lines, build, target):
    """Earliest expiry day giving target complete orders, checked against the day before. None if never."""
    day = SEARCH_FROM
    while day <= SEARCH_TO:
        if _run(snapshot, shelf, lines, build(day.isoformat()))["complete"] == target:
            before = _run(snapshot, shelf, lines, build((day - timedelta(days=1)).isoformat()))["complete"]
            if before >= target:
                raise ValueError("expiry threshold is not monotone around " + day.isoformat())
            return day.isoformat()
        day += timedelta(days=1)
    return None


def replay(snapshot, dataset):
    if not isinstance(snapshot, dict) or snapshot_identity(snapshot) != serve_triage.ARRIVAL_SNAPSHOT:
        raise ValueError("snapshot is not the verified 2026-12-11 snapshot")
    identity = snapshot_identity(snapshot)
    lines = _check_lines(_plan(), dataset)
    by_shipment = {line["shipment"]: line for line in lines if line["sku"] == SKU}
    full_exp = by_shipment[FULL]["minimum_expiry_inclusive"]
    part_exp = by_shipment[PARTIAL]["minimum_expiry_inclusive"]
    total = len(snapshot["orders"])
    results = {}
    for name, shelf in POLICIES.items():
        short = {FULL: [("", 429, full_exp)]}
        results[name] = {
            "original": _run(snapshot, shelf, lines, {FULL: [("", 430, full_exp)], PARTIAL: [("", 27, part_exp)]}),
            "short": _run(snapshot, shelf, lines, {**short, PARTIAL: [("", 27, part_exp)]}),
            "restored": _run(snapshot, shelf, lines, {**short, PARTIAL: [("", 28, part_exp)]}),
            # 28 units of one lot sharing one expiry.
            "whole_min_expiry": _min_expiry(snapshot, shelf, lines,
                                            lambda e: {**short, PARTIAL: [("", 28, e)]}, total),
            # The 27 keep the plan's hypothesis, one extra unit is a separate lot with its own expiry.
            "extra_min_expiry": _min_expiry(snapshot, shelf, lines,
                                            lambda e: {**short, PARTIAL: [("", 27, part_exp), (":extra", 1, e)]},
                                            total),
        }
    if snapshot_identity(snapshot) != identity:
        raise ValueError("snapshot changed during the replay")
    return {"simulation": True, "expiry_confirmed": False, "snapshot_sha256": identity,
            "plan_sha256": serve_triage.LOT_RULE_HORIZON, "results": results}


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python3 -m tools.receiving_shortfall", description=__doc__.splitlines()[0])
    parser.add_argument("--snapshot", required=True, help="verified stock snapshot JSON")
    parser.add_argument("--dataset", required=True, help="folder with the official SCO CSV files")
    args = parser.parse_args(argv)
    try:
        snapshot = json.loads(Path(args.snapshot).read_text(encoding="utf-8"))
        text = json.dumps(replay(snapshot, args.dataset), indent=1, sort_keys=True) + "\n"
    except (ValueError, OSError, KeyError, TypeError) as error:
        print(f"receiving_shortfall: {error}", file=sys.stderr)
        return 1
    buffer = getattr(sys.stdout, "buffer", None)
    if buffer is None:
        sys.stdout.write(text)
    else:
        buffer.write(text.encode("utf-8"))
        buffer.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
