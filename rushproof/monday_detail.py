"""Per-basket reasons for the Monday projection, bound to the exact forecast and inbound (IS50-DETALHE-0804, Claude).

``binding(forecast, inbound)`` is a sha256 over the forecast and the inbound lines together. ``build`` only answers for
that exact pair: it rebuilds the guarded joint simulation at the assumed shelf life, checks it against every ID and
count the forecast already published, and only then explains, part by part, why each still pending basket is not
on time (``rushproof.projection_reasons.explain``). Nothing is optimised again, no life scan is run and no argument
is changed. Any mismatch raises ValueError, so a caller can omit the detail instead of showing unproven reasons.

The result is a simulation: announced lots carry an assumed expiry (ETA + 60 days) that receiving has not confirmed.
It never says a basket can be recovered or how many units to buy.

Optional ``exposure`` (IS50-DEPENDENCIA-0834): only under the strict rule (min_shelf_life_days 21), when the guarded
plan and an unprotected chronological FEFO pass over stock plus announced lots serve exactly the same baskets, no
stock-covered (original) basket is lost and the FEFO pass makes more originals depend on announced lots than the
guarded plan (which by policy uses none). Announced lots are recognised only by the exact set of their IDs. Counts
only, never IDs. If any condition fails the key is omitted and the rest of the detail is unchanged.
"""

from __future__ import annotations

from hashlib import sha256
import json
import re

from rushproof import monday
from rushproof.baseline import allocate
from rushproof.projection_reasons import explain
from rushproof.report import plan_summary
from rushproof.reviewer_build import snapshot_identity

STRICT_SHELF_LIFE_DAYS = 21
_HEX = re.compile(r"^[0-9a-f]{64}$")
_PROJECTION_FLAGS = {
    "basis": "guarded_atomic_fefo",
    "shelf_life_verified": False,
    "expiry_unconfirmed": True,
    "separate_from_stock": True,
    "delay_days": 0,
    "expiry_anchor": "eta_plus_assumed_life",
}


def binding(forecast, inbound):
    """sha256 of the canonical JSON of {"forecast": forecast, "inbound": inbound} (sorted keys, compact, ASCII)."""
    try:
        text = json.dumps({"forecast": forecast, "inbound": inbound}, sort_keys=True, separators=(",", ":"),
                          allow_nan=False)
    except (TypeError, ValueError) as error:
        raise ValueError(f"forecast and inbound must be plain JSON: {error}") from error
    return sha256(text.encode("utf-8")).hexdigest()


def _same(label, published, rebuilt):
    if published != rebuilt:
        raise ValueError(f"{label} does not match the rebuilt simulation")


def build(snapshot, forecast, inbound, expected_binding):
    """Return the explained pending baskets for this exact forecast and inbound, or raise ValueError."""
    try:
        return _build(snapshot, forecast, inbound, expected_binding)
    except (KeyError, TypeError, AttributeError, RuntimeError) as error:
        raise ValueError(f"monday detail unavailable: {error!r}") from error


def _build(snapshot, forecast, inbound, expected_binding):
    if not isinstance(snapshot, dict) or not isinstance(forecast, dict):
        raise ValueError("snapshot and forecast must be objects")
    if isinstance(inbound, (str, bytes)) or not isinstance(inbound, list):
        raise ValueError("inbound must be a list of shipment lines")
    if not isinstance(expected_binding, str) or not _HEX.match(expected_binding):
        raise ValueError("expected binding must be a lowercase sha256")
    if binding(forecast, inbound) != expected_binding:
        raise ValueError("forecast and inbound are not the bound pair")

    # The forecast must be the simulation of this snapshot, with the assumed, unconfirmed life.
    life = monday.ASSUMED_LIFE_DAYS
    identity = snapshot_identity(snapshot)
    _same("snapshot_sha256", forecast["snapshot_sha256"], identity)
    _same("as_of", forecast["as_of"], snapshot["as_of"])
    if forecast["mode"] != "simulation" or forecast["release_allowed"] is not False:
        raise ValueError("the forecast is not a read-only simulation")
    _same("assumed_life_days", forecast["assumed_life_days"], life)
    projection = forecast["projection"]
    for key, value in _PROJECTION_FLAGS.items():
        if projection.get(key) != value or type(projection.get(key)) is not type(value):
            raise ValueError(f"projection.{key} is not the expected scenario flag")
    _same("projection.assumed_life_days", projection["assumed_life_days"], life)

    # Rebuild exactly what the forecast used: stock FEFO, accepted lines, one guarded joint pass at the life.
    as_of = monday._day(snapshot["as_of"], "as_of")
    orders = monday._orders(snapshot)
    order_ids = [order["id"] for order in orders]
    ship_by = {order["id"]: order["ship_by"].isoformat() for order in orders}
    protected_lines = allocate(snapshot)
    protected_ids = monday._ids(protected_lines)
    accepted, inbound_identity = monday._accept_lines(inbound, as_of)
    guarded, reference, additional = monday._complete(snapshot, protected_lines, protected_ids, accepted, life, 0)
    recovered = guarded - protected_ids
    pending = [order_id for order_id in order_ids if order_id not in guarded]

    reality = forecast["reality"]
    _same("reality.protected_order_ids", reality["protected_order_ids"], sorted(protected_ids))
    _same("reality.served_baskets", reality["served_baskets"], len(protected_ids))
    _same("projection.recovered_order_ids", projection["recovered_order_ids"], sorted(recovered))
    _same("projection.recovered_baskets", projection["recovered_baskets"], len(recovered))
    _same("projection.guarded_baskets_on_time", projection["guarded_baskets_on_time"], len(guarded))
    _same("projection.reference_order_ids", projection["reference_order_ids"], sorted(reference))
    _same("inbound_identity", forecast["inbound_identity"], inbound_identity)
    waterfall = forecast["waterfall"]
    _same("waterfall.total", waterfall["total"], len(order_ids))
    _same("waterfall.served_today", waterfall["served_today"], len(protected_ids))
    _same("waterfall.recoverable_inbound", waterfall["recoverable_inbound"], len(recovered))
    _same("waterfall.net_on_time", waterfall["net_on_time"], len(guarded))

    # Customers at risk are every basket not protected on stock, each with its own ship date. Extra keys such as
    # case_available may be present. The pending baskets are those customers minus the recovered ones.
    customers = forecast["customers_at_risk"]
    seen = {}
    for row in customers:
        order_id = row["order_id"]
        if order_id in seen or order_id not in ship_by:
            raise ValueError(f"customers_at_risk lists an unknown or repeated basket: {order_id}")
        _same(f"ship_by of {order_id}", row["ship_by"], ship_by[order_id])
        seen[order_id] = row
    _same("customers_at_risk", set(seen), set(order_ids) - protected_ids)

    extra = monday._hypothetical(accepted, life, 0)
    explained = explain(snapshot, extra, protected_lines, additional)
    rows = explained["rows"]
    _same("pending baskets", [row["order_id"] for row in rows],
          sorted(pending, key=lambda order_id: (ship_by[order_id], order_id)))
    for row in rows:
        _same(f"ship_by of pending {row['order_id']}", row["ship_by"], ship_by[row["order_id"]])
    if explained["mode"] != "simulation" or explained["release_allowed"] is not False:
        raise ValueError("the explanation is not a read-only simulation")

    out = {
        **explained,
        "snapshot_sha256": identity,
        "as_of": snapshot["as_of"],
        "assumed_life_days": life,
        "expiry_unconfirmed": True,
    }
    exposure = _exposure(snapshot, extra, protected_lines, additional, protected_ids, guarded, reference)
    if (exposure is not None and reality.get("basis") == "atomic_fefo_on_hand"
            and type(reality.get("protected_baskets")) is int and reality["protected_baskets"] == len(protected_ids)
            and type(projection.get("protected_baskets")) is int and projection["protected_baskets"] == len(protected_ids)
            and type(projection.get("reference_baskets_on_time")) is int
            and projection["reference_baskets_on_time"] == len(reference)
            and projection.get("reference_gained_order_ids") == sorted(recovered)
            and projection.get("reference_lost_order_ids") == []):
        out["exposure"] = exposure
    check = supplier_check(snapshot, forecast, inbound)
    if check is not None:
        out["supplier_check"] = check
    return out


def _exposure(snapshot, extra, protected_lines, additional, protected_ids, guarded, reference):
    """Counts of originals that each plan makes depend on announced lots, or None when not provable."""
    try:
        shelf = snapshot["min_shelf_life_days"]
        if type(shelf) is not int or shelf != STRICT_SHELF_LIFE_DAYS:
            return None
        announced = {lot["id"] for lot in extra}
        stock_ids = {lot["id"] for lot in snapshot["lots"]}
        if len(announced) != len(extra) or announced & stock_ids:
            return None
        projected = {**snapshot, "lots": [*snapshot["lots"], *extra]}
        reference_lines = allocate(projected)  # chronological FEFO without protection, one pass
        guarded_lines = [*protected_lines, *additional]
        reference_ids = {line["order_id"] for line in reference_lines}
        guarded_ids = {line["order_id"] for line in guarded_lines}
        if set(plan_summary(projected, reference_lines)["accepted_order_ids"]) != reference_ids:
            return None
        if set(plan_summary(projected, guarded_lines)["accepted_order_ids"]) != guarded_ids:
            return None
        if not (reference_ids == reference == guarded_ids == guarded and protected_ids <= guarded_ids):
            return None

        def dependent(lines):
            return {line["order_id"] for line in lines
                    if line["order_id"] in protected_ids and line["lot_id"] in announced}

        reference_dependent = len(dependent(reference_lines))
        guarded_dependent = len(dependent(guarded_lines))
        if guarded_dependent != 0 or reference_dependent <= guarded_dependent:
            return None
        return {
            "min_shelf_life_days": STRICT_SHELF_LIFE_DAYS,
            "original": len(protected_ids),
            "served": len(guarded_ids),
            "reference_dependent": reference_dependent,
            "guarded_dependent": 0,
        }
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError, RuntimeError):
        return None


# Offline removal study for one exact plan. The digest binds the eight operational
# fields of every announced line. The optional SCO display name is not a key.
_SUPPLIER_FIELDS = ('eta', 'purchase_order_id', 'purchase_order_line_id', 'quantity', 'shipment_id',
 'shipment_line_id', 'sku', 'supplier_id')
_SUPPLIER_INPUT_SHA256 = "13f30a718a69ae1af5b4bbb00ae8eb5fda68dd29822307a3545c92145d7e7dc0"
_SUPPLIER_RECORD = {'mode': 'simulation',
 'release_allowed': False,
 'expiry_verified': False,
 'proof_sha256': 'a99a687c6ff75a364bc8973ee38133453df666d57bf8dfac3b257959a94d3820',
 'snapshot_sha256': 'c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734',
 'supplier': 'SUP-0003',
 'expiry_min': '2027-02-12',
 'lines': [{'sku': 'PART001',
            'line_id': 'b4983ee8-64a8-4888-93c9-6b1ad13c527f-10',
            'line_quantity': 151,
            'eta': '2026-12-13'},
           {'sku': 'PART012',
            'line_id': 'be9cb7cb-6875-4cc7-b13c-61eb7257cbc2-30',
            'line_quantity': 150,
            'eta': '2026-12-12'}],
 'total': 62,
 'strict': {'before': 60, 'after': 62, 'orders': 366},
 'inclusive': {'before': 58, 'after': 60, 'orders': 371}}


def supplier_check(snapshot, forecast, inbound):
    """Optional sensitivity result, called only after validating the bound simulation."""
    from copy import deepcopy

    try:
        if (snapshot["min_shelf_life_days"] != 21 or forecast["assumed_life_days"] != 60
                or forecast["mode"] != "simulation" or forecast["release_allowed"] is not False
                or forecast["snapshot_sha256"] != _SUPPLIER_RECORD["snapshot_sha256"]
                or snapshot_identity(snapshot) != forecast["snapshot_sha256"]
                or not isinstance(inbound, list) or len(inbound) != 93):
            return None
        projection = forecast["projection"]
        for key, flag in {**_PROJECTION_FLAGS, "assumed_life_days": 60}.items():
            if type(projection[key]) is not type(flag) or projection[key] != flag:
                return None
        water = forecast["waterfall"]
        expected = {"total": 389, "served_today": 95, "net_on_time": 366, "recoverable_inbound": 271}
        for key, number in expected.items():
            if type(water[key]) is not int or water[key] != number:
                return None
        rows = []
        for row in inbound:
            if (row.get("status", "Shipped") != "Shipped"
                    or row.get("warehouse_id", "LOC-WARE-001") != "LOC-WARE-001"
                    or row.keys() - {*_SUPPLIER_FIELDS, "status", "warehouse_id", "supplier_name"}):
                return None
            rows.append({field: row[field] for field in _SUPPLIER_FIELDS})
        encoded = json.dumps(
            sorted(rows, key=lambda row: row["shipment_line_id"]),
            sort_keys=True, separators=(",", ":"), allow_nan=False,
        ).encode("ascii")
        if sha256(encoded).hexdigest() == _SUPPLIER_INPUT_SHA256:
            return deepcopy(_SUPPLIER_RECORD)
    except (KeyError, ValueError, TypeError, AttributeError):
        return None
    return None
