"""Independent check of every number on the Monday panel (Claude, IS50 Monday panel).

Standard library only. ``check(payload, snapshot)`` recomputes the panel figures from the SCO snapshot with
its own code (it does not import ``baseline`` or the panel builder) and returns a list of readable
violations; an empty list means the payload agrees with the snapshot. The panel must not show a figure that
fails here.

Recomputed independently:

* ``waterfall``: baskets completed today by deadline-ordered, atomic, earliest-eligible-expiry allocation;
  the rest split into ``lost_no_stock`` (some SKU has too few units in the whole warehouse, whatever the
  dates), ``lost_expiry`` (the units exist but too few are eligible for this ship date) and
  ``lost_competition`` (eligible stock exists but earlier orders used it).
* ``expiry_cliff``: units whose last possible ship date (``expires_on - 21 - 1`` days) falls on each day.

* projected curves (item 3): for a critical SKU, on a daily grid from ``as_of`` to ``risk_through`` inclusive,
  cumulative demand and the supply available to meet it (units already served before the day plus the
  eligible balance on the day, before that day's demand), with confirmed stock and announced lines
  (available from the ETA, expiring ``assumed_life_days`` after it) consumed FEFO per SKU. Unmet demand is
  not served later. See ``projected_curve``.

Required, and checked as invariants: every waterfall field, the complete expiry cliff (the payload carries
all of it; a page may show fewer days), probabilities in [0, 1], sensitivity non-increasing with delay,
cumulative curves non-decreasing, every action opening ``/?case=<order in the snapshot>``, no release wording.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date, timedelta
from urllib.parse import parse_qs, urlsplit

__all__ = ["recompute", "check", "accepted_inbound", "projected_curve", "check_projected"]

RELEASE_WORDS = ("release", "released", "liberad", "liberar", "ship now", "enviar agora")


def _d(value):
    return date.fromisoformat(str(value)[:10])


def recompute(snapshot):
    """Waterfall and expiry cliff straight from the snapshot."""
    shelf = int(snapshot["min_shelf_life_days"])
    as_of = _d(snapshot["as_of"])
    lots = [dict(lot, _avail=_d(lot["available_on"]), _exp=_d(lot["expires_on"])) for lot in snapshot["lots"]]
    remaining = {lot["id"]: int(lot["quantity"]) for lot in lots}
    by_sku = defaultdict(list)
    for lot in lots:
        by_sku[lot["sku"]].append(lot)
    for group in by_sku.values():
        group.sort(key=lambda lot: (lot["_exp"], lot["id"]))

    def eligible(lot, ship):
        return lot["_avail"] <= ship and lot["_exp"] > ship + timedelta(days=shelf)

    served, lost_no_stock, lost_expiry, lost_competition = 0, 0, 0, 0
    for order in sorted(snapshot["orders"], key=lambda o: (o["ship_by"], o["id"])):
        ship = _d(order["ship_by"])
        take = []
        complete = True
        for sku, need in order["demand"].items():
            need = int(need)
            for lot in by_sku.get(sku, ()):
                if need == 0:
                    break
                if eligible(lot, ship) and remaining[lot["id"]] > 0:
                    used = min(need, remaining[lot["id"]])
                    take.append((lot["id"], used))
                    remaining[lot["id"]] -= used
                    need -= used
            if need:
                complete = False
        if complete:
            served += 1
            continue
        for lot_id, used in take:
            remaining[lot_id] += used
        demand = order["demand"].items()
        if any(sum(int(lot["quantity"]) for lot in by_sku.get(sku, ())) < int(need) for sku, need in demand):
            lost_no_stock += 1
        elif any(sum(int(lot["quantity"]) for lot in by_sku.get(sku, ()) if eligible(lot, ship)) < int(need)
                 for sku, need in demand):
            lost_expiry += 1
        else:
            lost_competition += 1

    cliff = Counter()
    for lot in lots:
        last_ship = lot["_exp"] - timedelta(days=shelf + 1)
        if last_ship >= as_of:
            cliff[last_ship.isoformat()] += int(lot["quantity"])
    return {
        "waterfall": {"total": len(snapshot["orders"]), "served_today": served, "lost_no_stock": lost_no_stock,
                      "lost_expiry": lost_expiry, "lost_competition": lost_competition},
        "expiry_cliff": dict(sorted(cliff.items())),
    }


def _non_decreasing(values):
    return all(b >= a for a, b in zip(values, values[1:]))


def check(payload, snapshot):
    problems = []
    truth = recompute(snapshot)
    wf = payload.get("waterfall")
    if not isinstance(wf, dict):
        problems.append("waterfall is missing")
        wf = {}
    for key, value in truth["waterfall"].items():
        if wf.get(key) != value:
            problems.append(f"waterfall.{key} is {wf.get(key)!r}; the snapshot gives {value}")
    for key in ("recoverable_inbound", "net_on_time"):
        if type(wf.get(key)) is not int:
            problems.append(f"waterfall.{key} is missing or not an integer")
    if all(type(wf.get(k)) is int for k in ("served_today", "recoverable_inbound", "net_on_time")):
        blocked = sum(wf.get(k, 0) for k in ("lost_no_stock", "lost_expiry", "lost_competition")
                      if type(wf.get(k)) is int)
        if wf["net_on_time"] != wf["served_today"] + wf["recoverable_inbound"]:
            problems.append("waterfall.net_on_time must equal served_today + recoverable_inbound")
        if not 0 <= wf["recoverable_inbound"] <= blocked:
            problems.append("waterfall.recoverable_inbound must be between 0 and the blocked baskets")

    cliff = payload.get("expiry_cliff")
    if not isinstance(cliff, list):
        problems.append("expiry_cliff is missing")
    else:
        shown = {row.get("last_ship_date"): row.get("units") for row in cliff if isinstance(row, dict)}
        if len(shown) != len(cliff):
            problems.append("expiry_cliff has malformed or repeated days")
        if shown != truth["expiry_cliff"]:
            missing = sorted(set(truth["expiry_cliff"]) - set(shown))
            wrong = sorted(day for day in shown if truth["expiry_cliff"].get(day) != shown[day])
            problems.append(f"expiry_cliff differs from the snapshot (missing days {missing[:3]}, wrong days {wrong[:3]})")

    for row in payload.get("inbound") or []:
        p = row.get("p_on_time")
        if not isinstance(p, (int, float)) or not 0 <= p <= 1:
            problems.append(f"inbound {row.get('shipment_id')}: p_on_time out of [0, 1]")
        low, high = row.get("rate_low"), row.get("rate_high")
        if low is not None and high is not None and not 0 <= low <= high <= 1:
            problems.append(f"inbound {row.get('shipment_id')}: rate interval is not ordered within [0, 1]")
        if row.get("eta_p50") and row.get("eta_p90") and row["eta_p50"] > row["eta_p90"]:
            problems.append(f"inbound {row.get('shipment_id')}: P50 arrival after P90")

    sensitivity = [row.get("baskets_on_time") for row in sorted(payload.get("sensitivity") or [],
                                                                 key=lambda r: r.get("delay_days", 0))]
    if sensitivity and not all(b <= a for a, b in zip(sensitivity, sensitivity[1:])):
        problems.append("sensitivity must not increase with the supplier delay")

    for part in payload.get("critical_parts") or []:
        for series in ("demand_cum", "supply_cum"):
            values = [point.get("units") for point in part.get(series) or []]
            if not _non_decreasing(values):
                problems.append(f"critical_parts {part.get('sku')}: {series} decreases")

    order_ids = {order["id"] for order in snapshot["orders"]}
    for action in payload.get("actions") or []:
        link = urlsplit(str(action.get("case", "")))
        cases = parse_qs(link.query).get("case", [])
        if link.scheme or link.netloc or link.path != "/" or len(cases) != 1 or cases[0] not in order_ids:
            problems.append(f"action {action.get('target')!r} does not open a case in this snapshot")
        text = " ".join(str(v) for v in action.values()).casefold()
        if any(word in text for word in RELEASE_WORDS):
            problems.append(f"action {action.get('target')!r} uses release wording")
    return problems


# Item 3: projected cumulative curves per critical part ---------------------------------------------------

PROJECTED_FIELDS = ("projected_demand_cum", "projected_supply_cum", "projected_shortage_from")
DECOMPOSITION_FIELDS = ("projected_stock_covered_cum", "projected_inbound_covered_cum")


def accepted_inbound(rows, as_of):
    """Announced lines read on their own: one per shipment line (else purchase order line), ETA on or after
    ``as_of``, positive whole quantity. A repeated line with other values is an error, never a second line."""
    as_of = _d(as_of)
    seen = {}
    for index, row in enumerate(rows):
        ship_line, po_line = row.get("shipment_line_id"), row.get("purchase_order_line_id")
        if ship_line:
            key = "hypothesis:shipment:" + str(ship_line).strip()
        elif po_line:
            key = "hypothesis:po-line:" + str(po_line).strip()
        else:
            raise ValueError(f"inbound line {index} has no line identity")
        quantity = row.get("quantity")
        if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity <= 0:
            raise ValueError(f"inbound line {index}: quantity must be a positive integer")
        line = {"id": key, "sku": str(row["sku"]).strip(), "quantity": quantity, "eta": _d(row["eta"])}
        if key in seen:
            if seen[key] != line:
                raise ValueError(f"inbound line {key} is repeated with different values")
            continue
        seen[key] = line
    return [line for line in seen.values() if line["eta"] >= as_of]


def projected_curve(snapshot, sku, inbound=(), life=60, risk_through=None):
    """Daily projected curve for one SKU. ``inbound`` is the output of ``accepted_inbound``.

    For each day d of the grid: demand_cum(d) adds the SKU demand of orders shipping on d; supply(d) is the
    units served before d plus the eligible balance on d (available on or before d, expiring strictly after
    d + min shelf life), taken before d's demand. Then d's orders, by (ship_by, id), take units FEFO by
    (expires_on, lot id). Unserved units are lost, not served on a later day. The snapshot is not changed.
    """
    shelf = int(snapshot["min_shelf_life_days"])
    start = _d(snapshot["as_of"])
    end = _d(risk_through or snapshot["risk_through"])
    lots = [{"id": lot["id"], "origin": "stock", "q": int(lot["quantity"]),
             "avail": _d(lot["available_on"]), "exp": _d(lot["expires_on"])}
            for lot in snapshot["lots"] if lot["sku"] == sku]
    lots += [{"id": line["id"], "origin": "inbound", "q": int(line["quantity"]), "avail": line["eta"],
              "exp": line["eta"] + timedelta(days=int(life))}
             for line in inbound if line["sku"] == sku]
    lots.sort(key=lambda lot: (lot["exp"], lot["id"]))
    left = {lot["id"]: lot["q"] for lot in lots}
    by_day = defaultdict(list)
    for order in snapshot["orders"]:
        need = int(order["demand"].get(sku, 0))
        if need:
            by_day[_d(order["ship_by"])].append((order["ship_by"], order["id"], need))

    rows = []
    demand = served = 0
    covered = {"stock": 0, "inbound": 0}
    shortage = None
    day = start
    while day <= end:
        usable = [lot for lot in lots if lot["avail"] <= day and lot["exp"] > day + timedelta(days=shelf)]
        balance = {"stock": 0, "inbound": 0}
        for lot in usable:
            balance[lot["origin"]] += left[lot["id"]]
        supply = served + balance["stock"] + balance["inbound"]
        demand += sum(need for _, _, need in by_day.get(day, ()))
        if supply < demand and shortage is None:
            shortage = day.isoformat()
        for _, _, need in sorted(by_day.get(day, ())):
            for lot in usable:
                if not need:
                    break
                take = min(need, left[lot["id"]])
                if take:
                    left[lot["id"]] -= take
                    covered[lot["origin"]] += take
                    served += take
                    need -= take
        rows.append({"date": day.isoformat(), "demand": demand, "supply": supply,
                     "stock_covered": covered["stock"], "inbound_covered": covered["inbound"],
                     "eligible_stock": balance["stock"], "eligible_inbound": balance["inbound"]})
        day += timedelta(days=1)

    def series(field):
        return [{"date": row["date"], "units": row[field]} for row in rows]

    return {
        "sku": sku, "risk_through": end.isoformat(), "assumed_life_days": int(life),
        "projected_shortage_from": shortage,
        "projected_demand_cum": series("demand"),
        "projected_supply_cum": series("supply"),
        "projected_stock_covered_cum": series("stock_covered"),
        "projected_inbound_covered_cum": series("inbound_covered"),
        "eligible_stock": series("eligible_stock"),
        "eligible_inbound": series("eligible_inbound"),
        "units_unmet_at_end": demand - served,
        "stock_units": sum(lot["q"] for lot in lots if lot["origin"] == "stock"),
        "inbound_units": sum(lot["q"] for lot in lots if lot["origin"] == "inbound"),
    }


def _stock_only_existing(snapshot, sku):
    """The existing fields (stock only, one point per order date): shortage_from and the last cumulative values."""
    curve = projected_curve(snapshot, sku, (), 0)
    dates = sorted({str(o["ship_by"])[:10] for o in snapshot["orders"] if int(o["demand"].get(sku, 0))})
    served = {row["date"]: row["units"] for row in curve["projected_stock_covered_cum"]}
    demand = {row["date"]: row["units"] for row in curve["projected_demand_cum"]}
    return curve["projected_shortage_from"], [(d, demand.get(d), served.get(d)) for d in dates]


def check_projected(payload, snapshot, inbound_rows):
    """Problems with the item 3 fields. A payload without any projected field (an older payload) passes."""
    problems = []
    parts = payload.get("critical_parts") or []
    if not any(any(f in part for f in PROJECTED_FIELDS) for part in parts):
        return problems
    if payload.get("risk_through") != snapshot.get("risk_through"):
        problems.append(f"risk_through is {payload.get('risk_through')!r}; the snapshot gives {snapshot.get('risk_through')!r}")
    life = (payload.get("projection") or {}).get("assumed_life_days", payload.get("assumed_life_days"))
    if type(life) is not int or life <= 0:
        problems.append("assumed_life_days is missing; the projected supply needs the stated shelf-life hypothesis")
        return problems
    inbound = accepted_inbound(inbound_rows, snapshot["as_of"])
    for part in parts:
        sku = part.get("sku")
        missing = [f for f in PROJECTED_FIELDS if f not in part]
        if missing:
            problems.append(f"critical_parts {sku}: missing {', '.join(missing)}")
            continue
        truth = projected_curve(snapshot, sku, inbound, life)
        grid = [row["date"] for row in truth["projected_demand_cum"]]
        for field in ("projected_demand_cum", "projected_supply_cum") + tuple(f for f in DECOMPOSITION_FIELDS if f in part):
            shown = part.get(field)
            if not isinstance(shown, list) or [p.get("date") for p in shown if isinstance(p, dict)] != grid:
                problems.append(f"critical_parts {sku}: {field} is not the daily grid {grid[0]} to {grid[-1]} inclusive")
                continue
            wrong = [p["date"] for p, t in zip(shown, truth[field]) if p.get("units") != t["units"]]
            if wrong:
                problems.append(f"critical_parts {sku}: {field} differs from the oracle from {wrong[0]} ({len(wrong)} days)")
        if part.get("projected_shortage_from") != truth["projected_shortage_from"]:
            problems.append(f"critical_parts {sku}: projected_shortage_from is {part.get('projected_shortage_from')!r}; "
                            f"the oracle gives {truth['projected_shortage_from']!r}")
        shortage, points = _stock_only_existing(snapshot, sku)
        if "shortage_from" in part and part["shortage_from"] != shortage:
            problems.append(f"critical_parts {sku}: shortage_from (stock only) changed to {part['shortage_from']!r}; expected {shortage!r}")
        for field, index in (("demand_cum", 1), ("supply_cum", 2)):
            if field in part:
                shown = [(p.get("date"), p.get("units")) for p in part[field]]
                if shown != [(point[0], point[index]) for point in points]:
                    problems.append(f"critical_parts {sku}: {field} (stock only) no longer matches its reference values")
    return problems
