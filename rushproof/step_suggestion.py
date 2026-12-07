"""AI suggestions for steps 2 and 3, bounded by verified case facts (Claude, IS50 UX v2 p5).

Standard library only. Each builder turns verified server data into the scenario shape that
``rushproof.triage_ai.prioritize`` already enforces for step 1: a fixed list of candidates, each
with the evidence it must cite. A model may only pick one of those candidates and must cite exactly
that candidate's evidence; anything else falls back to the fixed rule. Nothing here releases a
basket: every candidate also cites the hold evidence.

* ``receiving_scenario(view, performance)``: which announced shipment to confirm first. Candidates
  are the shipments that arrive between ``as_of`` and the ship date with at least the missing units.
  Fixed rule, the same one the suppliers panel shows: higher verified on-time rate, then earlier
  ETA, then shipment ID.
* ``recovery_scenario(deck)``: which simulated scenario to inspect first. Candidates are the
  verified scenarios of the inbound recovery deck. Fixed rule: scenarios that complete the basket in
  simulation first, then the larger gain over FEFO with the same inputs, then deck order.

Both return ``None`` when there is nothing to choose from, so the caller can answer 404.
"""

from __future__ import annotations

from datetime import date

__all__ = ["receiving_scenario", "recovery_scenario"]

HOLD = {
    "id": "hold",
    "label": "Basket on hold",
    "detail": "The basket stays on hold until receiving confirms the lot, the quantity and its expiry.",
}


def _day(value):
    if not isinstance(value, str):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _rates(performance):
    rates = {}
    for row in (performance or {}).get("suppliers", []) if isinstance(performance, dict) else []:
        if not isinstance(row, dict):
            continue
        eligible, on_time, supplier = row.get("eligible"), row.get("on_time"), row.get("supplier_id")
        if (isinstance(supplier, str) and type(eligible) is int and type(on_time) is int
                and 0 <= on_time <= eligible and eligible > 0):
            rates[supplier] = (on_time, eligible)
    return rates


def receiving_scenario(view, performance):
    case = view.get("case") if isinstance(view, dict) else None
    if not isinstance(case, dict) or case.get("release_allowed") is not False:
        return None
    as_of, ship_by, need = _day(view.get("as_of")), _day(case.get("ship_by")), case.get("required_units")
    if as_of is None or ship_by is None or type(need) is not int or need < 1:
        return None
    rates = _rates(performance)
    rows = []
    for row in view.get("shipments") or []:
        if not isinstance(row, dict) or row.get("shelf_life_verified") is not False:
            continue
        eta, quantity, shipment = _day(row.get("eta")), row.get("quantity"), row.get("shipment_id")
        if (eta is None or not as_of <= eta <= ship_by or type(quantity) is not int or quantity < need
                or not isinstance(shipment, str) or not shipment.strip()
                or not isinstance(row.get("supplier_id"), str)):
            continue
        rows.append(row)
    if not rows:
        return None

    def rate_of(row):
        on_time, eligible = rates.get(row["supplier_id"], (None, None))
        return -1.0 if on_time is None else on_time / eligible

    ranked = sorted(rows, key=lambda r: (-rate_of(r), r["eta"], r["shipment_id"]))
    evidence, candidates, seen_rates = [dict(HOLD)], [], set()
    for priority, row in enumerate(ranked):
        sid, supplier = row["shipment_id"], row["supplier_id"]
        name = row.get("supplier_name") if isinstance(row.get("supplier_name"), str) else supplier
        evidence.append({"id": f"eta:{sid}", "label": f"{name} ETA",
                         "detail": f"Shipment {sid[:8]} is expected on {row['eta']}; the basket ships on {case['ship_by']}."})
        evidence.append({"id": f"qty:{sid}", "label": f"{name} quantity",
                         "detail": f"Shipment {sid[:8]} announces {row['quantity']} units; the basket is missing {need}."})
        cited = ["hold", f"eta:{sid}", f"qty:{sid}"]
        if supplier in rates:
            if supplier not in seen_rates:
                on_time, eligible = rates[supplier]
                evidence.append({"id": f"rate:{supplier}", "label": f"{name} on-time rate",
                                 "detail": f"{on_time} of {eligible} verified deliveries arrived on time."})
                seen_rates.add(supplier)
            cited.append(f"rate:{supplier}")
        candidates.append({"id": sid, "label": f"Confirm shipment {sid[:8]} from {name} first.",
                           "priority": priority, "evidence_ids": cited})
    return {
        "id": f"receiving:{case.get('order_id')}",
        "title": "Which announced shipment should the planner confirm first?",
        "focus": ("Pick the shipment whose lot and expiry the supplier should confirm first. Prefer a reliable "
                  "supplier and an earlier ETA. Confirming a lot never releases the basket by itself."),
        "evidence": evidence,
        "candidates": candidates,
    }


def recovery_scenario(deck):
    if not isinstance(deck, dict) or not isinstance(deck.get("scenarios"), list):
        return None
    rows = []
    for index, scenario in enumerate(deck["scenarios"]):
        if not isinstance(scenario, dict) or not isinstance(scenario.get("id"), str) or not scenario["id"]:
            continue
        simulation = scenario.get("simulation")
        if not isinstance(simulation, dict) or simulation.get("mode") != "simulation":
            continue
        status = simulation.get("status")
        gain = simulation.get("coverage_change_vs_same_input_fefo")
        if status not in {"recoverable", "blocked"} or not (gain is None or type(gain) is int):
            continue
        rows.append((index, scenario, status, gain))
    if not rows:
        return None
    ranked = sorted(rows, key=lambda r: (r[2] != "recoverable", -(r[3] or 0), r[0]))
    evidence, candidates = [dict(HOLD)], []
    for priority, (_, scenario, status, gain) in enumerate(ranked):
        sid = scenario["id"]
        title = scenario.get("title") if isinstance(scenario.get("title"), str) else sid
        reason = scenario["simulation"].get("reason") if isinstance(scenario["simulation"].get("reason"), str) else ""
        evidence.append({"id": f"status:{sid}", "label": f"{title}: result",
                         "detail": f"Simulation status {status}. {reason}".strip()})
        evidence.append({"id": f"fefo:{sid}", "label": f"{title}: versus FEFO",
                         "detail": ("No comparison with FEFO for this scenario." if gain is None
                                    else f"{gain} more completed orders than FEFO with the same inputs.")})
        candidates.append({"id": sid, "label": f"Inspect the scenario '{title}' first.", "priority": priority,
                           "evidence_ids": ["hold", f"status:{sid}", f"fefo:{sid}"]})
    return {
        "id": f"recovery:{deck.get('order_id')}",
        "title": "Which simulated scenario should the planner inspect first?",
        "focus": ("Pick the scenario that best explains the decision. Results are simulations, not receipts. "
                  "The basket stays on hold until receiving confirms the lot and its expiry."),
        "evidence": evidence,
        "candidates": candidates,
    }
