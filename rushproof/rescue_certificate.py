"""Unlock certificate for one unfilled order (Claude, IS50-JUDGE).

Standard library only. It reads the records produced by
``rushproof.triage.classify_open_orders`` and does not import that module, so
it re-checks the record instead of trusting it.

``certify(row, actions=None)`` returns one certificate. ``certify_report(report,
actions_by_order=None)`` certifies every row of a triage report.

What a certificate states, for every component (SKU) of the order:

* ``required``: units the order needs.
* ``eligible_at_origin``: units in lots that arrive by the ship date and expire
  after the cutoff, before any allocation.
* ``eligible_after_allocation``: the same lots, minus what the plan gave to
  other orders.
* ``held_by_other_orders``: the difference between the two.
* ``short_at_origin`` and ``short_after_allocation``: the minimum missing units.
* ``excluded_late_arrival`` and ``excluded_by_expiry``: stock that exists but
  fails one rule.

Evidence types:

* ``origin_shortage``: proven from the original stock alone. No change to the
  plan can fill the order. Only new or different stock can.
* ``allocation_competition``: the original stock was enough, but other orders
  hold it in this plan. Freeing it means taking units from those orders.
* ``eligible_stock_left``: the plan left enough eligible stock. The order is
  blocked by the plan, not by stock.

The order is unblocked only when every short SKU is covered. A proposed
reassignment counts only if it is marked ``verified``. Otherwise the
certificate lists, in plain sentences, what still has to be checked.
"""

from __future__ import annotations

from datetime import date

__all__ = ["CLASSES", "EVIDENCE", "certify", "certify_report"]

CLASSES = ("structural_shortage", "allocation_competition", "unallocated_with_eligible_stock")
EVIDENCE = {
    "structural_shortage": "origin_shortage",
    "allocation_competition": "allocation_competition",
    "unallocated_with_eligible_stock": "eligible_stock_left",
}
_COUNTS = ("original_eligible", "remaining_eligible", "arrives_after_ship", "validity_excluded")


def _day(value, field):
    if not isinstance(value, str):
        raise ValueError(f"{field} must be a YYYY-MM-DD string")
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        raise ValueError(f"{field} must be a YYYY-MM-DD string") from None
    if parsed.isoformat() != value:
        raise ValueError(f"{field} must be a YYYY-MM-DD string")
    return parsed


def _count(value, field, minimum=0):
    if type(value) is not int or value < minimum:
        raise ValueError(f"{field} must be an integer >= {minimum}")
    return value


def _component(raw, cutoff, order_id):
    if not isinstance(raw, dict):
        raise ValueError(f"{order_id}: each component must be an object")
    sku = raw.get("sku")
    if not isinstance(sku, str) or not sku.strip():
        raise ValueError(f"{order_id}: component SKU must be a non-empty string")
    where = f"{order_id}/{sku}"
    required = _count(raw.get("required"), f"{where}.required", 1)
    counts = {key: _count(raw.get(key), f"{where}.{key}") for key in _COUNTS}
    if counts["remaining_eligible"] > counts["original_eligible"]:
        raise ValueError(f"{where}: more eligible stock after allocation than before")
    lot = raw.get("next_eligible_lot")
    if lot is None:
        if counts["remaining_eligible"]:
            raise ValueError(f"{where}: eligible stock remains but no next lot is named")
    else:
        if not isinstance(lot, dict) or not isinstance(lot.get("id"), str) or not lot["id"]:
            raise ValueError(f"{where}: next eligible lot needs an id")
        expires = _day(lot.get("expires_on"), f"{where}.next_eligible_lot.expires_on")
        if expires <= cutoff:
            raise ValueError(f"{where}: next eligible lot expires on or before the cutoff")
        left = _count(lot.get("remaining"), f"{where}.next_eligible_lot.remaining", 1)
        if left > counts["remaining_eligible"]:
            raise ValueError(f"{where}: next lot holds more than the eligible remainder")
    return sku, required, counts, lot


def _validate_actions(actions, components):
    """Return {sku: action}. Contradictory proposals raise ValueError."""
    if actions is None:
        return {}
    if not isinstance(actions, list):
        raise ValueError("actions must be a list")
    by_sku = {}
    for raw in actions:
        if not isinstance(raw, dict) or set(raw) - {"sku", "units", "verified", "source"}:
            raise ValueError("an action has only sku, units, verified and source")
        sku = raw.get("sku")
        if sku not in components:
            raise ValueError(f"action names SKU {sku!r}, which is not in this order")
        if sku in by_sku:
            raise ValueError(f"two actions for SKU {sku}")
        units = _count(raw.get("units"), f"action {sku}.units", 1)
        if not isinstance(raw.get("verified"), bool):
            raise ValueError(f"action {sku}.verified must be true or false")
        component = components[sku]
        if component["short_after_allocation"] == 0:
            raise ValueError(f"action for {sku}, which is not short")
        if units > component["held_by_other_orders"]:
            raise ValueError(f"action for {sku} frees {units} units, but other orders hold only "
                             f"{component['held_by_other_orders']}")
        by_sku[sku] = {"units": units, "verified": raw["verified"], "source": raw.get("source")}
    return by_sku


def certify(row, actions=None):
    """Return the unlock certificate for one triage row; see the module docstring."""
    if not isinstance(row, dict):
        raise ValueError("row must be an object")
    order_id = row.get("order_id")
    if not isinstance(order_id, str) or not order_id:
        raise ValueError("order_id must be a non-empty string")
    ship_by = _day(row.get("ship_by"), f"{order_id}.ship_by")
    cutoff = _day(row.get("expiry_cutoff_exclusive"), f"{order_id}.expiry_cutoff_exclusive")
    if cutoff < ship_by:
        raise ValueError(f"{order_id}: expiry cutoff is before the ship date")
    stated = row.get("classification")
    if stated not in CLASSES:
        raise ValueError(f"{order_id}: unknown classification {stated!r}")
    raw_components = row.get("components")
    if not isinstance(raw_components, list) or not raw_components:
        raise ValueError(f"{order_id}: components must be a non-empty list")

    components = {}
    for raw in raw_components:
        sku, required, counts, lot = _component(raw, cutoff, order_id)
        if sku in components:
            raise ValueError(f"{order_id}: SKU {sku} appears twice")
        origin, after = counts["original_eligible"], counts["remaining_eligible"]
        short_origin = max(0, required - origin)
        short_after = max(0, required - after)
        components[sku] = {
            "sku": sku,
            "required": required,
            "eligible_at_origin": origin,
            "eligible_after_allocation": after,
            "held_by_other_orders": origin - after,
            "short_at_origin": short_origin,
            "short_after_allocation": short_after,
            "excluded_late_arrival": counts["arrives_after_ship"],
            "excluded_by_expiry": counts["validity_excluded"],
            "next_eligible_lot": dict(lot) if lot else None,
            "blocks_at": "origin" if short_origin else ("allocation" if short_after else "none"),
        }

    any_origin = any(c["short_at_origin"] for c in components.values())
    any_after = any(c["short_after_allocation"] for c in components.values())
    computed = ("structural_shortage" if any_origin
                else "allocation_competition" if any_after
                else "unallocated_with_eligible_stock")
    if computed != stated:
        raise ValueError(f"{order_id}: classification {stated} contradicts the counts ({computed})")

    chosen = _validate_actions(actions, components)
    short = [c for c in components.values() if c["blocks_at"] != "none"]
    if computed == "structural_shortage":
        minimum = {c["sku"]: c["short_at_origin"] for c in short if c["short_at_origin"]}
    else:
        minimum = {c["sku"]: c["short_after_allocation"] for c in short}

    conditions, to_verify, steps = [], [], []
    for c in short:
        sku = c["sku"]
        if c["blocks_at"] == "origin":
            need = c["short_at_origin"]
            conditions.append(
                f"{sku}: {need} more units must arrive by {ship_by} and expire after {cutoff}. "
                f"Moving stock between orders cannot help."
            )
            if c["excluded_late_arrival"] >= need:
                to_verify.append(f"{sku}: {c['excluded_late_arrival']} units arrive after {ship_by}. "
                                 f"Check if {need} of them can arrive by {ship_by}.")
            if c["excluded_by_expiry"] >= need:
                to_verify.append(f"{sku}: {c['excluded_by_expiry']} units expire on or before {cutoff}. "
                                 f"Check if the customer accepts shorter shelf life for {need} units.")
            if c["excluded_late_arrival"] < need and c["excluded_by_expiry"] < need:
                to_verify.append(f"{sku}: no stock on file can cover {need} units. A new purchase is needed.")
        else:
            need = c["short_after_allocation"]
            conditions.append(
                f"{sku}: {need} units must be freed from eligible lots that other orders hold "
                f"({c['held_by_other_orders']} units held)."
            )
            action = chosen.get(sku)
            if action and action["verified"] and action["units"] >= need:
                steps.append({"sku": sku, "units": action["units"], "source": action["source"]})
            elif action and action["units"] < need:
                to_verify.append(f"{sku}: the proposal frees {action['units']} units, but {need} are needed.")
            else:
                to_verify.append(f"{sku}: confirm that {need} units can be taken from other orders "
                                 f"without breaking a fixed commitment.")
    if computed == "allocation_competition":
        to_verify.append("List the orders that lose units and confirm the plan stays complete for them.")

    if computed == "structural_shortage":
        status = "not_recoverable_by_reallocation"
    elif computed == "unallocated_with_eligible_stock":
        status = "plan_left_eligible_stock"
        to_verify.append("Eligible stock covers every SKU. Check why the plan did not allocate this order.")
    else:
        status = "unlock_proven" if len(steps) == len(short) else "unlock_not_proven"

    invariants = {
        "remaining_never_exceeds_origin": True,
        "classification_matches_counts": True,
        "cutoff_not_before_ship_date": True,
        "next_lot_expires_after_cutoff": True,
        "shortfall_is_minimum": all(
            c["short_at_origin"] == max(0, c["required"] - c["eligible_at_origin"])
            and c["short_after_allocation"] >= c["short_at_origin"]
            for c in components.values()
        ),
        "held_units_cover_allocation_shortfall": all(
            c["held_by_other_orders"] >= c["short_after_allocation"] - c["short_at_origin"]
            for c in components.values()
        ),
    }
    return {
        "order_id": order_id,
        "classification": computed,
        "evidence_type": EVIDENCE[computed],
        "depends_on_plan": computed != "structural_shortage",
        "ship_by": ship_by.isoformat(),
        "expiry_cutoff_exclusive": cutoff.isoformat(),
        "min_shelf_life_days": (cutoff - ship_by).days,
        "components": [components[sku] for sku in sorted(components)],
        "minimum_shortfall_by_sku": dict(sorted(minimum.items())),
        "unlock_conditions": conditions,
        "verified_steps": steps,
        "still_to_verify": to_verify,
        "status": status,
        "invariants": invariants,
    }


def certify_report(report, actions_by_order=None):
    """Certify every unfilled row; the report's own class counts must agree."""
    if not isinstance(report, dict) or not isinstance(report.get("unfilled"), list):
        raise ValueError("report must contain an 'unfilled' list")
    actions_by_order = actions_by_order or {}
    rows = report["unfilled"]
    seen = set()
    certificates = []
    for row in rows:
        order_id = row.get("order_id") if isinstance(row, dict) else None
        if order_id in seen:
            raise ValueError(f"order {order_id} appears twice in the report")
        seen.add(order_id)
        certificates.append(certify(row, actions_by_order.get(order_id)))
    unknown = set(actions_by_order) - seen
    if unknown:
        raise ValueError(f"actions given for orders not in the report: {sorted(unknown)}")
    counts = {}
    for cert in certificates:
        counts[cert["classification"]] = counts.get(cert["classification"], 0) + 1
    stated = report.get("unfilled_by_class")
    if stated is not None and dict(stated) != counts:
        raise ValueError(f"report class counts {stated} contradict the rows {counts}")
    status = {}
    for cert in certificates:
        status[cert["status"]] = status.get(cert["status"], 0) + 1
    return {"orders": len(certificates), "by_class": dict(sorted(counts.items())),
            "by_status": dict(sorted(status.items())), "certificates": certificates}
