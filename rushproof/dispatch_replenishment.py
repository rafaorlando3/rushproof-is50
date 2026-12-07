"""Build a conditional witness from one additional, unverified SCO shipment."""
from datetime import date, timedelta

from rushproof import baseline
from rushproof.recovery_verify import verify
from rushproof.report import validate_snapshot
from rushproof.triage import json_sha256

_ONE_DAY = timedelta(days=1)


def find_dispatch_replenishment(snapshot, reference, protected_ids, required_ids, shortage, shipments, *,
                                primary_proposal, priority_sku):
    """Return the earliest lead that has a verified, fixed-cohort rehearsal."""
    from rushproof.recovery import residual_snapshot

    orders, lots, deadlines, _, as_of, _ = validate_snapshot(snapshot)
    protected, required = set(protected_ids), set(required_ids)
    sku = shortage["sku"]
    demand, capacity = shortage["demand_units"], shortage["capacity_upper_bound"]
    if type(demand) is not int or type(capacity) is not int or not 0 <= capacity < demand:
        return None
    units = demand - capacity
    origin, shipment_id, primary_purchase, scenario = primary_proposal["evidence_ref"].split(":")
    primary = primary_proposal["lot"]
    if (
        origin != "hypothetical" or scenario != "coverage_repair" or not shipment_id or not primary_purchase
        or primary_proposal["kind"] != "confirmed_receipt" or lots.get(primary["id"]) != primary
        or not protected or not required
        or protected & required or not (protected | required) <= orders.keys()
    ):
        return None

    relevant = [deadlines[order_id] for order_id in required if sku in orders[order_id]["demand"]]
    if not relevant:
        return None
    latest = max(due for due, _ in relevant)
    expiries = sorted({cutoff + _ONE_DAY for _, cutoff in relevant})
    locks = [line for line in reference if line["order_id"] in protected]

    def plan_for(lot):
        updated = {**snapshot, "lots": [*snapshot["lots"], lot]}
        remaining = residual_snapshot(updated, locks, required)
        plan = locks + baseline.allocate(remaining, priority_sku=priority_sku)
        if required <= {line["order_id"] for line in plan} and not verify(updated, reference, plan, protected):
            return plan
        return None

    candidates = []
    for shipment in shipments:
        try:
            ship_id, po_id = shipment["shipment_id"], shipment["purchase_order_id"]
            supplier_id = shipment["supplier_id"]
            quantity = shipment["quantity"]
            eta = date.fromisoformat(shipment["eta"])
            if (
                not all(isinstance(value, str) and value.strip() for value in (ship_id, po_id, supplier_id))
                or ship_id == shipment_id
                or shipment["status"] != "Shipped" or shipment["shelf_life_verified"] is not False
                or eta.isoformat() != shipment["eta"] or not as_of <= eta <= latest
                or type(quantity) is not int or quantity < units
            ):
                continue
        except (KeyError, TypeError, ValueError):
            continue
        candidates.append((eta, ship_id, po_id, shipment))

    for eta, ship_id, po_id, shipment in sorted(candidates, key=lambda row: row[:3]):
        identity = (ship_id, po_id)
        identifier = "hypothetical:second:" + identity[0]
        if identifier in lots:
            continue

        lot = {"id": identifier, "sku": sku, "quantity": units, "available_on": eta.isoformat()}
        for expiry in expiries:
            if expiry <= eta:
                continue
            witness = plan_for({**lot, "expires_on": expiry.isoformat()})
            if witness is None:
                continue
            previous = expiry - _ONE_DAY
            if previous > eta and plan_for({**lot, "expires_on": previous.isoformat()}) is not None:
                # Earlier positive would contradict the reported minimum date.
                break
            result = {
                "scenario_id": "coverage_repair",
                "sku": sku,
                "shipment_id": identity[0],
                "purchase_order_id": identity[1],
                "supplier_id": shipment["supplier_id"],
                "supplier_name": shipment.get("supplier_name") or shipment["supplier_id"],
                "eta": eta.isoformat(),
                "announced_quantity": shipment["quantity"],
                "hypothetical_receipt_units": units,
                "hypothetical_minimum_expiry": expiry.isoformat(),
                "cohort_order_count": len(required),
                "protected_count": len(protected),
                "plan_sha256": json_sha256(witness),
            }
            fingerprint = json_sha256({
                "primary": primary_proposal,
                "secondary": {key: value for key, value in result.items() if key != "supplier_name"},
                "required_order_ids": sorted(required),
                "protected_order_ids": sorted(protected),
            })
            return {**result, "proof_sha256": fingerprint}
    return None
