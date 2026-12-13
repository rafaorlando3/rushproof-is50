"""Per-customer impact of a candidate plan against a reference plan of the SAME rule. Pure, standard library.

Contract:
* catalog: list of {"id", "day" (YYYY-MM-DD), "customer", "units" (physical baskets, positive int)}, unique ids.
* reference, candidate: lists of plan lines {"order_id", "lot_id", "quantity" (positive int)}. Every order_id is in
  the catalog and an (order_id, lot_id) pair appears once per plan. An order is served by a plan when it has lines.
* protected: ids that must be served by both plans with the identical set of (lot_id, quantity) lines.
Each catalog order falls in exactly one class per customer:
* lost: only in the reference. A simulated loss against that plan, not a real cancellation.
* gained: only in the candidate.
* lot_only: in both, same order kept, different lot lines (internal swap, the order is not lost).
* unchanged: in both with identical lines (protected orders included).
* waiting: in neither plan.
Orders, physical baskets (units) and customers stay separate metrics. No net balance is computed: a customer with a
loss and a gain is listed in customers_with_both for review, never offset.
Not checked here, by design: feasibility of each plan (stock, validity, kit composition) and the identity of the
inputs (snapshot, receipt, rule, hashes). Both are verified before compare is called. compare refuses malformed or
inconsistent input with ImpactRefused and returns nothing partial.
Review helpers, never approvals:
* review_queue: only customers with a loss, by earliest lost day, then customer id.
* hidden_by_order_balance / hidden_by_unit_balance: customers with a loss that a non-negative balance of orders, or of
  units, would hide. Listed so the balance is never used to approve.
* assess_target(report, order_id): from a compare report, the target's customer, whether the candidate covers it, and
  that customer's reference losses strictly before the target day (same-day and later losses listed apart). It flags
  internal review only. Contacting a customer is a separate decision taken with confirmed stock and dates.
"""
import re
from datetime import date

__all__ = ["compare", "assess_target", "ImpactRefused", "CLASSES"]
CLASSES = ("lost", "gained", "lot_only", "unchanged", "waiting")
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


class ImpactRefused(ValueError):
    """Invalid or inconsistent input. The message names the cause."""


def _text(value, what):
    if not isinstance(value, str) or not value.strip() or value != value.strip():
        raise ImpactRefused(f"{what} must be non-blank text without surrounding spaces")
    return value


def _positive(value, what):
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ImpactRefused(f"{what} must be a positive integer")
    return value


def _day(value, what):
    if not isinstance(value, str) or not _DAY.fullmatch(value):
        raise ImpactRefused(f"{what} must be a YYYY-MM-DD date")
    try:
        date.fromisoformat(value)
    except ValueError:
        raise ImpactRefused(f"{what} is not a real calendar date") from None
    return value


def _catalog(catalog):
    if not isinstance(catalog, list) or not catalog:
        raise ImpactRefused("catalog must be a non-empty list")
    out = {}
    for k, row in enumerate(catalog):
        if not isinstance(row, dict) or set(row) != {"id", "day", "customer", "units"}:
            raise ImpactRefused(f"catalog row {k} must have exactly id, day, customer and units")
        oid = _text(row["id"], f"catalog row {k} id")
        if oid in out:
            raise ImpactRefused(f"duplicate catalog id {oid}")
        out[oid] = {"id": oid, "day": _day(row["day"], f"day of {oid}"),
                    "customer": _text(row["customer"], f"customer of {oid}"),
                    "units": _positive(row["units"], f"units of {oid}")}
    return out


def _plan(lines, name, known):
    if not isinstance(lines, list):
        raise ImpactRefused(f"{name} must be a list of lines")
    orders, seen, qty = {}, set(), 0
    for k, line in enumerate(lines):
        if not isinstance(line, dict) or set(line) != {"order_id", "lot_id", "quantity"}:
            raise ImpactRefused(f"{name} line {k} must have exactly order_id, lot_id and quantity")
        oid = _text(line["order_id"], f"{name} line {k} order_id")
        lot = _text(line["lot_id"], f"{name} line {k} lot_id")
        q = _positive(line["quantity"], f"{name} line {k} quantity")
        if oid not in known:
            raise ImpactRefused(f"{name} line {k} names order {oid}, absent from the catalog")
        if (oid, lot) in seen:
            raise ImpactRefused(f"{name} repeats the line for order {oid} and lot {lot}")
        seen.add((oid, lot))
        orders.setdefault(oid, set()).add((lot, q))
        qty += q
    return {o: frozenset(v) for o, v in orders.items()}, len(lines), qty


def _totals(orders, cat, lines, qty):
    return {"orders": len(orders), "units": sum(cat[o]["units"] for o in orders),
            "customers": len({cat[o]["customer"] for o in orders}), "lines": lines, "quantity": qty}


def compare(catalog, reference, candidate, protected):
    cat = _catalog(catalog)
    ref, ref_lines, ref_qty = _plan(reference, "reference", cat)
    cand, cand_lines, cand_qty = _plan(candidate, "candidate", cat)
    if not isinstance(protected, list):
        raise ImpactRefused("protected must be a list of order ids")
    prot = set()
    for k, oid in enumerate(protected):
        _text(oid, f"protected entry {k}")
        if oid not in cat:
            raise ImpactRefused(f"protected order {oid} is absent from the catalog")
        if oid in prot:
            raise ImpactRefused(f"protected order {oid} is listed twice")
        if oid not in ref or oid not in cand:
            raise ImpactRefused(f"protected order {oid} is not served by both plans")
        if ref[oid] != cand[oid]:
            raise ImpactRefused(f"protected order {oid} changes lots between the plans")
        prot.add(oid)

    customers = {}
    for oid in sorted(cat, key=lambda o: (cat[o]["day"], o)):
        row = cat[oid]
        in_r, in_c = oid in ref, oid in cand
        cls = ("waiting" if not (in_r or in_c) else "lost" if not in_c else "gained" if not in_r
               else "unchanged" if ref[oid] == cand[oid] else "lot_only")
        bucket = customers.setdefault(row["customer"], {c: [] for c in CLASSES})
        bucket[cls].append({"id": oid, "day": row["day"], "units": row["units"]})
    summary = {c: {"orders": 0, "units": 0, "customers": 0} for c in CLASSES}
    for cid in sorted(customers):
        b = customers[cid]
        b["counts"] = {c: {"orders": len(b[c]), "units": sum(x["units"] for x in b[c])} for c in CLASSES}
        for c in CLASSES:
            summary[c]["orders"] += b["counts"][c]["orders"]
            summary[c]["units"] += b["counts"][c]["units"]
            summary[c]["customers"] += bool(b[c])
    loss = sorted(c for c, b in customers.items() if b["lost"])
    queue = sorted(({"customer": c, "first_lost_day": customers[c]["lost"][0]["day"],
                     "lost": customers[c]["counts"]["lost"], "gained": customers[c]["counts"]["gained"],
                     "lot_only": customers[c]["counts"]["lot_only"]["orders"]} for c in loss),
                   key=lambda q: (q["first_lost_day"], q["customer"]))
    counts = {c: customers[c]["counts"] for c in loss}
    gain = sorted(c for c, b in customers.items() if b["gained"])
    return {"customers": {c: customers[c] for c in sorted(customers)},
            "customers_with_loss": loss, "customers_with_gain": gain,
            "customers_with_both": sorted(set(loss) & set(gain)),
            "customers_with_lot_only": sorted(c for c, b in customers.items() if b["lot_only"]),
            "review_queue": queue,
            "hidden_by_order_balance": [c for c in loss if counts[c]["gained"]["orders"] >= counts[c]["lost"]["orders"]],
            "hidden_by_unit_balance": [c for c in loss if counts[c]["gained"]["units"] >= counts[c]["lost"]["units"]],
            "summary": summary, "protected_unchanged": len(prot),
            "totals": {"catalog": {"orders": len(cat), "units": sum(r["units"] for r in cat.values()),
                                   "customers": len(customers)},
                       "reference": _totals(ref, cat, ref_lines, ref_qty),
                       "candidate": _totals(cand, cat, cand_lines, cand_qty)}}


_COVERED = ("gained", "lot_only", "unchanged")


def assess_target(report, order_id):
    """Target order against a compare report: coverage and the same customer's earlier reference losses."""
    oid = _text(order_id, "order_id")
    if not isinstance(report, dict) or not isinstance(report.get("customers"), dict):
        raise ImpactRefused("report must be a compare result with customers")
    exact, prefix = [], []
    seen = set()
    for cid, bucket in report["customers"].items():
        _text(cid, "customer")
        if not isinstance(bucket, dict) or any(not isinstance(bucket.get(c), list) for c in CLASSES):
            raise ImpactRefused(f"customer {cid} in the report lacks the five classes")
        for cls in CLASSES:
            for row in bucket[cls]:
                if not isinstance(row, dict) or not isinstance(row.get("id"), str):
                    raise ImpactRefused(f"customer {cid} has a malformed {cls} entry")
                rid = _text(row["id"], "report order id")
                if rid in seen:
                    raise ImpactRefused(f"ambiguous report: repeated order {rid}")
                seen.add(rid)
                _positive(row.get("units"), f"units of {rid}")
                _day(row.get("day"), f"day of {rid}")
                if row["id"] == oid:
                    exact.append((cid, cls, row))
                elif len(oid) >= 8 and row["id"].startswith(oid):
                    prefix.append((cid, cls, row))
    found = exact or prefix
    if not found:
        raise ImpactRefused(f"target {oid} is not in the report")
    if len(found) > 1:
        raise ImpactRefused(f"target {oid} is ambiguous: {len(found)} orders match")
    cid, cls, row = found[0]
    day = row["day"]
    lost = report["customers"][cid]["lost"]
    pick = lambda keep: [{"id": x["id"], "day": x["day"], "units": x["units"]} for x in lost if keep(x["day"])]
    prior = pick(lambda d: d < day)
    return {"order_id": row["id"], "customer": cid, "day": day, "units": row["units"], "class": cls,
            "covered_by_candidate": cls in _COVERED, "covered_by_reference": cls in ("lost", "lot_only", "unchanged"),
            "prior_losses": prior, "same_day_losses": pick(lambda d: d == day),
            "later_losses": pick(lambda d: d > day),
            "prior_lost_units": sum(x["units"] for x in prior),
            "internal_review": bool(prior), "contact_decided": False}
