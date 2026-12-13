"""What the FEFO tie rule changes in the pick (simulation only, offline, not live SCO). Stdlib.

Our LotREST breaks equal expiry DAYS by lot id ("day_first"); the alternate rule breaks by the full expiry INSTANT and
then id ("timestamp_first"). build(dataset_dir, selection) replays the audited case once per policy and tie with
rushproof.lot_replay (official CSV read once, each plan computed once) and reports, for the alternative as it would
ship (after = each order on max(commit, as_of)), the pairs (order, sku) whose lot differs between the two rules.

Each source is handed to rushproof.lot_reassignment.build_receipt, which accepts it only when it is byte-for-byte
the audited source: the trail is therefore the replay, not a re-implementation. Order selection must not change
between the rules (changed_orders), and every changed pair must be one lot with the same quantity on each side;
anything else fails closed with ValueError. Values come from salesOrders.csv (OrderValue), not from SCO.
Nothing is cached between calls. No order, lot, count or date is fixed in this module.
"""
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from rushproof import lot_replay as LR
from rushproof.lot_reassignment import build_receipt

POLICIES = ("strict", "inclusive")
TIES = ("day_first", "timestamp_first")
KEYS = {"mode", "value_source", "policies", "sha256"}


def _fail(message):
    raise ValueError(message)


def _sha(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
                          .encode("utf-8")).hexdigest()


def _replay(dataset_dir, selection):
    """One pass: universe read once, each plan computed once, each source pinned by build_receipt."""
    if not isinstance(dataset_dir, Path):
        _fail("dataset_dir must be a pathlib.Path")
    as_of, through, warehouse = LR._selection(selection)
    orders, need, lots, table = LR._universe(dataset_dir, as_of, through, warehouse)
    ctx = (orders, need, lots, as_of)
    out = {}
    for policy, tie in LR.CASES:
        base, _ = LR._run(set(orders), "now", policy, tie, ctx)
        chosen = {n: LR._apply(base, selection[n], n) for n in ("reference", "alternative")}
        plans = {}
        for key, ids, mode in (("baseline", base, "schedule"), ("reference", chosen["reference"], "schedule"),
                               ("before", chosen["alternative"], "now"), ("after", chosen["alternative"], "schedule")):
            got, moves = LR._run(ids, mode, policy, tie, ctx)
            if got != ids:
                _fail(f"{policy}/{tie}: {key} cannot serve {len(ids - got)} selected orders")
            plans[key] = moves
        source = {"as_of": as_of.isoformat(), "warehouse": warehouse, "policy": policy, "tie": tie, "orders": table, **plans}
        out[(policy, tie)] = (build_receipt(source, policy, tie), plans["after"])
    return out


def _pairs(moves):
    pairs = {}
    for order_id, sku, lot, qty, expiry in moves:
        pairs.setdefault((order_id, sku), []).append((lot, qty, expiry))
    return pairs


def _policy(policy, day, timestamp):
    (day_receipt, day_after), (ts_receipt, ts_after) = day, timestamp
    a, b = day_receipt["alternative"], ts_receipt["alternative"]
    if (a["count"], a["retained"]) != (b["count"], b["retained"]):
        _fail(f"{policy}: the tie rule changed the alternative's totals")
    day_pairs, ts_pairs = _pairs(day_after), _pairs(ts_after)
    day_ids, ts_ids = {k[0] for k in day_pairs}, {k[0] for k in ts_pairs}
    changed_orders = len(day_ids ^ ts_ids)
    if changed_orders or set(day_pairs) != set(ts_pairs):
        _fail(f"{policy}: the tie rule changed the selected orders or SKUs; a lot comparison would be misleading")
    changes = []
    for key in sorted(day_pairs):
        left, right = day_pairs[key], ts_pairs[key]
        if left == right:
            continue
        if sum(q for _, q, _ in left) != sum(q for _, q, _ in right):
            _fail(f"{policy}: {key} changes quantity between tie rules")
        if len(left) != 1 or len(right) != 1:
            _fail(f"{policy}: {key} splits across lots differently; not a one-lot swap")
        (dl, dq, de), (tl, tq, te) = left[0], right[0]
        changes.append({"order_id": key[0], "sku": key[1], "quantity": dq, "day_lot": dl, "day_expiry": de,
                        "timestamp_lot": tl, "timestamp_expiry": te})
    return {"orders": a["count"], "retained": a["retained"], "changed_orders": changed_orders,
            # Count orders with a different physical pick, not distinct lot IDs.
            "changed_lots": len({c["order_id"] for c in changes}), "changes": changes,
            "day_source_sha256": day_receipt["source_sha256"], "timestamp_source_sha256": ts_receipt["source_sha256"]}


def build(dataset_dir, selection):
    # Use the same private snapshot as lot_replay.reproduce during a refresh.
    runs = _replay(dataset_dir, deepcopy(selection))
    body = {"mode": "simulation", "value_source": "salesOrders.csv",
            "policies": {p: _policy(p, runs[(p, "day_first")], runs[(p, "timestamp_first")]) for p in POLICIES}}
    body["sha256"] = _sha({k: v for k, v in body.items() if k != "sha256"})
    return body


def _same(got, want, path):
    if type(got) is not type(want):
        _fail(f"{path}: type {type(got).__name__} != {type(want).__name__}")
    if type(want) is dict:
        if set(got) != set(want):
            _fail(f"{path}: keys {sorted(set(got) ^ set(want), key=repr)} differ")
        for key in want:
            _same(got[key], want[key], f"{path}.{key}")
    elif type(want) is list:
        if len(got) != len(want):
            _fail(f"{path}: {len(got)} items != {len(want)}")
        for i, (x, y) in enumerate(zip(got, want)):
            _same(x, y, f"{path}[{i}]")
    elif got != want:
        _fail(f"{path}: {got!r} != {want!r}")


def verify(dataset_dir, selection, receipt):
    receipt = deepcopy(receipt)
    if type(receipt) is not dict or set(receipt) != KEYS:
        _fail(f"receipt must have exactly the keys {sorted(KEYS)}")
    try:
        own = _sha({k: v for k, v in receipt.items() if k != "sha256"})
    except (TypeError, ValueError) as error:
        _fail(f"receipt is not canonical JSON: {error}")
    if own != receipt["sha256"]:
        _fail("receipt sha256 does not match its content")
    _same(receipt, build(dataset_dir, selection), "receipt")   # a recomputed hash is not enough: rebuild and compare
    return True
