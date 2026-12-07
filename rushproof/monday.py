"""Monday reading: atomic FEFO on stock is reality; inbound shelf life is a hypothesis.

``build_monday(snapshot, inbound, history)`` does not import ``scripts.monday_reference``
and does not change the snapshot. Incoming lines have no expiry in SCO. A stated life at
the announced ETA is only a simulation, kept apart from stock.

The conditional gain locks every basket already complete on stock onto the lots that
FEFO assigned, then allocates the remaining baskets once, jointly, against what is left
plus the hypothetical receipts. An unconstrained recount is reported beside that result
with the baskets it gains and the baskets it loses. Those differences are not added to
the guarded gain, and a shipment is not scored on its own and then summed.

A repeated shipment line (same ``shipment_line_id``, or the same ``purchase_order_line_id``
when the row has no shipment line) counts once. Two shipment lines of one purchase order
are two receipts, even when they share a purchase-order line; the reading lists those
lines and does not also add a purchase-order header quantity. Delay moves availability
only. Expiry stays at ETA plus the assumed life, the same scenario as the reference
curve, and stays unconfirmed.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from urllib.parse import quote

from rushproof.arrival_risk import ArrivalModel
from rushproof.baseline import allocate
from rushproof.recovery import residual_snapshot
from rushproof.reviewer_build import snapshot_identity

__all__ = ["build_monday"]

SHELF_LIFE_DAYS = (22, 30, 45, 60, 75)
ASSUMED_LIFE_DAYS = 60
DELAY_DAYS = tuple(range(8))
LIFE_FROM = 22
LIFE_THROUGH = 120
EXPIRY_NOTE = (
    "Remessas contadas com 60 dias de validade na chegada, hipótese a confirmar com o fornecedor."
)


def _day(value, field):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str) and len(value) >= 10:
        try:
            return date.fromisoformat(value[:10])
        except ValueError:
            pass
    raise ValueError(f"{field}: expected an ISO date, got {value!r}")


def _horizon(snapshot, as_of, orders):
    raw = snapshot.get("risk_through")
    if raw is not None:
        through = _day(raw, "risk_through")
        if through < as_of:
            raise ValueError("risk_through precedes as_of")
        return through
    through = as_of
    for order in orders:
        if order["ship_by"] > through:
            through = order["ship_by"]
    return through


def _lot_eligible(lot, day, shelf):
    return lot["available_on"] <= day and lot["expires_on"] > day + timedelta(days=shelf)


def _units(value, field):
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{field}: expected a positive integer, got {value!r}")
    return value


def _token(value, field, *, required):
    if value is None and not required:
        return None
    if not isinstance(value, str):
        raise ValueError(f"{field}: expected a string, got {value!r}")
    text = value.strip()
    if not text:
        if required:
            raise ValueError(f"{field} is empty")
        return None
    return text


def _parse_line(row, index):
    if not isinstance(row, dict):
        raise ValueError(f"inbound line {index} must be an object")
    shipment_line = _token(row.get("shipment_line_id"), f"inbound[{index}].shipment_line_id", required=False)
    po_line = _token(row.get("purchase_order_line_id"), f"inbound[{index}].purchase_order_line_id", required=False)
    if shipment_line:
        key = ("shipment", shipment_line)
        lot_id = f"hypothesis:shipment:{shipment_line}"
    elif po_line:
        key = ("po-line", po_line)
        lot_id = f"hypothesis:po-line:{po_line}"
    else:
        raise ValueError(f"inbound line {index} has no shipment_line_id or purchase_order_line_id")
    parsed = {
        "key": key,
        "lot_id": lot_id,
        "shipment_line_id": shipment_line,
        "purchase_order_line_id": po_line,
        "shipment_id": _token(row.get("shipment_id"), f"inbound[{index}].shipment_id", required=True),
        "purchase_order_id": _token(row.get("purchase_order_id"), f"inbound[{index}].purchase_order_id", required=False),
        "supplier_id": _token(row.get("supplier_id"), f"inbound[{index}].supplier_id", required=True),
        "sku": _token(row.get("sku"), f"inbound[{index}].sku", required=True),
        "eta": _day(row.get("eta"), f"inbound[{index}].eta"),
        "quantity": _units(row.get("quantity"), f"inbound[{index}].quantity"),
    }
    name = row.get("supplier_name")
    parsed["supplier_name"] = name.strip() if isinstance(name, str) and name.strip() else None
    parsed["canonical"] = (
        parsed["shipment_line_id"], parsed["purchase_order_line_id"], parsed["shipment_id"],
        parsed["purchase_order_id"], parsed["supplier_id"], parsed["sku"],
        parsed["eta"].isoformat(), parsed["quantity"],
    )
    return parsed


def _accept_lines(rows, as_of):
    """Count each shipment line once. Do not add a repeated row's quantity again."""
    seen = {}
    ordered = []
    duplicates = 0
    for index, row in enumerate(rows):
        parsed = _parse_line(row, index)
        prior = seen.get(parsed["key"])
        if prior is not None:
            if prior["canonical"] != parsed["canonical"]:
                kind, identity = parsed["key"]
                raise ValueError(f"repeated {kind} line {identity} has conflicting values and was not doubled")
            duplicates += 1
            continue
        seen[parsed["key"]] = parsed
        ordered.append(parsed)
    accepted = []
    early = 0
    for parsed in ordered:
        if parsed["eta"] < as_of:
            early += 1
            continue
        accepted.append(parsed)
    by_po_line = defaultdict(list)
    for parsed in accepted:
        if parsed["purchase_order_line_id"]:
            by_po_line[parsed["purchase_order_line_id"]].append(parsed["shipment_line_id"] or parsed["lot_id"])
    shared = sorted(po_line for po_line, refs in by_po_line.items() if len(set(refs)) > 1)
    return accepted, {
        "accepted_lines": len(accepted),
        "duplicate_lines_ignored": duplicates,
        "before_as_of_ignored": early,
        "purchase_order_lines_on_several_shipments": shared,
    }


def _stock(snapshot):
    parsed = []
    for lot in snapshot["lots"]:
        parsed.append({
            "id": lot["id"],
            "sku": lot["sku"],
            "quantity": lot["quantity"],
            "available_on": _day(lot["available_on"], f"lot {lot.get('id')}.available_on"),
            "expires_on": _day(lot["expires_on"], f"lot {lot.get('id')}.expires_on"),
        })
    return parsed


def _orders(snapshot):
    parsed = []
    for order in snapshot["orders"]:
        ship = _day(order["ship_by"], f"order {order.get('id')}.ship_by")
        parsed.append({"id": order["id"], "ship_by": ship, "demand": dict(order["demand"])})
    parsed.sort(key=lambda order: (order["ship_by"], order["id"]))
    return parsed


def _ids(plan):
    return {line["order_id"] for line in plan}


def _eligible_quantity(stock, sku, ship, shelf):
    limit = ship + timedelta(days=shelf)
    return sum(
        lot["quantity"] for lot in stock
        if lot["sku"] == sku and lot["available_on"] <= ship and lot["expires_on"] > limit
    )


def _limits(stock, order, shelf):
    """Separate a short quantity, a late arrival and a shelf-life miss. Oracle buckets stay coarser."""
    ship = order["ship_by"]
    no_stock = False
    expiry = False
    limits = set()
    for sku, need in order["demand"].items():
        need = int(need)
        lots = [lot for lot in stock if lot["sku"] == sku]
        total = sum(lot["quantity"] for lot in lots)
        on_time = sum(lot["quantity"] for lot in lots if lot["available_on"] <= ship)
        eligible = _eligible_quantity(stock, sku, ship, shelf)
        if total < need:
            no_stock = True
            limits.add("quantity")
        elif eligible < need:
            expiry = True
            if on_time < need:
                limits.add("arrival")
            if on_time > eligible:
                limits.add("shelf_life")
    if no_stock:
        return "no_stock", sorted(limits)
    if expiry:
        return "expiry", sorted(limits)
    return "competition", ["competition"]


def _cause(bucket, limits):
    if bucket == "no_stock":
        return "no_stock"
    if bucket == "competition":
        return "competition"
    if limits == ["arrival"]:
        return "late_inbound"
    return "expiry"


def _cliff(stock, as_of, shelf):
    counts = Counter()
    for lot in stock:
        last_ship = lot["expires_on"] - timedelta(days=shelf + 1)
        if last_ship >= as_of:
            counts[last_ship.isoformat()] += lot["quantity"]
    return [{"last_ship_date": day, "units": counts[day]} for day in sorted(counts)]


def _curve(snapshot_orders, stock, sku, shelf):
    lots = sorted((lot for lot in stock if lot["sku"] == sku), key=lambda lot: (lot["expires_on"], lot["id"]))
    remaining = {lot["id"]: lot["quantity"] for lot in lots}
    demand = covered = 0
    points = {}
    shortage_from = None
    for order in snapshot_orders:
        need = int(order["demand"].get(sku, 0))
        if not need:
            continue
        ship = order["ship_by"]
        got = 0
        limit = ship + timedelta(days=shelf)
        for lot in lots:
            if got == need:
                break
            if lot["available_on"] <= ship and lot["expires_on"] > limit and remaining[lot["id"]]:
                take = min(need - got, remaining[lot["id"]])
                remaining[lot["id"]] -= take
                got += take
        demand += need
        covered += got
        if got < need and shortage_from is None:
            shortage_from = ship.isoformat()
        points[ship.isoformat()] = (demand, covered)
    return {
        "sku": sku,
        "shortage_from": shortage_from,
        "demand_cum": [{"date": day, "units": values[0]} for day, values in points.items()],
        "supply_cum": [{"date": day, "units": values[1]} for day, values in points.items()],
    }


def _hypothetical(lines, life, delay):
    # Expiry is anchored on the announced ETA, not on the delayed arrival. Life is still unconfirmed.
    lots = []
    for line in lines:
        eta = line["eta"]
        lots.append({
            "id": line["lot_id"],
            "sku": line["sku"],
            "quantity": line["quantity"],
            "available_on": (eta + timedelta(days=delay)).isoformat(),
            "expires_on": (eta + timedelta(days=life)).isoformat(),
        })
    return lots


def _projected_curve(orders, stock, lines, sku, shelf, as_of, risk_through, life, delay):
    """SKU FEFO on the inclusive daily grid. Distinct from joint basket allocation.

    ``projected_supply_cum`` is prior service plus every eligible remainder, taken before
    that day's demand. The covered series are units actually consumed by end of day.
    """
    stock_lots = [{**lot, "origin": "stock"} for lot in stock if lot["sku"] == sku]
    inbound_lots = []
    for lot in _hypothetical([line for line in lines if line["sku"] == sku], life, delay):
        inbound_lots.append({
            "id": lot["id"],
            "sku": lot["sku"],
            "quantity": lot["quantity"],
            "available_on": _day(lot["available_on"], "projected available_on"),
            "expires_on": _day(lot["expires_on"], "projected expires_on"),
            "origin": "inbound",
        })
    stock_ids = {lot["id"] for lot in stock_lots}
    collision = sorted(lot["id"] for lot in inbound_lots if lot["id"] in stock_ids)
    if collision:
        raise ValueError("hypothetical receipt reuses a stock lot id: " + ", ".join(collision))
    lots = sorted(stock_lots + inbound_lots, key=lambda lot: (lot["expires_on"], lot["id"]))
    remaining = {lot["id"]: lot["quantity"] for lot in lots}
    demand_on = Counter()
    for order in orders:
        need = int(order["demand"].get(sku, 0))
        if need and as_of <= order["ship_by"] <= risk_through:
            demand_on[order["ship_by"]] += need
    served = served_stock = served_inbound = demand = 0
    shortage_from = None
    demand_cum = []
    supply_cum = []
    stock_cum = []
    inbound_cum = []
    day = as_of
    while day <= risk_through:
        eligible_left = sum(
            remaining[lot["id"]] for lot in lots
            if remaining[lot["id"]] and _lot_eligible(lot, day, shelf)
        )
        available = served + eligible_left
        demand += demand_on[day]
        if available < demand and shortage_from is None:
            shortage_from = day.isoformat()
        stamp = day.isoformat()
        demand_cum.append({"date": stamp, "units": demand})
        supply_cum.append({"date": stamp, "units": available})
        need = demand_on[day]
        got = 0
        for lot in lots:
            if got == need:
                break
            qty = remaining[lot["id"]]
            if not qty or not _lot_eligible(lot, day, shelf):
                continue
            take = min(need - got, qty)
            remaining[lot["id"]] -= take
            got += take
            if lot["origin"] == "inbound":
                served_inbound += take
            else:
                served_stock += take
        served += got
        stock_cum.append({"date": stamp, "units": served_stock})
        inbound_cum.append({"date": stamp, "units": served_inbound})
        day += timedelta(days=1)
    return {
        "projected_demand_cum": demand_cum,
        "projected_supply_cum": supply_cum,
        "projected_shortage_from": shortage_from,
        "projected_stock_covered_cum": stock_cum,
        "projected_inbound_covered_cum": inbound_cum,
        "projection_basis": "sku_fefo_available_supply",
        "inbound_origin": "accepted_announced_lines",
        "inbound_expiry_hypothesis": {
            "assumed_life_days": life,
            "expiry_anchor": "eta_plus_assumed_life",
            "delay_days": delay,
            "shelf_life_verified": False,
            "separate_from_stock": True,
        },
    }


def _sku_shortages(orders, stock, protected_ids, shelf):
    by_sku = defaultdict(list)
    for lot in stock:
        by_sku[lot["sku"]].append(lot)
    for group in by_sku.values():
        group.sort(key=lambda lot: (lot["expires_on"], lot["id"]))
    remaining = {lot["id"]: lot["quantity"] for lot in stock}
    rows = []
    for order in orders:
        ship = order["ship_by"]
        for sku, need in order["demand"].items():
            need = int(need)
            got = 0
            for lot in by_sku.get(sku, ()):
                if got == need:
                    break
                if _lot_eligible(lot, ship, shelf) and remaining[lot["id"]]:
                    take = min(need - got, remaining[lot["id"]])
                    remaining[lot["id"]] -= take
                    got += take
            if got < need and order["id"] not in protected_ids:
                rows.append({
                    "order_id": order["id"],
                    "sku": sku,
                    "quantity": need - got,
                    "needed_by": ship,
                })
    return rows


def _sources_by_sku(lines):
    best = {}
    for line in lines:
        key = (line["sku"], line["supplier_id"])
        current = best.get(key)
        if current is None or line["eta"] < current["eta"]:
            best[key] = {
                "supplier_id": line["supplier_id"],
                "supplier_name": line["supplier_name"] or line["supplier_id"],
                "eta": line["eta"],
            }
    by_sku = defaultdict(list)
    for (sku, _sid), row in best.items():
        by_sku[sku].append(row)
    for sku in by_sku:
        by_sku[sku].sort(key=lambda row: (row["eta"], row["supplier_id"]))
    return by_sku


def _supplier_drafts(orders, stock, lines, protected_ids, shelf):
    """Unique held-basket shortages, addressed only to suppliers already on accepted lines."""
    shortages = _sku_shortages(orders, stock, protected_ids, shelf)
    sources = _sources_by_sku(lines)
    if not shortages or not sources:
        return []
    grouped = {}
    for row in shortages:
        if row["sku"] not in sources:
            continue
        key = (row["sku"], row["needed_by"])
        current = grouped.get(key)
        if current is None:
            grouped[key] = {"quantity": 0, "order_ids": []}
            current = grouped[key]
        current["quantity"] += row["quantity"]
        current["order_ids"].append(row["order_id"])
    drafts = {}
    for (sku, needed_by), group in sorted(grouped.items(), key=lambda item: (item[0][1], item[0][0])):
        ranked = sorted(
            sources[sku],
            key=lambda row: (row["eta"] > needed_by, row["eta"], row["supplier_id"]),
        )
        primary = ranked[0]
        sid = primary["supplier_id"]
        if sid not in drafts:
            drafts[sid] = {
                "supplier_id": sid,
                "supplier_name": primary["supplier_name"],
                "scenario": "projection",
                "origin": "accepted_announced_lines",
                "items": [],
            }
        item = {
            "sku": sku,
            "quantity": group["quantity"],
            "needed_by": needed_by.isoformat(),
            "affected_order_ids": group["order_ids"],
        }
        if len(ranked) > 1:
            item["alternative_supplier_ids"] = [row["supplier_id"] for row in ranked[1:]]
        drafts[sid]["items"].append(item)
    return [drafts[sid] for sid in sorted(drafts)]


def _complete(snapshot, protected_lines, protected_ids, lines, life, delay):
    """Guarded joint result, then the unconstrained reference recount. Neither mutates stock."""
    extra = _hypothetical(lines, life, delay)
    if extra:
        stock_ids = {lot["id"] for lot in snapshot["lots"]}
        collision = sorted(lot["id"] for lot in extra if lot["id"] in stock_ids)
        if collision:
            raise ValueError("hypothetical receipt reuses a stock lot id: " + ", ".join(collision))
        reference = _ids(allocate({**snapshot, "lots": [*snapshot["lots"], *extra]}))
        unlocked = {order["id"] for order in snapshot["orders"]} - protected_ids
        residual = residual_snapshot(snapshot, protected_lines, unlocked)
        residual = {**residual, "lots": [*residual["lots"], *extra]}
        guarded_allocations = allocate(residual)
        guarded = protected_ids | _ids(guarded_allocations)
    else:
        reference = set(protected_ids)
        guarded = set(protected_ids)
        guarded_allocations = []
    if not protected_ids <= guarded:
        raise RuntimeError("guarded simulation dropped a basket already complete on stock")
    return guarded, reference, guarded_allocations


def _scan(snapshot, protected_lines, protected_ids, lines):
    lives = range(LIFE_FROM, LIFE_THROUGH + 1)
    if not lines:
        base = set(protected_ids)
        count = len(base)
        return {
            "guarded_counts": [count] * len(lives),
            "reference_counts": [count] * len(lives),
            "stored": {life: (set(base), set(base)) for life in SHELF_LIFE_DAYS},
            "headline_allocations": [],
            "proof": "no inbound lines, so assumed life cannot change the allocation",
        }
    guarded_counts = []
    reference_counts = []
    stored = {}
    headline_allocations = []
    for life in lives:
        guarded, reference, allocations = _complete(snapshot, protected_lines, protected_ids, lines, life, 0)
        guarded_counts.append(len(guarded))
        reference_counts.append(len(reference))
        if life in SHELF_LIFE_DAYS:
            stored[life] = (guarded, reference)
        if life == ASSUMED_LIFE_DAYS:
            headline_allocations = allocations
    return {
        "guarded_counts": guarded_counts,
        "reference_counts": reference_counts,
        "stored": stored,
        "headline_allocations": headline_allocations,
        "proof": f"each integer life from {LIFE_FROM} through {LIFE_THROUGH}",
    }


def _minimum(counts, total, proof, basis):
    days = list(range(LIFE_FROM, LIFE_THROUGH + 1))
    found = next((day for day, count in zip(days, counts) if count == total), None)
    best_count = max(counts) if counts else 0
    best_day = next(day for day, count in zip(days, counts) if count == best_count)
    previous_day = None if found in (None, LIFE_FROM) else found - 1
    previous_count = None if previous_day is None else counts[previous_day - LIFE_FROM]
    stable = found is not None and all(count == total for count in counts[found - LIFE_FROM:])
    return {
        "basis": basis,
        "delay_days": 0,
        "life_days": found,
        "baskets_on_time": total if found is not None else None,
        "total_baskets": total,
        "protected_baskets": None,
        "previous_life_days": previous_day,
        "previous_baskets_on_time": previous_count,
        "best_life_days": best_day,
        "best_baskets_on_time": best_count,
        "search_from_days": LIFE_FROM,
        "search_through_days": LIFE_THROUGH,
        "stable_for_every_longer_life": stable,
        "shorter_life_ruled_out": previous_count is not None and previous_count < total,
        "proved": True,
        "proof": proof,
    }


def _curve_rows(counts):
    return [
        {"days": day, "baskets_on_time": count}
        for day, count in zip(range(LIFE_FROM, LIFE_THROUGH + 1), counts)
    ]


def _diff(reference_ids, protected_ids):
    return sorted(reference_ids - protected_ids), sorted(protected_ids - reference_ids)


def _arrival(history):
    if not history:
        return None, "no_history"
    try:
        return ArrivalModel(history), "empirical"
    except ValueError:
        return None, "unavailable"


def _panel_inbound(lines, short_by_sku, model):
    if model is None:
        return []
    rows = {}
    for line in lines:
        ships = short_by_sku.get(line["sku"])
        if not ships:
            continue
        earliest = line["eta"] - timedelta(days=30)
        candidates = [ship for ship in ships if ship >= earliest]
        if not candidates:
            continue
        tight = min(candidates)
        assessed = model.assess({
            "shipment_id": line["shipment_id"],
            "supplier_id": line["supplier_id"],
            "eta": line["eta"].isoformat(),
        }, tight.isoformat())
        assessed.update({
            "supplier_name": line["supplier_name"] or line["supplier_id"],
            "sku": line["sku"],
            "quantity": line["quantity"],
            "baskets_waiting": len(ships),
            "shelf_life_verified": False,
        })
        current = rows.get(line["shipment_id"])
        if current is None or assessed["p_on_time"] < current["p_on_time"]:
            rows[line["shipment_id"]] = assessed
    return sorted(rows.values(), key=lambda row: (row["p_on_time"], row["eta"], row["shipment_id"]))[:6]


def _actions(allocations, orders_by_id, lines, shelf):
    receipts_by_lot = {}
    skus_by_shipment = defaultdict(set)
    for line in lines:
        receipts_by_lot[line["lot_id"]] = line
        skus_by_shipment[line["shipment_id"]].add(line["sku"])
    used_receipts = defaultdict(dict)
    for allocation in allocations:
        line = receipts_by_lot.get(allocation["lot_id"])
        if line is not None:
            used_receipts[allocation["order_id"]][line["lot_id"]] = line
    baskets_by_shipment = Counter(
        shipment_id
        for receipts in used_receipts.values()
        for shipment_id in {receipt["shipment_id"] for receipt in receipts.values()}
    )
    actions = []
    ranked = sorted(used_receipts, key=lambda oid: (orders_by_id[oid]["ship_by"], oid))
    for order_id in ranked[:3]:
        used = used_receipts[order_id].values()
        line = min(used, key=lambda item: (item["eta"], item["lot_id"]))
        target = line["shipment_id"]
        actions.append({
            "kind": "confirm_lot",
            "target": target,
            "shipment_ids": sorted({receipt["shipment_id"] for receipt in used}),
            "supplier_id": line["supplier_id"],
            "supplier_name": line["supplier_name"] or line["supplier_id"],
            "eta": line["eta"].isoformat(),
            "skus": sorted(skus_by_shipment[target]),
            "simulated_baskets_using_shipment": baskets_by_shipment[target],
            "required_expiry_after": (orders_by_id[order_id]["ship_by"] + timedelta(days=shelf)).isoformat(),
            "case": "/?case=" + quote(order_id, safe=""),
        })
    return actions


def build_monday(snapshot, inbound, history):
    """Read one snapshot. Stock completions are reality; receipts are an unconfirmed hypothesis.

    ``inbound`` uses the native line fields (``shipment_line_id``, ``purchase_order_line_id``,
    ``shipment_id``, ``purchase_order_id``, ``supplier_id``, ``sku``, ``eta``, ``quantity``).
    ``history`` is delivered shipments (``shipment_id``, ``supplier_id``, ``eta``,
    ``delivered_on``, ``committed_on``) and never becomes stock. A supplier with no delivered
    rows borrows the warehouse history; with no usable history the arrival chance is omitted
    rather than invented.
    """
    if isinstance(inbound, (str, bytes)) or not isinstance(inbound, list):
        raise ValueError("inbound must be a list of shipment lines")
    if isinstance(history, (str, bytes)) or not isinstance(history, list):
        raise ValueError("history must be a list of delivered shipments")
    if not isinstance(snapshot, dict):
        raise ValueError("snapshot must be an object")

    protected_lines = allocate(snapshot)
    as_of = _day(snapshot["as_of"], "as_of")
    shelf = snapshot["min_shelf_life_days"]
    stock = _stock(snapshot)
    orders = _orders(snapshot)
    risk_through = _horizon(snapshot, as_of, orders)
    orders_by_id = {order["id"]: order for order in orders}
    protected_ids = _ids(protected_lines)
    accepted, identity = _accept_lines(inbound, as_of)

    buckets = Counter()
    customers = []
    missing = {}
    short_by_sku = defaultdict(list)
    for order in orders:
        if order["id"] in protected_ids:
            continue
        bucket, limits = _limits(stock, order, shelf)
        buckets[bucket] += 1
        short = []
        for sku, need in order["demand"].items():
            if _eligible_quantity(stock, sku, order["ship_by"], shelf) < int(need):
                short.append(sku)
                short_by_sku[sku].append(order["ship_by"])
        missing[order["id"]] = short
        customers.append({
            "order_id": order["id"],
            "ship_by": order["ship_by"].isoformat(),
            "cause": _cause(bucket, limits),
            "binding_limits": limits,
        })

    served = len(protected_ids)
    total = len(orders)
    lost_no_stock = buckets["no_stock"]
    lost_expiry = buckets["expiry"]
    lost_competition = buckets["competition"]
    if served + lost_no_stock + lost_expiry + lost_competition != total:
        raise RuntimeError("reality waterfall does not account for every basket")

    groups = Counter()
    for order in orders:
        if order["id"] in protected_ids:
            continue
        short = missing[order["id"]]
        if not short:
            groups["competition"] += 1
        elif len(short) == 1:
            groups["one_part"] += 1
        elif len(short) == 2:
            groups["two_parts"] += 1
        else:
            groups["many_parts"] += 1

    part_counts = Counter(sku for short in missing.values() for sku in short)
    critical_parts = []
    for sku, _count in part_counts.most_common(3):
        part = _curve(orders, stock, sku, shelf)
        part.update(_projected_curve(
            orders, stock, accepted, sku, shelf, as_of, risk_through, ASSUMED_LIFE_DAYS, 0,
        ))
        critical_parts.append(part)
    scan = _scan(snapshot, protected_lines, protected_ids, accepted)
    headline_guarded, headline_reference = scan["stored"][ASSUMED_LIFE_DAYS]
    recovered_ids = headline_guarded - protected_ids
    gained, lost = _diff(headline_reference, protected_ids)
    recoverable = len(recovered_ids)
    if recoverable > lost_no_stock + lost_expiry + lost_competition:
        raise RuntimeError("conditional gain exceeds the baskets reality left open")

    shelf_rows = []
    for life in SHELF_LIFE_DAYS:
        guarded_ids, reference_ids = scan["stored"][life]
        life_gained, life_lost = _diff(reference_ids, protected_ids)
        shelf_rows.append({
            "days": life,
            "baskets_on_time": len(guarded_ids),
            "protected_baskets": served,
            "recovered_baskets": len(guarded_ids - protected_ids),
            "reference_baskets_on_time": len(reference_ids),
            "reference_gained_baskets": len(life_gained),
            "reference_lost_baskets": len(life_lost),
        })

    sensitivity = []
    for delay in DELAY_DAYS:
        if delay == 0:
            guarded_ids, reference_ids = headline_guarded, headline_reference
        else:
            guarded_ids, reference_ids, _allocations = _complete(
                snapshot, protected_lines, protected_ids, accepted, ASSUMED_LIFE_DAYS, delay,
            )
        delay_gained, delay_lost = _diff(reference_ids, protected_ids)
        sensitivity.append({
            "delay_days": delay,
            "baskets_on_time": len(guarded_ids),
            "protected_baskets": served,
            "recovered_baskets": len(guarded_ids - protected_ids),
            "reference_baskets_on_time": len(reference_ids),
            "reference_gained_baskets": len(delay_gained),
            "reference_lost_baskets": len(delay_lost),
        })

    model, arrival_history = _arrival(history)
    guarded_scenario = _minimum(scan["guarded_counts"], total, scan["proof"], "guarded_atomic_fefo")
    reference_scenario = _minimum(
        scan["reference_counts"], total, scan["proof"], "reference_unguarded_fefo",
    )
    guarded_scenario["protected_baskets"] = served
    reference_scenario["protected_baskets"] = served
    horizon = as_of + timedelta(days=7)
    return {
        "as_of": snapshot["as_of"],
        "risk_through": risk_through.isoformat(),
        "snapshot_sha256": snapshot_identity(snapshot),
        "mode": "simulation",
        "release_allowed": False,
        "assumed_life_days": ASSUMED_LIFE_DAYS,
        "protected_baskets": served,
        "reality": {
            "basis": "atomic_fefo_on_hand",
            "served_baskets": served,
            "protected_baskets": served,
            "protected_order_ids": sorted(protected_ids),
        },
        "projection": {
            "basis": "guarded_atomic_fefo",
            "shelf_life_verified": False,
            "expiry_unconfirmed": True,
            "separate_from_stock": True,
            "assumed_life_days": ASSUMED_LIFE_DAYS,
            "delay_days": 0,
            "expiry_anchor": "eta_plus_assumed_life",
            "guarded_baskets_on_time": len(headline_guarded),
            "protected_baskets": served,
            "recovered_baskets": recoverable,
            "recovered_order_ids": sorted(recovered_ids),
            "reference_baskets_on_time": len(headline_reference),
            "reference_order_ids": sorted(headline_reference),
            "reference_gained_order_ids": gained,
            "reference_lost_order_ids": lost,
            "guarded_life_curve": _curve_rows(scan["guarded_counts"]),
            "reference_life_curve": _curve_rows(scan["reference_counts"]),
        },
        "waterfall": {
            "total": total,
            "served_today": served,
            "lost_no_stock": lost_no_stock,
            "lost_expiry": lost_expiry,
            "lost_competition": lost_competition,
            "recoverable_inbound": recoverable,
            "net_on_time": served + recoverable,
        },
        "groups": dict(sorted(groups.items())),
        "first_week": sum(1 for order in orders if order["ship_by"] <= horizon),
        "critical_parts": critical_parts,
        "expiry_cliff": _cliff(stock, as_of, shelf),
        "already_ineligible": sum(
            lot["quantity"] for lot in stock if lot["expires_on"] <= as_of + timedelta(days=shelf)
        ),
        "inbound": _panel_inbound(accepted, short_by_sku, model),
        "inbound_identity": identity,
        "supplier_drafts": _supplier_drafts(orders, stock, accepted, protected_ids, shelf),
        "arrival_history": arrival_history,
        "sensitivity": sensitivity,
        "shelf_life_sensitivity": shelf_rows,
        "min_life_all_baskets": guarded_scenario["life_days"],
        "min_life_scenario": guarded_scenario,
        "reference_min_life_all_baskets": reference_scenario["life_days"],
        "reference_min_life_scenario": reference_scenario,
        "customers_at_risk": customers,
        "actions": _actions(scan["headline_allocations"], orders_by_id, accepted, shelf),
        "notes": {
            "inbound_expiry": EXPIRY_NOTE,
            "reality": "Served and protected baskets use only lots already in the snapshot.",
            "projection": (
                "Recovered baskets come from one joint simulation that keeps those protected lots. "
                "They stay on hold until receiving confirms the lot, the quantity and the expiry."
            ),
        },
    }
