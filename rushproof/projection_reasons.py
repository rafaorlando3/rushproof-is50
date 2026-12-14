"""Why a basket is still open in the Monday projection: missing supply, stock kept for protected baskets, or the
joint competition of the additional baskets (IS50-DISPUTA-0749, Claude).

The projection has two layers. Protected lines are complete baskets served from stock alone. Additional lines are
the baskets the joint simulation adds on what is left of stock plus the announced lots in ``extra``. For every basket
that neither layer serves, each part is counted three times, all on stock plus ``extra``:

  A  eligible        units usable for the basket before any allocation
  B  after_protection units still free after the protected lines
  C  after_joint     units still free after the protected and the additional lines

A part is listed only when C is below what the basket needs. Its reason is the first layer that leaves it short:
``supply`` when A is short, ``protected`` when A is enough but B is short, ``competition`` when B is enough but C is
short. A basket keeps every listed part, so a mixed basket shows all of its causes. Its stage is the first reason
present in that order, or ``available`` with no parts when C covers every part and the plan still left it out.

This is a simulation explanation. It never says a basket can be recovered, never says how many units to promise and
never optimises again: the given plans are validated as they are, not compared with FEFO or with an optimum.
Eligibility follows the snapshot rule: a lot arrives on or before the ship date and expires after
ship date + min_shelf_life_days (21 for the strict rule, 20 for the inclusive one).
"""

from rushproof.report import plan_summary
from rushproof.triage import classify_open_orders

STAGES = ("supply", "protected", "competition")


def _lines(plan, description):
    if not isinstance(plan, list):
        raise ValueError(f"{description} must be a list of allocation lines")
    return plan


def explain(snapshot, extra, protected, additional):
    """Return {"mode", "release_allowed", "rows"} for every basket the projection leaves open.

    Raises ValueError, without changing any argument, when the snapshot, the extra lots or a plan is not valid:
    unknown or repeated IDs, extra lots that reuse a stock lot ID, protected lines that use anything but stock,
    additional lines for a protected basket, partial baskets, ineligible lots or lots used beyond their quantity.
    """
    if not isinstance(snapshot, dict) or not isinstance(extra, list):
        raise ValueError("expected a snapshot and a list of projected lots")
    protected = _lines(protected, "protected")
    additional = _lines(additional, "additional")
    try:
        # Validate against stock alone first. The two classifications also validate
        # the combined lot IDs and the complete BOM of every allocated order.
        # A protected order is already complete, so adding to it cannot pass.
        plan_summary(snapshot, protected)
        projected = {**snapshot, "lots": [*snapshot["lots"], *extra]}
        after_protection = classify_open_orders(projected, protected)
        after_joint = classify_open_orders(projected, [*protected, *additional])
    except (KeyError, TypeError, OverflowError) as exc:
        raise ValueError("invalid projection input or allocation line") from exc

    middle = {row["order_id"]: {part["sku"]: part for part in row["components"]} for row in after_protection["unfilled"]}

    rows = []
    for row in after_joint["unfilled"]:
        order_id = row["order_id"]
        if order_id not in middle:
            raise ValueError(f"basket {order_id} is open after both layers but served by the protected layer")
        parts = []
        for component in row["components"]:
            required = component["required"]
            eligible = component["original_eligible"]
            after_joint_units = component["remaining_eligible"]
            if after_joint_units >= required:
                continue
            after_protection_units = middle[order_id][component["sku"]]["remaining_eligible"]
            if not eligible >= after_protection_units >= after_joint_units:
                raise ValueError(f"inconsistent counts for {order_id}/{component['sku']}")
            reason = ("supply" if eligible < required
                      else "protected" if after_protection_units < required else "competition")
            parts.append({
                "sku": component["sku"],
                "required": required,
                "eligible": eligible,
                "after_protection": after_protection_units,
                "after_joint": after_joint_units,
                "late": component["arrives_after_ship"],
                "expired": component["validity_excluded"],
                "reason": reason,
            })
        parts.sort(key=lambda part: part["sku"])
        stage = next((name for name in STAGES if any(part["reason"] == name for part in parts)), "available")
        rows.append({"order_id": order_id, "ship_by": row["ship_by"], "stage": stage, "parts": parts})

    rows.sort(key=lambda item: (item["ship_by"], item["order_id"]))
    return {"mode": "simulation", "release_allowed": False, "rows": rows}
