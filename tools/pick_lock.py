"""Replan before picking versus lock the picked plan: how short-lived may one extra PART001 unit be?

python3 -m tools.pick_lock --snapshot PATH --dataset PATH

Starts from the tools.receiving_shortfall "short" case (a4d7b9fc delivers 429, 81b8b7b9 keeps 27 with the plan's
hypothetical expiry, every other lot unchanged), where atomic FEFO completes 388 baskets and misses one target.
Only one separate unit of 81b8b7b9 PART001 is added (lot id suffix :extra, available on the shipment ETA).

flexible: replan everything before picking (rushproof.baseline.allocate on all lots).
locked:   the 388 baskets keep their exact lines. The target is filled atomically from what is left after
          subtracting that plan, every SKU of its demand, lots by expiry then ID, on its own ship_by.
For each policy (strict > 21 days, inclusive >= 21 days) it returns the earliest expiry of the extra unit that
completes all baskets, checked against the day before. Simulation only: arrival and expiry are not confirmed, the
ship day never moves, and nothing here claims an advantage over FEFO.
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
from scripts import serve_triage
from tools import receiving_shortfall as shortfall

SKU = shortfall.SKU


def _eligible(lot, order, shelf):
    ship = date.fromisoformat(order["ship_by"])
    return (date.fromisoformat(lot["available_on"]) <= ship
            and date.fromisoformat(lot["expires_on"]) > ship + timedelta(days=shelf))


def _case(snapshot, shelf, lines, overrides):
    case = {**copy.deepcopy(snapshot), "min_shelf_life_days": shelf}
    case["lots"] = case["lots"] + shortfall._lots(lines, overrides)
    return case


def _fill_locked(case, short_plan, target, shelf):
    """Target lines from the balance left by the untouched short plan, or None if any SKU falls short."""
    used = {}
    for row in short_plan:
        used[row["lot_id"]] = used.get(row["lot_id"], 0) + row["quantity"]
    balance = {lot["id"]: lot["quantity"] - used.get(lot["id"], 0) for lot in case["lots"]}
    if any(units < 0 for units in balance.values()):
        raise ValueError("the short plan uses more than a lot holds")
    lines = []
    for sku in sorted(target["demand"]):
        need = int(target["demand"][sku])
        for lot in sorted((lot for lot in case["lots"] if lot["sku"] == sku), key=lambda l: (l["expires_on"], l["id"])):
            if need and balance[lot["id"]] > 0 and _eligible(lot, target, shelf):
                take = min(need, balance[lot["id"]])
                lines.append({"order_id": target["id"], "lot_id": lot["id"], "quantity": take})
                balance[lot["id"]] -= take
                need -= take
        if need:
            return None
    return lines


def _by_pair(plan):
    totals = {}
    for row in plan:
        key = (row["order_id"], row["lot_id"])
        totals[key] = totals.get(key, 0) + row["quantity"]
    return totals


def _pairs_plan(totals):
    return [{"order_id": o, "lot_id": l, "quantity": q} for (o, l), q in sorted(totals.items()) if q > 0]


def _one_swap(case, short_plan, target, shelf, extra_id, total):
    """First feasible single PART001 unit swap, by donor day, donor ID and lot: the donor takes the extra unit
    instead of one unit of an earlier lot line, and the target is then filled from the balance. Before picking only."""
    from rushproof.report import plan_summary
    lots = {lot["id"]: lot for lot in case["lots"]}
    orders = {order["id"]: order for order in case["orders"]}
    extra = lots[extra_id]
    candidates = sorted({(orders[row["order_id"]]["ship_by"], row["order_id"], row["lot_id"]) for row in short_plan
                         if lots[row["lot_id"]]["sku"] == SKU and row["lot_id"] != extra_id})
    before = _by_pair(short_plan)
    for ship_by, donor, old_lot in candidates:
        if not _eligible(extra, orders[donor], shelf):
            continue
        totals = dict(before)
        totals[(donor, old_lot)] -= 1
        totals[(donor, extra_id)] = totals.get((donor, extra_id), 0) + 1
        swapped = _pairs_plan(totals)
        added = _fill_locked(case, swapped, target, shelf)
        if added is None:
            continue
        final = _by_pair(swapped + added)
        plan = _pairs_plan(final)
        if plan_summary(case, plan)["complete_orders"] != total:
            continue
        changes = [{"order_id": o, "lot_id": l, "quantity": final.get((o, l), 0) - before.get((o, l), 0)}
                   for (o, l) in sorted(set(final) | set(before)) if final.get((o, l), 0) != before.get((o, l), 0)]
        return {"donor_id": donor, "donor_ship_by": ship_by, "old_lot_id": old_lot, "extra_lot_id": extra_id,
                "complete": total, "plan_sha256": json_sha256(plan), "changes": changes}
    return None


def _min_day(test):
    """Earliest day where test(day) is true and test(day before) is false. None if never true."""
    day = shortfall.SEARCH_FROM
    while day <= shortfall.SEARCH_TO:
        if test(day.isoformat()):
            if test((day - timedelta(days=1)).isoformat()):
                raise ValueError("threshold is not monotone around " + day.isoformat())
            return day.isoformat()
        day += timedelta(days=1)
    return None


def replay(snapshot, dataset):
    if not isinstance(snapshot, dict) or snapshot_identity(snapshot) != serve_triage.ARRIVAL_SNAPSHOT:
        raise ValueError("snapshot is not the verified 2026-12-11 snapshot")
    identity = snapshot_identity(snapshot)
    lines = shortfall._check_lines(shortfall._plan(), dataset)
    part001 = {line["shipment"]: line for line in lines if line["sku"] == shortfall.SKU}
    full_exp = part001[shortfall.FULL]["minimum_expiry_inclusive"]
    part_exp = part001[shortfall.PARTIAL]["minimum_expiry_inclusive"]
    short = {shortfall.FULL: [("", 429, full_exp)], shortfall.PARTIAL: [("", 27, part_exp)]}
    orders = {order["id"]: order for order in snapshot["orders"]}
    total = len(orders)
    results = {}
    for name, shelf in shortfall.POLICIES.items():
        short_case = _case(snapshot, shelf, lines, short)
        short_plan = baseline.allocate(short_case)
        served = {row["order_id"] for row in short_plan}
        missed = sorted(set(orders) - served)
        if len(missed) != 1:
            raise ValueError(f"{name}: expected one basket outside the short plan, found {len(missed)}")
        target = orders[missed[0]]

        def with_extra(expiry):
            return {**short, shortfall.PARTIAL: [("", 27, part_exp), (":extra", 1, expiry)]}

        def flexible(expiry):
            return len({row["order_id"] for row in baseline.allocate(_case(snapshot, shelf, lines, with_extra(expiry)))}) == total

        def locked_lines(expiry):
            return _fill_locked(_case(snapshot, shelf, lines, with_extra(expiry)), short_plan, target, shelf)

        locked_min = _min_day(lambda expiry: locked_lines(expiry) is not None)
        result = {
            "target_id": target["id"],
            "target_ship_by": target["ship_by"],
            "short_complete": len(served),
            "short_plan_sha256": json_sha256(short_plan),
            "flexible_min_expiry": _min_day(flexible),
            "locked_min_expiry": locked_min,
        }
        flexible_min = result["flexible_min_expiry"]
        if flexible_min is not None:
            flex_case = _case(snapshot, shelf, lines, with_extra(flexible_min))
            flex_pairs, short_pairs = _by_pair(baseline.allocate(flex_case)), _by_pair(short_plan)
            changed = {
                oid for oid, lot in short_pairs.keys() | flex_pairs.keys()
                if oid in served and short_pairs.get((oid, lot)) != flex_pairs.get((oid, lot))
            }
            result["flexible_changed_ids"] = sorted(changed)
            extra_id = f"arrival:{shortfall.PARTIAL}:{SKU}:extra"
            result["one_swap"] = _one_swap(flex_case, short_plan, target, shelf, extra_id, total)
        if locked_min is not None:
            eve = (date.fromisoformat(locked_min) - timedelta(days=1)).isoformat()
            new_lines = locked_lines(locked_min)
            locked_plan = short_plan + new_lines
            # Independent check of the whole locked plan: eligibility, lot capacity and complete baskets.
            from rushproof.report import plan_summary
            summary = plan_summary(_case(snapshot, shelf, lines, with_extra(locked_min)), locked_plan)
            if summary["complete_orders"] != total:
                raise ValueError(f"{name}: locked plan does not complete every basket")
            result.update({
                "locked_before": len(served) + (locked_lines(eve) is not None),
                "locked_at": summary["complete_orders"],
                "locked_new_lines": new_lines,
                "locked_plan_sha256": json_sha256(locked_plan),
            })
        results[name] = result
    if snapshot_identity(snapshot) != identity:
        raise ValueError("snapshot changed during the replay")
    return {"simulation": True, "expiry_confirmed": False, "snapshot_sha256": identity,
            "plan_sha256": serve_triage.LOT_RULE_HORIZON, "results": results}


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python3 -m tools.pick_lock", description=__doc__.splitlines()[0])
    parser.add_argument("--snapshot", required=True, help="verified stock snapshot JSON")
    parser.add_argument("--dataset", required=True, help="folder with the official SCO CSV files")
    args = parser.parse_args(argv)
    try:
        snapshot = json.loads(Path(args.snapshot).read_text(encoding="utf-8"))
        text = json.dumps(replay(snapshot, args.dataset), indent=1, sort_keys=True) + "\n"
    except (ValueError, OSError, KeyError, TypeError) as error:
        print(f"pick_lock: {error}", file=sys.stderr)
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
