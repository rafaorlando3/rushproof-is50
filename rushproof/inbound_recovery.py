"""Inbound recovery deck for one blocked order (Claude, IS50-INBOUND-CONTEXT-A).

``build_for_order(snapshot, certificate, supplier, *, protected_order_ids)``
returns the envelope served by ``GET /api/inbound-recovery?order_id=<id>``::

    {order_id, sku, ship_by, expiry_cutoff_exclusive,
     native_lead: {shipment_id, purchase_order_id, supplier_id, supplier_name,
                   eta, quantity, shelf_life_verified: false},
     as_of, snapshot_sha256, deficit_units, evidence_sha256, scenarios: [{id, title, origin, simulation}]}

or ``None`` when there is nothing honest to simulate:

* the certificate has zero or more than one SKU short after allocation;
* no native shipment is ``Shipped``, arrives inside ``[as_of, ship_by]``,
  announces at least the deficit and still has unverified shelf life.

``native_lead`` is copied from SCO evidence: ETA and announced quantity only.
Every receipt in a scenario is a hypothesis and lives only in
``simulation.proposal.lot``: quantity, lot id, arrival and expiry are chosen
here, never read from SCO. Each ``simulation`` is the unmodified output of
``rushproof.recovery.simulate`` (reason, status, plans, hash).

Deck, in this order:

``minimum_receipt``  deficit units at the ETA, expiring on cutoff + 1 day
``expiry_boundary``  same, expiring exactly on the exclusive cutoff
``late_receipt``     same, arriving on ship_by + 1 day
``no_receipt``       reallocation of the snapshot only
``full_quantity``    announced quantity, only when it exceeds the deficit

A mismatch between snapshot, certificate and supplier case (order, SKU,
ship date, cutoff, required units, as_of) raises ``ValueError`` instead of
pairing evidence from different cases.
"""

from __future__ import annotations

from datetime import date, timedelta

from rushproof.dispatch_impact import build_dispatch_impact
from rushproof.recovery import PreparedRecovery
from rushproof.triage import json_sha256

__all__ = ["CONTEXT_FIELDS", "COVERAGE_REPAIR_ID", "PRIORITY_SKU", "SCENARIO_IDS", "build_for_order", "scenario_proposal"]

PRIORITY_SKU = "PART001"
SCENARIO_IDS = ("minimum_receipt", "expiry_boundary", "late_receipt", "no_receipt", "full_quantity")
COVERAGE_REPAIR_ID = "coverage_repair"
CONTEXT_FIELDS = (
    "order_id", "sku", "ship_by", "expiry_cutoff_exclusive",
    "as_of", "snapshot_sha256", "deficit_units", "native_lead",
)
_LEAD_FIELDS = ("shipment_id", "purchase_order_id", "supplier_id", "supplier_name", "eta", "quantity")


def _day(value, field):
    try:
        if isinstance(value, str) and date.fromisoformat(value).isoformat() == value:
            return date.fromisoformat(value)
    except ValueError:
        pass
    raise ValueError(f"{field} must be YYYY-MM-DD")


def _same(field, left, right):
    if left != right:
        raise ValueError(f"identity mismatch on {field}: {left!r} != {right!r}")


def _eligible_lead(shipments, deficit, as_of, ship_by):
    if not isinstance(shipments, list):
        raise ValueError("supplier.shipments must be a list")
    leads = []
    for row in shipments:
        if not isinstance(row, dict):
            raise ValueError("supplier shipments must be objects")
        quantity = row.get("quantity")
        if (row.get("status") != "Shipped" or row.get("shelf_life_verified") is not False
                or type(quantity) is not int or quantity < deficit or not row.get("eta")):
            continue
        if not as_of <= _day(row["eta"], "shipment eta") <= ship_by:
            continue
        for field in ("shipment_id", "purchase_order_id", "supplier_id"):
            if not isinstance(row.get(field), str) or not row[field].strip():
                raise ValueError(f"shipment {field} must be a non-empty string")
        leads.append(row)
    if not leads:
        return None
    lead = min(leads, key=lambda r: (r["eta"], r["shipment_id"], r["purchase_order_id"]))
    return {**{field: lead.get(field) for field in _LEAD_FIELDS}, "shelf_life_verified": False}


def scenario_proposal(context, scenario_id):
    """Reconstruct the one permitted proposal for a contextual scenario."""
    if scenario_id not in (*SCENARIO_IDS, COVERAGE_REPAIR_ID):
        raise ValueError("Unknown inbound recovery scenario")
    lead = context["native_lead"]
    quantity, deficit = lead["quantity"], context["deficit_units"]
    if type(quantity) is not int or type(deficit) is not int or not 1 <= deficit <= quantity:
        raise ValueError("The simulated deficit must fit the announced quantity")
    if lead["shelf_life_verified"] is not False:
        raise ValueError("The shipment must have unverified shelf life")
    as_of = _day(context["as_of"], "as_of")
    eta = _day(lead["eta"], "shipment eta")
    ship_by = _day(context["ship_by"], "ship_by")
    cutoff = _day(context["expiry_cutoff_exclusive"], "expiry cutoff")
    if not as_of <= eta <= ship_by < cutoff:
        raise ValueError("The shipment ETA and shelf-life boundary do not fit the order")
    for identity in ("shipment_id", "purchase_order_id", "supplier_id"):
        if not isinstance(lead[identity], str) or not lead[identity].strip():
            raise ValueError(f"Missing shipment identity: {identity}")
    if scenario_id == "no_receipt":
        return {"kind": "reallocate"}
    arrival, expiry, units = eta, cutoff + timedelta(days=1), deficit
    if scenario_id == "expiry_boundary":
        expiry = cutoff
    elif scenario_id == "late_receipt":
        arrival = ship_by + timedelta(days=1)
    elif scenario_id in ("full_quantity", COVERAGE_REPAIR_ID):
        if quantity == deficit:
            raise ValueError("Full quantity is already the minimum receipt")
        units = quantity
    lot_scenario = "full_quantity" if scenario_id == COVERAGE_REPAIR_ID else scenario_id
    return {
        "kind": "confirmed_receipt",
        "evidence_ref": f"hypothetical:{lead['shipment_id']}:{lead['purchase_order_id']}:{scenario_id}",
        "lot": {"id": f"hypothetical:{context['order_id']}:{lot_scenario}", "sku": context["sku"],
                "quantity": units, "available_on": arrival.isoformat(), "expires_on": expiry.isoformat()},
    }

def improves_fefo(result):
    candidate, fefo = result["after"], result["same_input_fefo"]
    return (candidate["complete_orders"], -candidate["remaining_at_risk"]) > (
        fefo["complete_orders"], -fefo["remaining_at_risk"],
    )


def build_for_order(snapshot, certificate, supplier, *, protected_order_ids, prepared=None,
                    pending=None, warehouse=None, guarded_capacity=False):
    if not isinstance(snapshot, dict) or not isinstance(certificate, dict) or not isinstance(supplier, dict):
        raise ValueError("snapshot, certificate and supplier must be objects")
    if isinstance(protected_order_ids, (str, bytes)):
        raise ValueError("protected_order_ids must be a collection of order ids")
    protected = sorted(set(protected_order_ids))
    order_id = certificate.get("order_id")
    case = supplier.get("case")
    if not isinstance(case, dict):
        raise ValueError("supplier.case is required")

    # Identity: snapshot order, certificate and supplier case describe the same basket.
    orders = {order["id"]: order for order in snapshot.get("orders", [])}
    if order_id not in orders:
        raise ValueError(f"certificate order {order_id!r} is not in the snapshot")
    if order_id in protected:
        raise ValueError("the target order cannot be protected")
    order = orders[order_id]
    as_of = _day(snapshot.get("as_of"), "snapshot.as_of")
    ship_by = _day(certificate.get("ship_by"), "certificate.ship_by")
    cutoff = _day(certificate.get("expiry_cutoff_exclusive"), "certificate.expiry_cutoff_exclusive")
    _same("order_id", case.get("order_id"), order_id)
    _same("ship_by", order.get("ship_by"), ship_by.isoformat())
    _same("ship_by", case.get("ship_by"), ship_by.isoformat())
    _same("expiry_cutoff_exclusive", case.get("expiry_cutoff_exclusive"), cutoff.isoformat())
    _same("expiry_cutoff_exclusive", cutoff, ship_by + timedelta(days=snapshot.get("min_shelf_life_days", -1)))
    if "as_of" in supplier:
        _same("as_of", supplier["as_of"], as_of.isoformat())
    if cutoff <= ship_by:
        raise ValueError("the expiry boundary needs min_shelf_life_days >= 1")
    components = certificate.get("components")
    if not isinstance(components, list) or not components:
        raise ValueError("certificate.components must be a non-empty list")
    for component in components:
        _same(f"required units of {component.get('sku')}", component.get("required"),
              order["demand"].get(component.get("sku")))
    _same("certificate SKUs", sorted(c["sku"] for c in components), sorted(order["demand"]))

    short = [c for c in components if c.get("short_after_allocation", 0) > 0]
    if len(short) != 1:
        return None
    sku, deficit = short[0]["sku"], short[0]["short_after_allocation"]
    _same("sku", case.get("sku"), sku)
    if "required_units" in case:
        _same("required_units", case["required_units"], certificate.get("minimum_shortfall_by_sku", {}).get(sku))

    lead = _eligible_lead(supplier.get("shipments"), deficit, as_of, ship_by)
    if lead is None:
        return None

    snapshot_sha256 = json_sha256({key: value for key, value in snapshot.items() if key != "source"})
    if prepared is None:
        prepared = PreparedRecovery(snapshot, priority_sku=PRIORITY_SKU, protected_order_ids=protected)
    elif (prepared.snapshot_sha256 != snapshot_sha256 or prepared.priority_sku != PRIORITY_SKU
          or prepared.protected_order_ids != tuple(protected)):
        raise ValueError("Prepared recovery does not match the snapshot and protected orders")
    context = {
        "order_id": order_id, "sku": sku, "ship_by": ship_by.isoformat(),
        "expiry_cutoff_exclusive": cutoff.isoformat(), "as_of": as_of.isoformat(),
        "snapshot_sha256": snapshot_sha256,
        "deficit_units": deficit, "native_lead": lead,
    }
    titles = {
        "minimum_receipt": f"Receive the {deficit}-unit deficit at the ETA with enough shelf life",
        "expiry_boundary": "Same receipt, expiring exactly on the shelf-life cutoff",
        "late_receipt": "Same receipt, arriving the day after dispatch",
        "no_receipt": "No receipt: reallocate the snapshot only",
        "full_quantity": f"Receive all {lead['quantity']} announced units with enough shelf life",
    }
    scenario_ids = SCENARIO_IDS if lead["quantity"] > deficit else SCENARIO_IDS[:-1]
    scenarios = []
    for scenario_id in scenario_ids:
        proposal = scenario_proposal(context, scenario_id)
        result = prepared.simulate(order_id=order_id, proposal=proposal, guarded_capacity=guarded_capacity)
        body = {key: value for key, value in result.items() if key != "simulation_sha256"}
        if (json_sha256(body) != result["simulation_sha256"] or result["protected_order_ids"] != protected
                or result["violations"]):
            raise ValueError(f"{scenario_id}: simulation result failed its own integrity check")
        scenarios.append({
            "id": scenario_id, "title": titles[scenario_id],
            "origin": "snapshot_only" if proposal["kind"] == "reallocate" else "hypothetical_receipt",
            "simulation": result,
        })
    dispatch_impact = None
    dispatch_constraint = None
    dispatch_replenishment = None
    dispatch_expiry_boundary = None
    dispatch_partial_receipt = None
    full = scenarios[-1]
    if full["id"] == "full_quantity" and full["simulation"]["status"] == "blocked":
        proposal = scenario_proposal(context, COVERAGE_REPAIR_ID)
        repair = prepared.simulate(order_id=order_id, proposal=proposal, alternate_coverage=True,
                                   guarded_capacity=guarded_capacity)
        if (not guarded_capacity and prepared.supports_guarded_capacity
                and repair["status"] == "recoverable" and not improves_fefo(repair)):
            # Try the eligible-capacity order when a feasible alternative does not improve FEFO.
            repair = prepared.simulate(order_id=order_id, proposal=proposal, alternate_coverage=True,
                                       guarded_capacity=True)
        fefo = repair["same_input_fefo"]
        if repair["status"] == "recoverable" and improves_fefo(repair):
            body = {key: value for key, value in repair.items() if key != "simulation_sha256"}
            if (json_sha256(body) == repair["simulation_sha256"]
                    and repair["protected_order_ids"] == protected and not repair["violations"]):
                dispatch_impact = build_dispatch_impact(snapshot, repair)
                if dispatch_impact is not None:
                    try:
                        dispatch_constraint, dispatch_replenishment = prepared.dispatch_details_for(
                            order_id, proposal, fefo, pending=pending, warehouse=warehouse,
                        )
                    except (KeyError, TypeError, ValueError, OverflowError, RuntimeError):
                        # The extra explanation must not suppress a verified simulation.
                        dispatch_constraint = None
                if dispatch_replenishment is not None:
                    try:
                        dispatch_expiry_boundary = prepared.dispatch_boundary_for(order_id, proposal, fefo, dispatch_replenishment)
                    except (KeyError, TypeError, ValueError, OverflowError, RuntimeError):
                        # The baseline proof is still available without this comparison.
                        dispatch_expiry_boundary = None
                    try:
                        dispatch_partial_receipt = prepared.dispatch_partial_receipt_for(
                            order_id, proposal, fefo, dispatch_replenishment,
                        )
                    except (KeyError, TypeError, ValueError, OverflowError, RuntimeError):
                        dispatch_partial_receipt = None
                scenarios.append({
                    "id": COVERAGE_REPAIR_ID,
                    "title": "Verified alternative: full announced receipt",
                    "origin": "hypothetical_receipt",
                    "simulation": repair,
                })
    deck = {**context, "evidence_sha256": json_sha256(context), "scenarios": scenarios}
    if dispatch_impact is not None:
        deck["dispatch_impact"] = dispatch_impact
    if dispatch_constraint is not None:
        deck["dispatch_constraint"] = dispatch_constraint
    if dispatch_replenishment is not None:
        deck["dispatch_replenishment"] = dispatch_replenishment
    if dispatch_expiry_boundary is not None:
        deck["dispatch_expiry_boundary"] = dispatch_expiry_boundary
    if dispatch_partial_receipt is not None:
        deck["dispatch_partial_receipt"] = dispatch_partial_receipt
    return deck
