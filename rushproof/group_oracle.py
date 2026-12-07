"""Independent check of protected joint allocation and group results (Claude, IS50 Monday panel item 7).

Standard library only; it imports neither ``baseline``, ``recovery`` nor the panel engine, so it can disagree
with them. Rules, written from the contract:

* An order is served atomically (every SKU fully, or nothing), orders in ``(ship_by, id)`` order, lots in
  ``(expires_on, id)`` order. A lot qualifies for an order when ``available_on <= ship_by`` and
  ``expires_on > ship_by + min_shelf_life_days``.
* Protected joint allocation: the baskets completed today with warehouse stock keep exactly those units.
  Only what is left, plus the hypothetical incoming lots, is offered to the other baskets in one joint pass.
* Unconstrained reference: one pass over everything (warehouse plus incoming). It may serve more baskets by
  taking units from a protected basket; that is a reference, never a recommendation.

``check_group`` compares a group result claimed by the engine with the joint result: a group must never claim
more baskets than the joint pass completes, and the sum of baskets simulated one by one (each alone against
the same residual stock) is reported to show how much an isolated sum would overstate.
"""

from __future__ import annotations

from datetime import date, timedelta

__all__ = ["allocate_atomic", "protected_joint", "unconstrained", "check_group", "isolated_sum"]


def _d(value):
    return date.fromisoformat(str(value)[:10])


def _lots(lots):
    return sorted(({"id": l["id"], "sku": l["sku"], "q": int(l["quantity"]),
                    "avail": _d(l["available_on"]), "exp": _d(l["expires_on"])} for l in lots),
                  key=lambda l: (l["exp"], l["id"]))


def allocate_atomic(orders, lots, shelf):
    """One FEFO atomic pass. Returns (served ids, remaining quantity by lot id, used [(order, lot, qty)])."""
    remaining = {l["id"]: l["q"] for l in lots}
    by_sku = {}
    for lot in lots:
        by_sku.setdefault(lot["sku"], []).append(lot)
    served, used = set(), []
    for order in sorted(orders, key=lambda o: (o["ship_by"], o["id"])):
        ship = _d(order["ship_by"])
        take = []
        ok = True
        for sku, need in order["demand"].items():
            need = int(need)
            for lot in by_sku.get(sku, ()):
                if not need:
                    break
                if lot["avail"] <= ship and lot["exp"] > ship + timedelta(days=shelf) and remaining[lot["id"]]:
                    q = min(need, remaining[lot["id"]])
                    remaining[lot["id"]] -= q
                    take.append((order["id"], lot["id"], q))
                    need -= q
            if need:
                ok = False
        if ok:
            served.add(order["id"])
            used.extend(take)
        else:
            for _, lot_id, q in take:
                remaining[lot_id] += q
    return served, remaining, used


def protected_joint(snapshot, incoming):
    """Baskets on time when today's complete baskets keep their units. Returns (protected, served, used)."""
    shelf = int(snapshot["min_shelf_life_days"])
    stock = _lots(snapshot["lots"])
    protected, remaining, used_today = allocate_atomic(snapshot["orders"], stock, shelf)
    rest = [o for o in snapshot["orders"] if o["id"] not in protected]
    pool = _lots([*({"id": l["id"], "sku": l["sku"], "quantity": remaining[l["id"]],
                     "available_on": l["avail"].isoformat(), "expires_on": l["exp"].isoformat()}
                    for l in stock if remaining[l["id"]] > 0), *incoming])
    recovered, _, used_rest = allocate_atomic(rest, pool, shelf)
    return protected, protected | recovered, used_today + used_rest


def unconstrained(snapshot, incoming):
    shelf = int(snapshot["min_shelf_life_days"])
    served, _, _ = allocate_atomic(snapshot["orders"], _lots([*snapshot["lots"], *incoming]), shelf)
    return served


def isolated_sum(snapshot, incoming, group_ids):
    """Each group basket alone against the residual stock: what an isolated sum would claim."""
    shelf = int(snapshot["min_shelf_life_days"])
    stock = _lots(snapshot["lots"])
    protected, remaining, _ = allocate_atomic(snapshot["orders"], stock, shelf)
    pool = [*({"id": l["id"], "sku": l["sku"], "quantity": remaining[l["id"]],
               "available_on": l["avail"].isoformat(), "expires_on": l["exp"].isoformat()}
              for l in stock if remaining[l["id"]] > 0), *incoming]
    by_id = {o["id"]: o for o in snapshot["orders"]}
    total = 0
    for oid in group_ids:
        if oid in protected:
            continue
        served, _, _ = allocate_atomic([by_id[oid]], _lots(pool), shelf)
        total += len(served)
    return total


def check_group(snapshot, incoming, group_ids, claimed_served):
    """Problems with a claimed group result; empty means it agrees with the joint protected pass."""
    problems = []
    known = {o["id"] for o in snapshot["orders"]}
    unknown = sorted(set(group_ids) - known)
    if unknown:
        problems.append(f"group has baskets outside the snapshot: {unknown[:3]}")
    protected, served, _ = protected_joint(snapshot, incoming)
    group = set(group_ids) & known
    truth = served & group
    claimed = set(claimed_served)
    if not claimed <= group:
        problems.append("the claimed result includes baskets outside the group")
    if claimed - truth:
        problems.append(f"{len(claimed - truth)} baskets are claimed but the joint pass does not complete them")
    if truth - claimed:
        problems.append(f"{len(truth - claimed)} baskets complete in the joint pass but are not claimed")
    if (protected & group) - claimed:
        problems.append("a protected basket of the group lost its units")
    return problems
