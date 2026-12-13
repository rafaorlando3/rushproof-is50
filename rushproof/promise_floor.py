"""Per-customer promise floor: a candidate never serves a customer later or less than the baseline did.

check_floor(catalog, baseline_ids, candidate_ids) is pure, standard library.
* catalog: list of {"id", "day" (YYYY-MM-DD), "customer", "units" (physical baskets, positive int)}, unique full ids.
* baseline_ids, candidate_ids: lists of unique full ids from the catalog (the orders each plan serves).
For every customer and every day on which the baseline serves that customer, the candidate must serve, cumulatively up
to that day, at least as many orders AND at least as many physical units as the baseline. Serving earlier is allowed,
later is not. Checking the baseline days is enough: the baseline count is constant between them and the candidate count
never decreases, so any shortfall first shows on a baseline day.
Both counters are checked separately, so a unit surplus never hides an order shortfall and the reverse. The floor is
about counts. Identities are reported apart (lost and gained), and a swap that keeps the floor still changes who is
served. Physical feasibility (stock, lots) and policy (shelf life) are checked elsewhere.

check_product_floor(catalog, baseline_ids, candidate_ids, products_by_id) adds a floor per product. products_by_id maps
every catalog order id, and nothing else, to {product: positive int}, product names non-blank without surrounding
spaces, quantities summing to the order's units. For every customer, every baseline day of that customer and every
product the baseline has served that customer by that day, the candidate must have served at least as many units of
that product by that day. ok is true only when both floors hold. Even then the candidate serves other orders: lost and
gained stay as reported and no identity equivalence is implied.
"""
import re
from datetime import date

__all__ = ["check_floor", "check_product_floor", "FloorRefused"]
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


class FloorRefused(ValueError):
    """Invalid input. The message names the cause."""


def _text(value, what):
    if not isinstance(value, str) or not value.strip() or value != value.strip():
        raise FloorRefused(f"{what} must be non-blank text without surrounding spaces")
    return value


def _catalog(catalog):
    if not isinstance(catalog, list) or not catalog:
        raise FloorRefused("catalog must be a non-empty list")
    out = {}
    for k, row in enumerate(catalog):
        if not isinstance(row, dict) or set(row) != {"id", "day", "customer", "units"}:
            raise FloorRefused(f"catalog row {k} must have exactly id, day, customer and units")
        oid = _text(row["id"], f"catalog row {k} id")
        if oid in out:
            raise FloorRefused(f"duplicate catalog id {oid}")
        d = row["day"]
        if not isinstance(d, str) or not _DAY.fullmatch(d):
            raise FloorRefused(f"day of {oid} must be a YYYY-MM-DD date")
        try:
            date.fromisoformat(d)
        except ValueError:
            raise FloorRefused(f"day of {oid} is not a real calendar date") from None
        u = row["units"]
        if isinstance(u, bool) or not isinstance(u, int) or u < 1:
            raise FloorRefused(f"units of {oid} must be a positive integer")
        out[oid] = (d, _text(row["customer"], f"customer of {oid}"), u)
    return out


def _ids(ids, name, cat):
    if not isinstance(ids, list):
        raise FloorRefused(f"{name} must be a list of order ids")
    seen = set()
    for k, oid in enumerate(ids):
        _text(oid, f"{name} entry {k}")
        if oid not in cat:
            raise FloorRefused(f"{name} names unknown order {oid}")
        if oid in seen:
            raise FloorRefused(f"{name} lists order {oid} twice")
        seen.add(oid)
    return seen


def check_floor(catalog, baseline_ids, candidate_ids):
    cat = _catalog(catalog)
    base = _ids(baseline_ids, "baseline_ids", cat)
    cand = _ids(candidate_ids, "candidate_ids", cat)
    breaches = []
    customers = sorted({cat[i][1] for i in base})
    for cust in customers:
        b = sorted((cat[i][0], cat[i][2]) for i in base if cat[i][1] == cust)
        c = sorted((cat[i][0], cat[i][2]) for i in cand if cat[i][1] == cust)
        for day in sorted({d for d, _ in b}):
            bo, bu = sum(1 for d, _ in b if d <= day), sum(u for d, u in b if d <= day)
            co, cu = sum(1 for d, _ in c if d <= day), sum(u for d, u in c if d <= day)
            if co < bo or cu < bu:
                breaches.append({"customer": cust, "day": day, "orders_short": max(0, bo - co),
                                 "units_short": max(0, bu - cu)})
    order = lambda ids: sorted(ids, key=lambda i: (cat[i][0], cat[i][1], i))
    return {"ok": not breaches, "breaches": breaches,
            "lost": order(base - cand), "gained": order(cand - base),
            "baseline": {"orders": len(base), "units": sum(cat[i][2] for i in base)},
            "candidate": {"orders": len(cand), "units": sum(cat[i][2] for i in cand)}}


def _products(products_by_id, cat):
    if not isinstance(products_by_id, dict):
        raise FloorRefused("products_by_id must map every catalog order id to its products")
    extra = [k for k in products_by_id if not isinstance(k, str) or k not in cat]
    if extra:
        raise FloorRefused(f"products_by_id has {len(extra)} keys outside the catalog, first {extra[0]!r}")
    missing = sorted(i for i in cat if i not in products_by_id)
    if missing:
        raise FloorRefused(f"products_by_id lacks {len(missing)} catalog orders, first {missing[0]}")
    out = {}
    for oid in sorted(cat):
        mix = products_by_id[oid]
        if not isinstance(mix, dict) or not mix:
            raise FloorRefused(f"products of {oid} must be a non-empty mapping")
        for name, qty in mix.items():
            _text(name, f"product name in {oid}")
            if isinstance(qty, bool) or not isinstance(qty, int) or qty < 1:
                raise FloorRefused(f"quantity of {name} in {oid} must be a positive integer")
        if sum(mix.values()) != cat[oid][2]:
            raise FloorRefused(f"products of {oid} sum to {sum(mix.values())}, units are {cat[oid][2]}")
        out[oid] = dict(mix)
    return out


def check_product_floor(catalog, baseline_ids, candidate_ids, products_by_id):
    result = check_floor(catalog, baseline_ids, candidate_ids)
    cat = _catalog(catalog)
    prod = _products(products_by_id, cat)
    base, cand = set(baseline_ids), set(candidate_ids)
    breaches = []
    for cust in sorted({cat[i][1] for i in base}):
        b = [i for i in base if cat[i][1] == cust]
        c = [i for i in cand if cat[i][1] == cust]
        for day in sorted({cat[i][0] for i in b}):
            want, have = {}, {}
            for i in b:
                if cat[i][0] <= day:
                    for name, q in prod[i].items():
                        want[name] = want.get(name, 0) + q
            for i in c:
                if cat[i][0] <= day:
                    for name, q in prod[i].items():
                        have[name] = have.get(name, 0) + q
            for name in sorted(want):
                if have.get(name, 0) < want[name]:
                    breaches.append({"customer": cust, "day": day, "product": name,
                                     "units_short": want[name] - have.get(name, 0)})
    result["product_breaches"] = breaches
    result["ok"] = result["ok"] and not breaches
    return result
