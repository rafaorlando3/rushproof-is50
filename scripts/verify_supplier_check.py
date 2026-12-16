"""Reproduce the Monday supplier comparison from the pinned contest CSVs, offline.

Run python3 -m scripts.verify_supplier_check PATH_TO_DATASET. No live SCO connection,
supplier response or dispatch is implied. Strict and inclusive have separate target sets.
"""
import argparse
import csv
from collections import Counter, defaultdict
from datetime import date
import hashlib
import json
from pathlib import Path
import sqlite3
import sys

from rushproof import monday, monday_detail
from rushproof.baseline import allocate
from rushproof.oracle import check_plan
from rushproof.recovery_verify import verify
from scripts.supplier_inputs import load_inputs


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _digest(value):
    return hashlib.sha256(json.dumps(value, separators=(",", ":"), sort_keys=True).encode()).hexdigest()


def repair(orders, lots, missing, free, min_days):
    """FEFO fills a fixed set in promise order, without reallocating held stock."""
    if type(min_days) is not int or min_days < 0 or not isinstance(missing, dict):
        return None
    if not missing:
        return []
    try:
        if any(type(n) is not int or n < 0 for n in free.values()):
            return None
        pool = dict(free)
        jobs = []
        for oid, skus in missing.items():
            due = date.fromisoformat(orders[oid])
            if not isinstance(skus, dict) or not skus:
                return None
            for sku, qty in skus.items():
                if type(qty) is not int or qty < 1:
                    return None
                jobs.append((due, oid, sku, qty))
        jobs.sort()
        ranked = {}
        for lid, lot in lots.items():
            ranked.setdefault(lot["sku"], []).append(lid)
        for ids in ranked.values():
            ids.sort(key=lambda lid: (date.fromisoformat(lots[lid]["expires_on"]), lid))
        plan = []
        for due, oid, sku, qty in jobs:
            left = qty
            for lid in ranked.get(sku, ()):
                have = pool.get(lid, 0)
                if have < 1:
                    continue
                lot = lots[lid]
                if date.fromisoformat(lot["available_on"]) > due:
                    continue
                life = (date.fromisoformat(lot["expires_on"]) - due).days
                if life < min_days:
                    continue
                take = min(have, left)
                pool[lid] = have - take
                plan.append({"order_id": oid, "lot_id": lid, "quantity": take})
                left -= take
                if left == 0:
                    break
            if left:
                return None
        return plan
    except (KeyError, TypeError, ValueError):
        return None


def _blocked(due, lots, missing, free, days):
    # A failed greedy pass alone is insufficient. Exhibit a single demand exceeding
    # all free eligible capacity on its date, or refuse to report a failure.
    for oid in sorted(missing):
        for part, need in sorted(missing[oid].items()):
            by = date.fromisoformat(due[oid])
            supply = sum(free[k] for k, lot in lots.items()
                         if lot["sku"] == part and lot["available_on"] <= due[oid]
                         and (date.fromisoformat(lot["expires_on"]) - by).days >= days)
            if supply < need:
                return dict(order=oid, sku=part, due=due[oid], need=need, eligible_free=supply)
    raise ValueError("Missing independent shortage witness")


def _trial(snapshot, incoming, sources, plan, days):
    # Freeze each retained assignment. A removed shipment takes its unused units
    # with it. Only replace the missing components in the original orders.
    lots = {r["id"]: r for r in snapshot["lots"] + incoming}
    due = {o["id"]: o["ship_by"] for o in snapshot["orders"]}
    spare = {k: r["quantity"] for k, r in lots.items()}
    gaps = defaultdict(lambda: defaultdict(Counter))
    for row in plan:
        key = row["lot_id"]
        spare[key] -= row["quantity"]
        if key in sources:
            gaps[sources[key]][row["order_id"]][lots[key]["sku"]] += row["quantity"]
    _require(min(spare.values()) >= 0, "Invalid starting inventory")

    failures, receipts = {}, {}
    shipments = sorted(set(sources.values()))
    for sid in shipments:
        missing = gaps.get(sid, {})
        remaining = {k: v for k, v in lots.items() if sources.get(k) != sid and spare[k] > 0}
        free = {k: spare[k] for k in remaining}
        patch = repair(due, remaining, missing, free, days)
        if patch is None:
            failures[sid] = _blocked(due, remaining, missing, free, days)
            continue
        # The oracle checks only the delta. The frozen plan already passed verify().
        delta = dict(snapshot, orders=[dict(id=i, demand=dict(parts), ship_by=due[i])
                                       for i, parts in missing.items()],
                     lots=[dict(lot, quantity=free[k]) for k, lot in remaining.items()])
        _require(monday._ids(patch) == set(missing) and not check_plan(delta, patch),
                 f"Bad replacement for {sid}")
        receipts[sid] = _digest(patch)
    return dict(kept=len(receipts), failed=failures, repair_digest=_digest(receipts))


def reproduce(snapshot, inbound):
    forecast = monday.build_monday(snapshot, inbound, [])
    detail = monday_detail.build(snapshot, forecast, inbound, monday_detail.binding(forecast, inbound))
    claim = detail.get("supplier_check")
    _require(claim is not None, "Dataset differs from the Monday supplier experiment")
    accepted, _ = monday._accept_lines(inbound, date.fromisoformat(snapshot["as_of"]))
    sources = {r["lot_id"]: r["shipment_id"] for r in accepted}
    selected = {r["line_id"]: r for r in claim["lines"]}
    changes = set()
    for row in accepted:
        line = selected.get(row["shipment_line_id"])
        if line:
            _require(row["supplier_id"] == claim["supplier"] and row["sku"] == line["sku"]
                     and row["quantity"] == line["line_quantity"] and str(row["eta"]) == line["eta"],
                     "The two lines must match the displayed shipment facts")
            changes.add(row["lot_id"])
    total = len(set(sources.values()))
    _require(total == claim["total"] and len(changes) == 2, "Unexpected scope")
    original = monday._hypothetical(accepted, 60, 0)
    revised = [dict(r, expires_on=claim["expiry_min"]) if r["id"] in changes else r for r in original]
    _require(all(r["expires_on"] <= claim["expiry_min"] for r in original if r["id"] in changes),
             "The revised expiry shortens a line")
    results = {}
    for name, days in (("strict", 22), ("inclusive", 21)):
        # Existing allocator implements > N calendar days, so >= 21 maps to > 20.
        case = dict(snapshot, min_shelf_life_days=days - 1)
        on_hand = allocate(case)
        protected = monday._ids(on_hand)
        target, _, additional = monday._complete(case, on_hand, protected, accepted, 60, 0)
        plan = on_hand + additional
        _require(monday._ids(plan) == target, "Original order list mismatch")
        result = dict(orders=len(target), protected=len(protected), order_ids_sha256=_digest(sorted(target)))
        for label, pool in (("before", original), ("after", revised)):
            whole = dict(case, lots=case["lots"] + pool)
            _require(not verify(whole, on_hand, plan, protected), "Invalid protected plan")
            result[label] = _trial(case, pool, sources, plan, days)
        observed = dict(orders=len(target), before=result["before"]["kept"], after=result["after"]["kept"])
        _require(observed == claim[name], f"{name} does not match the displayed counts")
        results[name] = result
    return dict(mode="offline simulation", expiry_verified=False, release_allowed=False, shipments=total,
                supplier=claim["supplier"], assumed_expiry=claim["expiry_min"], lines=claim["lines"],
                snapshot_sha256=claim["snapshot_sha256"], rules=results)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--json", action="store_true", help="Print failure witnesses and order-set hashes")
    args = parser.parse_args()
    try:
        result = reproduce(*load_inputs(args.dataset))
    except (ValueError, OSError, TypeError, KeyError, RuntimeError, ArithmeticError, csv.Error, sqlite3.Error) as exc:
        print(f"Supplier check unavailable: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(result, sort_keys=True, indent=2))
    else:
        print(f"Offline simulation. {result['supplier']} expiry unconfirmed. No dispatch.")
        print(f"Assume both lines expire on {result['assumed_expiry']} instead of ETA + 60 days.")
        for line in result["lines"]:
            print(f"  {line['sku']} / {line['line_id']} / {line['line_quantity']} units")
        print("Remove one shipment at a time. Successful scenarios retain every original order.")
        for label, item in result["rules"].items():
            rule = ">21" if label == "strict" else ">=21"
            print(f"{label} ({rule} days): {item['before']['kept']}/{result['shipments']} to "
                  f"{item['after']['kept']}/{result['shipments']} scenarios keep all {item['orders']} orders.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
