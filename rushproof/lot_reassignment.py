"""Explainable, verifiable lot reassignment receipt (simulation only, not a delivery guarantee). Stdlib only.

Source (one per policy and tie rule, audited upstream): as_of, warehouse, policy, tie,
orders = {order_id: [commit_day, baskets, cents]} and four plans of [order_id, sku, lot_id, quantity, expiry]:
baseline (by date), reference (comparator), before (alternative reserved on as_of) and after (the same orders
picked for their own ship day, max(commit_day, as_of)).

The receipt explains what the alternative keeps and what it costs, and which lots must be swapped because the
lot reserved on as_of would be too short-dated on the ship day: residual_days = expiry day - ship day, valid when
> 21 (strict) or >= 21 (inclusive). Sources are accepted only when their canonical SHA-256 equals the digest
pinned here for the (policy, tie) the caller expects; nothing is read from disk at run time and no result,
identifier or count is fixed in this module. verify_receipt rebuilds the receipt and compares it type by type.
"""
import hashlib
import json
import re
from copy import deepcopy
from datetime import date, datetime

SHELF_DAYS = 21
POLICIES = ("strict", "inclusive")
TIES = ("day_first", "timestamp_first")
PINS = {  # canonical SHA-256 of the audited sources (recibo-0233/qa, built from official CSV 90f15b9)
    ("strict", "day_first"): "66ee0c5e1d3d7a05632788f773b0d3ba797e8858cf27de59576583aaf6309490",
    ("strict", "timestamp_first"): "04b763516f119ad213788ef00ae7d9426d89fe1cff550374c7776768384d589a",
    ("inclusive", "day_first"): "30268b5731d709c1ac98201c6b19b67eebf06be3d27214acfef03ea10ce877c0",
    ("inclusive", "timestamp_first"): "5d489ebfb495e501979d61ef19d597d6786f7b3ec967245e32db0fb3e5ccd83f",
}
SOURCE_KEYS = {"as_of", "warehouse", "policy", "tie", "orders", "baseline", "reference", "before", "after"}
PLANS = ("baseline", "reference", "before", "after")
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")
_STAMP = re.compile(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}")


def canonical_sha256(obj):
    return hashlib.sha256(json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
                          .encode()).hexdigest()


def _fail(message):
    raise ValueError(message)


def _text(value, what):
    if type(value) is not str or not value:
        _fail(f"{what} must be non-empty text, got {value!r}")
    return value


def _int(value, what, positive=False):
    if type(value) is not int or value < (1 if positive else 0):
        _fail(f"{what} must be a {'positive' if positive else 'non-negative'} int, got {value!r}")
    return value


def _day(value, what):
    if type(value) is not str or not _DAY.fullmatch(value):
        _fail(f"{what} must be YYYY-MM-DD, got {value!r}")
    try:
        return date.fromisoformat(value)
    except ValueError:
        _fail(f"{what} is not a civil date: {value!r}")


def _expiry(value, what):
    if type(value) is not str or not _STAMP.fullmatch(value):
        _fail(f"{what} must be YYYY-MM-DD HH:MM:SS, got {value!r}")
    try:
        return datetime.strptime(value, "%Y-%m-%d %H:%M:%S").date()
    except ValueError:
        _fail(f"{what} is not a civil date-time: {value!r}")


def _context(policy, tie):
    if type(policy) is not str or type(tie) is not str or policy not in POLICIES or tie not in TIES:
        _fail(f"Unknown policy/tie: {policy!r}/{tie!r}")
    return PINS[(policy, tie)]


def _checked_source(source, policy, tie):
    pin = _context(policy, tie)
    if type(source) is not dict or set(source) != SOURCE_KEYS:
        _fail(f"Source must have exactly the keys {sorted(SOURCE_KEYS)}")
    try:
        digest = canonical_sha256(source)
    except (TypeError, ValueError) as error:
        _fail(f"Source is not canonical JSON: {error}")
    if digest != pin:
        _fail(f"Source for {policy}/{tie} differs from the audited version ({digest[:12]} != {pin[:12]})")
    if source["policy"] != policy or source["tie"] != tie:
        _fail(f"Source context {source['policy']}/{source['tie']} differs from the expected {policy}/{tie}")
    as_of = _day(source["as_of"], "as_of")
    _text(source["warehouse"], "warehouse")
    if type(source["orders"]) is not dict or not source["orders"]:
        _fail("orders must be a non-empty object")
    orders = {}
    for oid, row in source["orders"].items():
        _text(oid, "order id")
        if type(row) is not list or len(row) != 3:
            _fail(f"order {oid} must be [commit_day, baskets, cents]")
        orders[oid] = (_day(row[0], f"commit day of {oid}"), _int(row[1], f"baskets of {oid}"), _int(row[2], f"cents of {oid}"))
    plans = {}
    for name in PLANS:
        rows = source[name]
        if type(rows) is not list or not rows:
            _fail(f"{name} must be a non-empty list")
        seen, parsed = set(), []
        for i, row in enumerate(rows):
            if type(row) is not list or len(row) != 5:
                _fail(f"{name}[{i}] must be [order_id, sku, lot_id, quantity, expiry]")
            oid, sku, lot = (_text(row[k], f"{name}[{i}][{k}]") for k in range(3))
            if oid not in orders:
                _fail(f"{name}[{i}] refers to an unknown order {oid}")
            qty = _int(row[3], f"{name}[{i}] quantity", positive=True)
            expiry = _expiry(row[4], f"{name}[{i}] expiry")
            if (oid, sku, lot) in seen:
                _fail(f"{name} repeats lot {lot} for {oid}/{sku}: ambiguous")
            seen.add((oid, sku, lot))
            parsed.append((oid, sku, lot, qty, expiry))
        plans[name] = parsed
    return as_of, orders, plans, digest


def _totals(plan):
    out = {}
    for oid, sku, _, qty, _ in plan:
        out[(oid, sku)] = out.get((oid, sku), 0) + qty
    return out


def build_receipt(source, policy, tie):
    # Hash and read one private snapshot even if the caller refreshes its data.
    source = deepcopy(source)
    as_of, orders, plans, digest = _checked_source(source, policy, tie)
    ok = (lambda days: days > SHELF_DAYS) if policy == "strict" else (lambda days: days >= SHELF_DAYS)
    ids = {name: {row[0] for row in rows} for name, rows in plans.items()}
    if ids["after"] != ids["before"]:
        _fail("after must allocate exactly the orders of before")
    if _totals(plans["after"]) != _totals(plans["before"]):
        _fail("after must keep the quantity of every order and SKU of before")
    ship = {oid: max(orders[oid][0], as_of) for oid in ids["before"]}
    residual = lambda oid, expiry: (expiry - ship[oid]).days
    short = {}
    for oid, sku, _, _, expiry in plans["before"]:
        if not ok(residual(oid, expiry)):
            short.setdefault(oid, set()).add(sku)
    for oid, sku, lot, _, expiry in plans["after"]:
        if not ok(residual(oid, expiry)):
            _fail(f"after still ships lot {lot} for {oid}/{sku} with {residual(oid, expiry)} days left")
    baseline = ids["baseline"]

    def summary(name):
        chosen = ids[name]
        return {"count": len(chosen), "retained": len(chosen & baseline),
                "baskets": sum(orders[o][1] for o in chosen), "cents": sum(orders[o][2] for o in chosen),
                "overdue": sum(1 for o in chosen if orders[o][0] < as_of)}

    alternative = summary("before")
    alternative["affected"] = len(short)
    extra = sorted((ids["before"] - ids["reference"]) & baseline)
    changes = []
    for oid in extra:
        for sku in sorted(short.get(oid, ())):
            pick = lambda name: [[lot, qty, expiry.isoformat(), residual(oid, expiry)]
                                 for o, s, lot, qty, expiry in plans[name] if o == oid and s == sku]
            changes.append({"order_id": oid, "sku": sku, "ship_on": ship[oid].isoformat(), "old": pick("before"), "new": pick("after")})
    return {"mode": "simulation", "policy": policy, "tie": tie, "source_sha256": digest, "as_of": as_of.isoformat(),
            "warehouse": source["warehouse"], "baseline_count": len(baseline), "reference": summary("reference"),
            "alternative": alternative, "extra_retained": extra, "not_added": sorted(ids["reference"] - ids["before"]),
            "changes": changes}


def _same(got, want, path):
    if type(got) is not type(want):
        _fail(f"Receipt {path}: type {type(got).__name__} != {type(want).__name__}")
    if type(want) is dict:
        if set(got) != set(want):
            _fail(f"Receipt {path}: keys {sorted(set(got) ^ set(want), key=repr)} differ")
        for key in want:
            _same(got[key], want[key], f"{path}.{key}")
    elif type(want) is list:
        if len(got) != len(want):
            _fail(f"Receipt {path}: {len(got)} items != {len(want)}")
        for i, (a, b) in enumerate(zip(got, want)):
            _same(a, b, f"{path}[{i}]")
    elif got != want:
        _fail(f"Receipt {path}: {got!r} != {want!r}")


def verify_receipt(receipt, source, policy, tie):
    _same(receipt, build_receipt(source, policy, tie), "receipt")
    return True
