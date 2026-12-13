"""Portable replay of the four lot reassignment receipts (simulation only, never a delivery promise). Stdlib.

reproduce(dataset_dir, selection) needs only the four official CSV files (verified by SHA-256 on the exact bytes
that are parsed, each read once) and the audited selection (verified by canonical SHA-256 and by type). It:

1. builds the 146 open orders due by selection["risk_through"], ordered by (commit day, placed day, id), with
   BOM-expanded demand, baskets and face value in cents;
2. runs the unchanged rushproof.baseline.allocate on all of them, reserving on as_of, to get the chronological
   plan, then applies the explicit add/drop deltas of the selection to get the reference and the alternative;
3. re-runs FEFO for each subset: baseline and reference on each order's ship day max(commit, as_of), the
   alternative both on as_of ("before") and on its ship day ("after"), for strict (expiry > ship + 21) and
   inclusive (>= 21), with ties broken by expiry day then lot id ("day_first") or by expiry timestamp then lot id
   ("timestamp_first");
4. hands each source to rushproof.lot_reassignment.build_receipt, which accepts it only if it is byte-for-byte
   the audited source (pinned digest).

No plan, ID or metric is written in this module; it only pins input digests.
"""
import csv
import hashlib
import io
import json
import re
from collections import Counter
from copy import deepcopy
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.lot_reassignment import build_receipt

CSV_SHA256 = {
    "salesOrders.csv": "c69f348703a51cf5eddb7a8397734d513f77bf786a12e9806473c65badaad0f1",
    "salesOrderLines.csv": "3f3366b587f2eb19a53517fe208662f3e0b62023d812f618ec6ce438ece23496",
    "BOM.csv": "840d398e22e3787031881cc6ba788cf7108c64499f54f41ca6bff1e911a77c16",
    "productInventory.csv": "18791bc28acfb60d9817953a66834a31b1417be0d794702c0a09ca5274315104",
}
SELECTION_SHA256 = "c624cc7dc2c2f4694c77ab98c81a7766ef779ae1f65a1c3caaa9e3f8e017b855"
SELECTION_KEYS = {"as_of", "risk_through", "warehouse", "reference", "alternative"}
DELTA_KEYS = {"add", "drop"}
CASES = (("strict", "day_first"), ("strict", "timestamp_first"), ("inclusive", "day_first"), ("inclusive", "timestamp_first"))
SHELF = {"strict": 21, "inclusive": 20}   # allocate excludes expiry <= ship + n: 21 -> "> 21", 20 -> ">= 21"
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


def _fail(message):
    raise ValueError(message)


def _canonical(obj):
    return hashlib.sha256(json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
                          .encode()).hexdigest()


def _day(value, what):
    if type(value) is not str or not _DAY.fullmatch(value):
        _fail(f"{what} must be YYYY-MM-DD, got {value!r}")
    try:
        return date.fromisoformat(value)
    except ValueError:
        _fail(f"{what} is not a civil date: {value!r}")


def _ids(value, what):
    if type(value) is not list or any(type(i) is not str or not i for i in value) or len(set(value)) != len(value):
        _fail(f"{what} must be a list of unique non-empty ids")
    return value


def _selection(selection):
    if type(selection) is not dict or set(selection) != SELECTION_KEYS:
        _fail(f"selection must have exactly the keys {sorted(SELECTION_KEYS)}")
    as_of, through = _day(selection["as_of"], "as_of"), _day(selection["risk_through"], "risk_through")
    if type(selection["warehouse"]) is not str or not selection["warehouse"]:
        _fail("warehouse must be text")
    for name in ("reference", "alternative"):
        delta = selection[name]
        if type(delta) is not dict or set(delta) != DELTA_KEYS:
            _fail(f"{name} must have exactly the keys add and drop")
        _ids(delta["add"], f"{name}.add")
        _ids(delta["drop"], f"{name}.drop")
    try:
        digest = _canonical(selection)
    except (TypeError, ValueError) as error:
        _fail(f"selection is not canonical JSON: {error}")
    if digest != SELECTION_SHA256:
        _fail(f"selection differs from the audited version ({digest[:12]})")
    return as_of, through, selection["warehouse"]


def _rows(dataset_dir, name):
    try:
        raw = (dataset_dir / name).read_bytes()          # read once; the hash covers exactly these bytes
    except OSError as error:
        _fail(f"{name} unavailable: {error.strerror or error}")
    if hashlib.sha256(raw).hexdigest() != CSV_SHA256[name]:
        _fail(f"{name} differs from the official file")
    return list(csv.DictReader(io.StringIO(raw.decode("utf-8-sig"), newline="")))


def _whole(text, what):
    try:
        value = Decimal(text)
    except (InvalidOperation, TypeError):
        _fail(f"{what} is not a number: {text!r}")
    if not value.is_finite() or value != value.to_integral_value() or value < 0:
        _fail(f"{what} is not a whole quantity: {text!r}")
    return int(value)


def _universe(dataset_dir, as_of, through, warehouse):
    so, sl, bom_rows, inv = (_rows(dataset_dir, n) for n in ("salesOrders.csv", "salesOrderLines.csv", "BOM.csv", "productInventory.csv"))
    open_orders = sorted((o for o in so if o["Status"] == "Open" and _day(o["CommittedShipDate"], "commit") <= through),
                         key=lambda o: (o["CommittedShipDate"], o["PlacedDate"], o["ID"]))
    orders = {o["ID"]: o for o in open_orders}
    if len(orders) != len(open_orders):
        _fail("duplicate sales order id")
    for o in open_orders:
        if _day(o["PlacedDate"], "placed") > as_of or o["ValueCurrency"] != "USD":
            _fail(f"order {o['ID']} is outside the replay assumptions")
    bom = {}
    for r in bom_rows:
        if r["Is Alternate"] != "NO" or r["Unit of Measure"].upper() != "EACH" or r["Parent Item Id"]:
            _fail(f"BOM row {r['bomid']} is outside the replay assumptions")
        bom.setdefault(r["ProductId"], Counter())[r["ItemId"]] += _whole(r["Quantity"], f"BOM {r['bomid']}")
    need, baskets = {k: Counter() for k in orders}, Counter()
    for r in sl:
        k = r["OrderId"]
        if k not in orders:
            continue
        if r["Status"] != "Active" or r["UoM"] != "Each" or r["ProductId"] not in bom:
            _fail(f"line {r['ID']} is outside the replay assumptions")
        n = _whole(r["Quantity"], f"line {r['ID']}")
        baskets[k] += n
        for sku, per in bom[r["ProductId"]].items():
            need[k][sku] += per * n
    if any(not need[k] for k in orders):
        _fail("an open order has no demand")
    skus = {sku for d in need.values() for sku in d}
    lots = {}
    for r in inv:
        if r["LocationId"] != warehouse or r["ProductId"] not in skus or not _whole(r["Quantity"], f"lot {r['id']}"):
            continue
        if r["id"] in lots or r["UoM"] != "Each":
            _fail(f"lot {r['id']} is duplicated or not in units")
        lots[r["id"]] = r
    table = {k: [o["CommittedShipDate"], baskets[k], int(round(Decimal(o["OrderValue"]) * 100))] for k, o in orders.items()}
    return orders, need, lots, table


def _run(ids, ship_mode, policy, tie, ctx):
    orders, need, lots, as_of = ctx
    key = (lambda lid: lots[lid]["ExpirationDate"] + "|" + lid) if tie == "timestamp_first" else (lambda lid: lid)
    back = {key(lid): lid for lid in lots}
    snapshot = {
        "as_of": as_of.isoformat(), "min_shelf_life_days": SHELF[policy],
        "lots": [{"id": key(lid), "sku": r["ProductId"], "quantity": _whole(r["Quantity"], lid),
                  "expires_on": r["ExpirationDate"][:10], "available_on": as_of.isoformat()} for lid, r in lots.items()],
        "orders": [{"id": k, "demand": dict(need[k]),
                    "ship_by": as_of.isoformat() if ship_mode == "now" else max(as_of.isoformat(), orders[k]["CommittedShipDate"])}
                   for k in orders if k in ids],
    }
    priority = {k: i for i, k in enumerate(orders)}
    plan = allocate(snapshot, order_priority=priority)
    moves = []
    for line in plan:
        lid = back[line["lot_id"]]
        moves.append([line["order_id"], lots[lid]["ProductId"], lid, line["quantity"], lots[lid]["ExpirationDate"]])
    return {m[0] for m in moves}, moves


def _apply(base, delta, name):
    add, drop = set(delta["add"]), set(delta["drop"])
    if add & base or not drop <= base:
        _fail(f"{name} deltas do not fit the chronological plan")
    return (base - drop) | add


def reproduce(dataset_dir, selection):
    if not isinstance(dataset_dir, Path):
        _fail("dataset_dir must be a pathlib.Path")
    # Keep the validated selection fixed while the operator refreshes the view.
    selection = deepcopy(selection)
    as_of, through, warehouse = _selection(selection)
    orders, need, lots, table = _universe(dataset_dir, as_of, through, warehouse)
    ctx = (orders, need, lots, as_of)
    for name in ("reference", "alternative"):
        unknown = set(selection[name]["add"]) | set(selection[name]["drop"])
        if not unknown <= set(orders):
            _fail(f"{name} refers to orders outside the replay universe")
    receipts = {}
    for policy, tie in CASES:
        base, _ = _run(set(orders), "now", policy, tie, ctx)
        chosen = {"reference": _apply(base, selection["reference"], "reference"),
                  "alternative": _apply(base, selection["alternative"], "alternative")}
        plans = {}
        for key, ids, mode in (("baseline", base, "schedule"), ("reference", chosen["reference"], "schedule"),
                               ("before", chosen["alternative"], "now"), ("after", chosen["alternative"], "schedule")):
            got, moves = _run(ids, mode, policy, tie, ctx)
            if got != ids:
                _fail(f"{policy}/{tie}: {key} cannot serve {len(ids - got)} selected orders")
            plans[key] = moves
        source = {"as_of": as_of.isoformat(), "warehouse": warehouse, "policy": policy, "tie": tie, "orders": table, **plans}
        receipts[f"{policy}_{tie}"] = build_receipt(source, policy, tie)
    return receipts
