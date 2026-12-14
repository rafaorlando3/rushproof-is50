"""Per-basket reasons for the Monday projection, bound to the exact forecast and inbound (IS50-DETALHE-0804, Claude).

``binding(forecast, inbound)`` is a sha256 over the forecast and the inbound lines together. ``build`` only answers for
that exact pair: it rebuilds the guarded joint simulation at the assumed shelf life, checks it against every ID and
count the forecast already published, and only then explains, part by part, why each still pending basket is not
on time (``rushproof.projection_reasons.explain``). Nothing is optimised again, no life scan is run and no argument
is changed. Any mismatch raises ValueError, so a caller can omit the detail instead of showing unproven reasons.

The result is a simulation: announced lots carry an assumed expiry (ETA + 60 days) that receiving has not confirmed.
It never says a basket can be recovered or how many units to buy.
"""

from __future__ import annotations

from hashlib import sha256
import json
import re

from rushproof import monday
from rushproof.baseline import allocate
from rushproof.projection_reasons import explain
from rushproof.reviewer_build import snapshot_identity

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

    return {
        **explained,
        "snapshot_sha256": identity,
        "as_of": snapshot["as_of"],
        "assumed_life_days": life,
        "expiry_unconfirmed": True,
    }
