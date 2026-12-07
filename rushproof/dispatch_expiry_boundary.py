"""Verify sensitivity to the secondary receipt's expiry and eligible units."""

from datetime import date, timedelta

from rushproof import baseline
from rushproof.recovery_verify import verify
from rushproof.report import validate_snapshot
from rushproof.triage import json_sha256


def replay_dispatch_boundary(snapshot, reference, protected_ids, required_ids, secondary, *, order_id, priority_sku):
    """Hold the supply and cohort fixed and report the verified shorter-life plan."""
    return _replay_dispatch_change(
        snapshot, reference, protected_ids, required_ids, secondary,
        order_id=order_id, priority_sku=priority_sku, earlier_expiry=True,
    )


def replay_partial_receipt(snapshot, reference, protected_ids, required_ids, secondary, *, order_id, priority_sku):
    """Rehearse receiving one fewer eligible unit of the same shipment."""
    return _replay_dispatch_change(
        snapshot, reference, protected_ids, required_ids, secondary,
        order_id=order_id, priority_sku=priority_sku, earlier_expiry=False,
    )


def _replay_dispatch_change(snapshot, reference, protected_ids, required_ids, secondary, *,
                            order_id, priority_sku, earlier_expiry):
    from rushproof.recovery import residual_snapshot

    try:
        orders, lots, _, _, as_of, _ = validate_snapshot(snapshot)
        protected, cohort = set(protected_ids), set(required_ids)
        eta = date.fromisoformat(secondary["eta"])
        minimum = date.fromisoformat(secondary["hypothetical_minimum_expiry"])
        expiry = minimum - timedelta(days=1) if earlier_expiry else minimum
        quantity = secondary["hypothetical_receipt_units"]
        shipment_id = secondary["shipment_id"]
        sku = secondary["sku"]
        if (
            secondary["scenario_id"] != "coverage_repair" or order_id not in cohort
            or protected & cohort or not (protected | cohort) <= orders.keys()
            or not isinstance(shipment_id, str) or not shipment_id.strip()
            or not isinstance(sku, str) or not sku.strip()
            or type(quantity) is not int or quantity <= 0
            or type(secondary["cohort_order_count"]) is not int or secondary["cohort_order_count"] != len(cohort)
            or type(secondary["protected_count"]) is not int or secondary["protected_count"] != len(protected)
            or eta.isoformat() != secondary["eta"] or minimum.isoformat() != secondary["hypothetical_minimum_expiry"]
            or not as_of <= eta < expiry
        ):
            return None
        lot_id = "hypothetical:second:" + shipment_id
        if lot_id in lots:
            return None

        locks = [line for line in reference if line["order_id"] in protected]

        def rehearse(expires_on, units):
            trial = snapshot
            if units:
                lot = {
                    "id": lot_id, "sku": sku, "quantity": units, "available_on": eta.isoformat(),
                    "expires_on": expires_on.isoformat(),
                }
                trial = {**snapshot, "lots": [*snapshot["lots"], lot]}
            remaining = residual_snapshot(trial, locks, cohort)
            plan = locks + baseline.allocate(remaining, priority_sku=priority_sku)
            if verify(trial, reference, plan, protected):
                raise ValueError("The counterfactual broke the original reservations or stock rules")
            # The independent verifier rejects partial baskets before a line can count as coverage.
            covered = {line["order_id"] for line in plan} & cohort
            return covered, json_sha256(plan)

        covered_at_minimum, plan_at_minimum = rehearse(minimum, quantity)
        if covered_at_minimum != cohort or plan_at_minimum != secondary["plan_sha256"]:
            return None
        units = quantity if earlier_expiry else quantity - 1
        covered, fingerprint = rehearse(expiry, units)
        uncovered = sorted(cohort - covered)
        if not uncovered:
            return None
        result = {
            "scenario_id": "coverage_repair", "mode": "simulation",
            "expiry": expiry.isoformat(),
            "cohort_order_count": len(cohort), "covered_order_count": len(covered),
            "protected_count": len(protected), "uncovered_order_ids": uncovered,
            "target_complete": order_id in covered, "plan_sha256": fingerprint,
        }
        if not earlier_expiry:
            result.update(received_units=units, required_units=quantity)
        return result
    except (KeyError, TypeError, ValueError, OverflowError):
        return None
