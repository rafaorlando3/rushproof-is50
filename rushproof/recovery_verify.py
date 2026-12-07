"""Independent verification of a recovery candidate plan (Claude, IS50-RECOVERY-A).

``verify(snapshot, reference_plan, candidate_plan, protected_order_ids)``
returns a list of violation strings; an empty list means the candidate passed.

Checks, in order:

1. Premises: the snapshot parses, both plans are lists, protected IDs are a
   list/tuple/set of unique non-empty strings, each names an order of the
   snapshot and each is complete in the reference plan. A missing premise is
   reported and the protection check for that ID is skipped (it cannot be
   proven), but every other check still runs.
2. The reference plan is feasible under ``rushproof.oracle.check_plan``.
3. The candidate plan is feasible under the same oracle (eligibility,
   lot capacity, atomic orders, no partial basket, no duplicate lines).
4. For every protected order, the candidate allocates exactly the same units
   from exactly the same lots as the reference: same lot set, same quantity
   per lot. Moving a protected order to another lot, even an equivalent one,
   is a violation.

The module never alters the snapshot or the plans and does not import the
recovery simulator, so it can audit it.
"""

from __future__ import annotations

from collections import Counter

from rushproof import oracle

__all__ = ["verify"]


def _lots_by_order(plan):
    """{order_id: Counter(lot_id -> units)} for well-formed lines only."""
    out = {}
    for line in plan:
        if not isinstance(line, dict):
            continue
        oid, lid, qty = line.get("order_id"), line.get("lot_id"), line.get("quantity")
        if isinstance(oid, str) and isinstance(lid, str) and type(qty) is int:
            out.setdefault(oid, Counter())[lid] += qty
    return out


def verify(snapshot, reference_plan, candidate_plan, protected_order_ids):
    violations = []

    try:
        known_orders = {o["id"] for o in snapshot["orders"]}
        check = oracle.checker_for_snapshot(snapshot)  # parses and validates the snapshot once
    except (KeyError, TypeError, ValueError) as exc:
        return [f"premise: snapshot is missing or invalid ({exc})"]

    plans_ok = True
    for name, plan in (("reference", reference_plan), ("candidate", candidate_plan)):
        if not isinstance(plan, list):
            violations.append(f"premise: {name} plan is missing or not a list")
            plans_ok = False

    if isinstance(protected_order_ids, (str, bytes)) or not isinstance(
        protected_order_ids, (list, tuple, set, frozenset)
    ):
        violations.append("premise: protected_order_ids must be a list of order IDs")
        protected = []
    else:
        protected = list(protected_order_ids)
        bad = [p for p in protected if not isinstance(p, str) or not p]
        if bad:
            violations.append(f"premise: protected IDs must be non-empty strings, got {bad!r}")
        protected = [p for p in protected if isinstance(p, str) and p]
        dupes = sorted(p for p, n in Counter(protected).items() if n > 1)
        if dupes:
            violations.append(f"premise: protected IDs repeated: {dupes}")
        protected = sorted(set(protected))

    if not plans_ok:
        return violations

    violations += [f"reference: {v}" for v in check(reference_plan)]
    violations += [f"candidate: {v}" for v in check(candidate_plan)]

    reference_lots = _lots_by_order(reference_plan)
    candidate_lots = _lots_by_order(candidate_plan)
    for oid in protected:
        if oid not in known_orders:
            violations.append(f"premise: protected order {oid} is not in the snapshot")
            continue
        if oid not in reference_lots:
            violations.append(f"premise: protected order {oid} is not allocated in the reference plan")
            continue
        before, after = reference_lots[oid], candidate_lots.get(oid, Counter())
        if not after:
            violations.append(f"protected order {oid} was dropped by the candidate")
            continue
        for lid in sorted(set(before) | set(after)):
            if before[lid] != after[lid]:
                violations.append(
                    f"protected order {oid}: lot {lid} has {after[lid]} units, reference has {before[lid]}"
                )
    return violations
