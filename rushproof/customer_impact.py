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

__all__ = ["compare", "assess_target", "ImpactRefused", "CLASSES", "impact", "IMPACT_SCENARIOS"]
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


# ---------------------------------------------------------------------------------------------------------------
# Monday impact (GET /api/monday/impact). Protect the 96 original commitments or favor volume, per policy and
# portfolio. Simulation only: the hypothetical PART001 receipt (117 packs on 2026-12-11, expiry 2027-01-13) is not
# confirmed and nothing is released. The four numbers of each plan are recomputed from the verified installed
# receipts: [complete orders, commitments kept out of 96, customers with a deferred commitment, most commitments
# deferred for one customer].
#
# Customers are linked without carrying any customer ID. CUSTOMER_CLASSES holds one anonymous class per original
# commitment, in the order of the sorted 96 order IDs; equal digits mean the same customer. It was derived once,
# offline, from the pinned salesOrders.csv (SALES_ORDERS_SHA256). MAPPING_SHA256 is the digest of the sorted
# [order ID, CustomerId] pairs, so the correspondence can be audited against that file. No CSV is read here.
# Drift protection: the 96 IDs found in every receipt must hash to PROTECTED_SHA256. The receipt machinery is
# imported only when impact() runs, so importing this module stays pure.
# ---------------------------------------------------------------------------------------------------------------
IMPACT_SCHEMA = "customer-impact-v1"
IMPACT_SCENARIOS = (("inclusive", "FEFO"), ("inclusive", "RushProof"), ("strict", "FEFO"), ("strict", "RushProof"))
PROTECTED_COUNT = 96
SALES_ORDERS_SHA256 = "c69f348703a51cf5eddb7a8397734d513f77bf786a12e9806473c65badaad0f1"
MAPPING_SHA256 = "c1167c05d7cc319420234dde82045fb4eec211114f730b1e0f7e90be99599fbe"
PROTECTED_SHA256 = "1acdde8b54530742189782039431e3a8a0f3f55c24830d0f6acb2fac9acc08da"
CUSTOMER_CLASSES = ("0123403305167058501813726339035822426116740670779006199639103526817388137902989205345985"
                    "69032687")
CUSTOMER_CLASSES_SHA256 = "6c65b4a7bd8ff179b0553fd880609e68338f1601833408fcc48f266c6957f87c"


def _sha256(text):
    from hashlib import sha256
    return sha256(text.encode("utf-8")).hexdigest()


def _protected_digest(ids):
    return _sha256("\n".join(ids) + "\n")


def mapping_digest(pairs):
    """Digest of sorted [order ID, CustomerId] pairs, the form MAPPING_SHA256 was computed from (audit helper)."""
    import json
    return _sha256(json.dumps(sorted([list(p) for p in pairs]), separators=(",", ":")))


def _customer_classes():
    vector = CUSTOMER_CLASSES
    if len(vector) != PROTECTED_COUNT or not vector.isdigit() or _sha256(vector) != CUSTOMER_CLASSES_SHA256:
        raise ImpactRefused("Customer classes are damaged")
    return vector


def _checked_receipt(snapshot, policy, portfolio, read_json):
    from rushproof.inspection_case import checked_receipt
    return checked_receipt(snapshot, policy, portfolio, read_json, installed=True)


def _plan_counts(receipt, policy, portfolio, classes):
    header = {"schema": "inspection-v1", "simulation": True, "release_allowed": False,
              "physical_expiry_confirmed": False, "policy": policy, "portfolio": portfolio,
              "protected_count": PROTECTED_COUNT}
    if type(receipt) is not dict or any(type(receipt.get(k)) is not type(v) or receipt.get(k) != v
                                        for k, v in header.items()):
        raise ImpactRefused(f"Unexpected receipt header for {policy}-{portfolio}")
    out = {}
    for mode in ("protect", "volume"):
        plan = receipt.get(mode)
        if type(plan) is not dict:
            raise ImpactRefused(f"{policy}-{portfolio}: missing {mode}")
        complete, kept, displaced = plan.get("complete"), plan.get("kept"), plan.get("displaced")
        if (type(complete) is not int or complete < 0 or type(kept) is not list or type(displaced) is not list
                or any(type(i) is not str for i in kept + displaced)):
            raise ImpactRefused(f"{policy}-{portfolio} {mode}: malformed plan")
        both = sorted(kept + displaced)
        if len(set(both)) != len(both) or _protected_digest(both) != PROTECTED_SHA256:
            raise ImpactRefused(f"{policy}-{portfolio} {mode}: original commitments differ from the pinned 96")
        position = {order: k for k, order in enumerate(both)}
        per_customer = {}
        for order in displaced:
            label = classes[position[order]]
            per_customer[label] = per_customer.get(label, 0) + 1
        out[mode] = [complete, len(kept), len(per_customer), max(per_customer.values(), default=0)]
    return out


def impact(snapshot, read_json=None):
    """Recompute the customer impact from the four verified installed receipts. ImpactRefused (a ValueError) if
    the snapshot, a receipt or the pinned customer classes differ."""
    if type(snapshot) is not dict:
        raise ImpactRefused("Snapshot must be a JSON object")
    if read_json is None:
        from scripts.verify_inspection import read_json      # same strict decoder as the CLI
    from rushproof.triage import json_sha256
    classes = _customer_classes()
    plans = {}
    for policy, portfolio in IMPACT_SCENARIOS:
        receipt = _checked_receipt(snapshot, policy, portfolio, read_json)
        plans[f"{policy}-{portfolio}"] = _plan_counts(receipt, policy, portfolio, classes)
    return {
        "schema": IMPACT_SCHEMA, "simulation": True, "release_allowed": False, "physical_expiry_confirmed": False,
        "snapshot_sha256": json_sha256({k: v for k, v in snapshot.items() if k != "source"}),
        "protected_count": PROTECTED_COUNT, "plans": plans,
    }
