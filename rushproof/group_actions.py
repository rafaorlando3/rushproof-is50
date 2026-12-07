"""Action groups for "Resolver em grupo" (Claude, IS50 Monday panel item 7). Simulation only.

Held baskets are grouped by the part that unblocks the most: each basket joins the group of its short SKU
that is short in the most held baskets (tie: the larger SKU id). Baskets with no short SKU form the
stock-competition group. Grouping says what the baskets wait for; it does not promise a recovery.

Inside a group, the "same solution" lane holds baskets missing only the main SKU; "similar" lanes hold
baskets that also miss other SKUs, one lane per exact set of extra SKUs.

Every count comes from ONE protected joint allocation with the production allocator: the baskets complete
on stock keep their lots, and every other basket shares the residual stock plus the announced lines
(available at the ETA, expiring ``life_days`` later, as on the panel). ``preview`` recomputes that
allocation for a selection with some baskets excluded: excluded baskets leave the simulation and their
units become available to the others. The computation always starts from the original snapshot, so a
unit is never debited twice, and the snapshot is never changed. Nothing here releases a basket.
"""

from __future__ import annotations

import re
from collections import Counter
from datetime import timedelta

from rushproof.baseline import allocate
from rushproof.monday import _accept_lines, _day, _hypothetical
from rushproof.recovery import residual_snapshot

__all__ = ["COMPETITION", "short_skus", "build", "preview", "explain", "summary_facts"]

COMPETITION = "competition"
LIVES = (45, 60, 66)


def _eligible(snapshot, sku, ship, shelf):
    limit = ship + timedelta(days=shelf)
    return sum(int(lot["quantity"]) for lot in snapshot["lots"] if lot["sku"] == sku
               and _day(lot["available_on"], "lot.available_on") <= ship
               and _day(lot["expires_on"], "lot.expires_on") > limit)


def short_skus(snapshot, protected_ids):
    shelf = int(snapshot["min_shelf_life_days"])
    out = {}
    for order in snapshot["orders"]:
        if order["id"] in protected_ids:
            continue
        ship = _day(order["ship_by"], "order.ship_by")
        out[order["id"]] = sorted(sku for sku, need in order["demand"].items()
                                  if _eligible(snapshot, sku, ship, shelf) < int(need))
    return out


def _protected(snapshot):
    lines = allocate(snapshot)
    return lines, {line["order_id"] for line in lines}


def _joint(snapshot, protected_lines, protected_ids, extra, excluded=frozenset()):
    """Protected baskets plus the baskets served by one pass over the residual pool and the announced lines."""
    unlocked = {o["id"] for o in snapshot["orders"]} - protected_ids - set(excluded)
    residual = residual_snapshot(snapshot, protected_lines, unlocked)
    stock_ids = {lot["id"] for lot in snapshot["lots"]}
    if any(lot["id"] in stock_ids for lot in extra):
        raise ValueError("an announced line reuses a stock lot id")
    served = {line["order_id"] for line in allocate({**residual, "lots": [*residual["lots"], *extra]})}
    return protected_ids | served


def _scenario(inbound, as_of, life):
    accepted, _identity = _accept_lines(inbound, _day(as_of, "as_of"))
    return _hypothetical(accepted, life, 0)


def build(snapshot, inbound, lives=LIVES):
    protected_lines, protected_ids = _protected(snapshot)
    short = short_skus(snapshot, protected_ids)
    frequency = Counter(sku for skus in short.values() for sku in skus)
    by_id = {o["id"]: o for o in snapshot["orders"]}
    served = {life: _joint(snapshot, protected_lines, protected_ids, _scenario(inbound, snapshot["as_of"], life))
              for life in lives}

    members = {}
    for oid, skus in short.items():
        key = max(skus, key=lambda sku: (frequency[sku], sku)) if skus else COMPETITION
        members.setdefault(key, []).append(oid)

    def lane(ids, extra):
        ids = sorted(ids, key=lambda oid: (by_id[oid]["ship_by"], oid))
        return {"extra_skus": list(extra), "order_ids": ids, "ship_by": [by_id[oid]["ship_by"] for oid in ids],
                "baskets": len(ids),
                "earliest_ship_by": by_id[ids[0]]["ship_by"],
                "joint_on_time": {str(life): len(set(ids) & s) for life, s in served.items()}}

    groups = []
    for key, ids in members.items():
        variants = {}
        for oid in ids:
            variants.setdefault(tuple(sku for sku in short[oid] if sku != key), []).append(oid)
        same = variants.pop((), [])
        similar = sorted(variants.items(), key=lambda kv: (-len(kv[1]), len(kv[0]), kv[0]))
        groups.append({
            "key": key, "main_sku": None if key == COMPETITION else key, "baskets": len(ids),
            "earliest_ship_by": min(by_id[oid]["ship_by"] for oid in ids),
            "joint_on_time": {str(life): len(set(ids) & s) for life, s in served.items()},
            "units_needed": None if key == COMPETITION else sum(int(by_id[o]["demand"].get(key, 0)) for o in ids),
            "same_solution": lane(same, ()) if same else None,
            "similar": [lane(v, k) for k, v in similar],
            "reason": explain(key, len(ids), len(same), similar, frequency),
        })
    groups.sort(key=lambda g: (-g["baskets"], g["key"]))
    return {
        "mode": "simulation", "release_allowed": False,
        "rule": "main_sku = short SKU missing in the most held baskets; tie -> larger SKU id",
        "lives": [str(life) for life in lives], "protected": len(protected_ids), "held": len(short),
        "groups": groups, "joint_served": {str(life): sorted(s) for life, s in served.items()},
    }


def explain(key, baskets, same, similar, frequency):
    """Deterministic one-line reason, as structured facts for the interface and for an optional AI summary."""
    if key == COMPETITION:
        return {"kind": "competition", "baskets": baskets}
    return {"kind": "main_part", "sku": key, "baskets": baskets, "held_missing_sku": frequency[key],
            "only_this_sku": same, "with_other_skus": baskets - same,
            "top_extra": [{"skus": list(k), "baskets": len(v)} for k, v in similar[:3]]}


def preview(snapshot, inbound, life, selected_ids, excluded_ids=()):
    """Recompute one protected joint allocation without the excluded baskets.

    ``selected_ids`` are the baskets of the marked groups or lanes; ``excluded_ids`` are the ones unchecked
    as exceptions. Returns the count of selected, not excluded baskets on time in that new allocation.
    """
    protected_lines, protected_ids = _protected(snapshot)
    known = {o["id"] for o in snapshot["orders"]}
    selected, excluded = set(selected_ids), set(excluded_ids)
    unknown = sorted((selected | excluded) - known)
    if unknown:
        raise ValueError("unknown basket ids: " + ", ".join(unknown[:3]))
    if (selected | excluded) & protected_ids:
        raise ValueError("a basket complete on stock cannot be selected or excluded")
    if not excluded <= selected:
        raise ValueError("an excluded basket must belong to the selection")
    on_time = _joint(snapshot, protected_lines, protected_ids, _scenario(inbound, snapshot["as_of"], life), excluded)
    if not protected_ids <= on_time:
        raise RuntimeError("the simulation dropped a basket complete on stock")
    kept = selected - excluded
    return {"mode": "simulation", "release_allowed": False, "life_days": int(life), "protected": len(protected_ids),
            "checked": len(kept), "joint_on_time": len(kept & on_time),
            "on_time_order_ids": sorted(kept & on_time), "excluded_order_ids": sorted(excluded)}


# ---- Facts for the optional AI summary --------------------------------------------------------------------

_SKU = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$")


def _count(value, field):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{field} must be a non-negative integer")
    return value


def _sku(value, field):
    if not isinstance(value, str) or not _SKU.match(value):
        raise ValueError(f"{field} must be a part code")
    return value


def _clean_reason(reason, group_key, baskets):
    """Copy only the known reason fields, checked; anything else in the record is dropped."""
    if not isinstance(reason, dict):
        raise ValueError(f"group {group_key}: reason must be an object")
    kind = reason.get("kind")
    if kind == "competition":
        if group_key != COMPETITION:
            raise ValueError(f"group {group_key}: a competition reason belongs to the competition group")
        clean = {"kind": "competition", "baskets": _count(reason.get("baskets"), f"group {group_key}: reason.baskets")}
    elif kind == "main_part":
        sku = _sku(reason.get("sku"), f"group {group_key}: reason.sku")
        if sku != group_key:
            raise ValueError(f"group {group_key}: reason.sku differs from the group key")
        clean = {"kind": "main_part", "sku": sku}
        for field in ("baskets", "held_missing_sku", "only_this_sku", "with_other_skus"):
            clean[field] = _count(reason.get(field), f"group {group_key}: reason.{field}")
        if clean["only_this_sku"] + clean["with_other_skus"] != clean["baskets"]:
            raise ValueError(f"group {group_key}: only_this_sku plus with_other_skus differs from baskets")
        if clean["held_missing_sku"] < clean["baskets"]:
            raise ValueError(f"group {group_key}: held_missing_sku is below the group size")
        extra = reason.get("top_extra", [])
        if not isinstance(extra, list) or len(extra) > 3:
            raise ValueError(f"group {group_key}: top_extra must be a list of at most 3 combinations")
        clean["top_extra"] = []
        for i, item in enumerate(extra):
            if not isinstance(item, dict) or not isinstance(item.get("skus"), list) or not item["skus"]:
                raise ValueError(f"group {group_key}: top_extra[{i}] must list part codes")
            clean["top_extra"].append({
                "skus": [_sku(code, f"group {group_key}: top_extra[{i}].skus") for code in item["skus"]],
                "baskets": _count(item.get("baskets"), f"group {group_key}: top_extra[{i}].baskets"),
            })
        if sum(item["baskets"] for item in clean["top_extra"]) > clean["with_other_skus"]:
            raise ValueError(f"group {group_key}: top_extra counts exceed the baskets with other parts")
    else:
        raise ValueError(f"group {group_key}: unknown reason kind {kind!r}")
    if clean["baskets"] != baskets:
        raise ValueError(f"group {group_key}: reason.baskets differs from the group size")
    return clean


def summary_facts(groups, result):
    """Verify marked-group reasons and recomputed preview facts for the summary and local audit.

    ``groups`` are the server-side records of the marked groups (as built by ``build``); ``result`` is the
    dict returned by ``preview`` for that selection, recomputed on the server. Returns
    ``{reasons, checked, joint_on_time, on_time_order_ids}``. Stock, shipments, buyers, free text and
    basket ids outside the on-time list never pass. The on-time IDs stay on the server for audit.
    Inconsistent input raises ``ValueError``.
    """
    if not isinstance(groups, list) or not groups:
        raise ValueError("groups must be a non-empty list of marked groups")
    if not isinstance(result, dict):
        raise ValueError("result must be the preview object")
    if result.get("mode") != "simulation" or result.get("release_allowed") is not False:
        raise ValueError("result must be a read-only simulation")

    reasons, members, keys = [], set(), set()
    for index, group in enumerate(groups):
        if not isinstance(group, dict):
            raise ValueError(f"groups[{index}] must be an object")
        key = group.get("key")
        if key != COMPETITION:
            _sku(key, f"groups[{index}].key")
        if key in keys:
            raise ValueError(f"group {key} is listed twice")
        keys.add(key)
        baskets = _count(group.get("baskets"), f"group {key}: baskets")
        ids = []
        for lane in [group.get("same_solution"), *(group.get("similar") or [])]:
            if lane is None:
                continue
            if not isinstance(lane, dict) or not isinstance(lane.get("order_ids"), list):
                raise ValueError(f"group {key}: every lane needs order_ids")
            ids.extend(lane["order_ids"])
        if len(ids) != baskets or len(set(ids)) != len(ids) or not all(isinstance(i, str) and i for i in ids):
            raise ValueError(f"group {key}: lanes do not list its baskets exactly once")
        if members & set(ids):
            raise ValueError(f"group {key}: a basket also belongs to another marked group")
        members.update(ids)
        reasons.append(_clean_reason(group.get("reason"), key, baskets))

    checked = _count(result.get("checked"), "result.checked")
    joint = _count(result.get("joint_on_time"), "result.joint_on_time")
    on_time = result.get("on_time_order_ids")
    if not isinstance(on_time, list) or not all(isinstance(i, str) and i for i in on_time):
        raise ValueError("result.on_time_order_ids must be a list of basket ids")
    if len(set(on_time)) != len(on_time):
        raise ValueError("result.on_time_order_ids repeats a basket")
    if len(on_time) != joint:
        raise ValueError("result.joint_on_time differs from the on-time list")
    if joint > checked:
        raise ValueError("result.joint_on_time exceeds result.checked")
    outside = set(on_time) - members
    if outside:
        raise ValueError("result lists on-time baskets outside the marked groups")
    excluded = result.get("excluded_order_ids", [])
    if not isinstance(excluded, list) or not set(excluded) <= members or set(excluded) & set(on_time):
        raise ValueError("result.excluded_order_ids must be marked baskets that are not on time")
    if checked + len(set(excluded)) > len(members):
        raise ValueError("result.checked plus the excluded baskets exceeds the marked groups")
    return {"reasons": reasons, "checked": checked, "joint_on_time": joint, "on_time_order_ids": sorted(on_time)}
