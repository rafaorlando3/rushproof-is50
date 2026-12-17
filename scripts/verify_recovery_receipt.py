"""Check the fingerprints of a recovery download and optionally replay it."""

import argparse
import json
import math
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.dispatch_constraint import valid_dispatch_constraint
from rushproof.dispatch_impact import build_dispatch_impact, valid_dispatch_impact
from rushproof.ingredient_fit import valid_ingredient_fit
from rushproof.inbound_recovery import CONTEXT_FIELDS, COVERAGE_REPAIR_ID, PRIORITY_SKU, improves_fefo, scenario_proposal
from rushproof.operator_queue import blocked_components
from rushproof.operator_receipt import (
    operator_diagnostics, operator_dispatch_constraint_sha256, operator_dispatch_impact_sha256,
    operator_ingredient_fit_sha256, operator_inputs_sha256, require_native_snapshot, simulate_operator_receipt,
    efficiency_operator_receipt, exchange_operator_receipt, tie_break_operator_receipt,
)
from rushproof.receipt_input import OPERATOR_RECEIPT_ID, operator_receipt_proposal
from rushproof.recovery import GUARDED_CAPACITY, PreparedRecovery, simulate
from rushproof.rescue_certificate import certify
from rushproof.triage import classify_open_orders, json_sha256


def verify_context_against_snapshot(context, snapshot):
    reference = allocate(snapshot, priority_sku=PRIORITY_SKU)
    triage = classify_open_orders(snapshot, reference)
    target = next((row for row in triage["unfilled"] if row["order_id"] == context["order_id"]), None)
    if target is None:
        raise ValueError("The contextual recovery target is not blocked in the snapshot")
    blocked = blocked_components(certify(target))
    if len(blocked) != 1:
        raise ValueError("The snapshot does not verify a single blocked ingredient")
    expected = {
        "as_of": snapshot["as_of"], "ship_by": target["ship_by"],
        "expiry_cutoff_exclusive": target["expiry_cutoff_exclusive"],
        "sku": blocked[0]["sku"], "deficit_units": blocked[0]["short_after_allocation"],
    }
    for field, value in expected.items():
        if context[field] != value:
            raise ValueError(f"The purchase evidence {field} disagrees with the snapshot")

def verify_receipt(record, snapshot=None):
    if not isinstance(record, dict):
        raise ValueError("The recovery receipt must be an object")
    if record.get("kind") == "rushproof_paired_promise_receipt_v1":
        raise ValueError("For a paired plan, use python3 -m scripts.verify_paired_units --paired FILE")
    if "scenario" in record and "simulation" in record:
        raise ValueError("Ambiguous receipt. Use the original recovery download")
    scenario = record.get("scenario", record)
    if not isinstance(scenario, dict) or not isinstance(scenario.get("simulation"), dict):
        raise ValueError("Expected a simulation in the operator's recovery download")
    simulation = scenario["simulation"]
    if type(simulation["schema_version"]) is not int or simulation["schema_version"] != 1 or simulation["mode"] != "simulation":
        raise ValueError("Unsupported recovery simulation")
    body = {key: value for key, value in simulation.items() if key != "simulation_sha256"}
    if json_sha256(body) != simulation["simulation_sha256"]:
        raise ValueError("The simulation fingerprint does not match its contents")

    order_id = simulation["order_id"]
    evidence_fingerprint = None
    context = None
    legacy_operator_plan = False
    operator_input = scenario.get("id") == OPERATOR_RECEIPT_ID
    guarded_capacity = "allocation_strategy" in simulation
    if guarded_capacity and (simulation["allocation_strategy"] != GUARDED_CAPACITY
                             or scenario.get("id") not in {"minimum_receipt", "full_quantity", COVERAGE_REPAIR_ID}
                             or simulation["status"] != "recoverable" or "scenario" not in record
                             or simulation["proposal_kind"] != "confirmed_receipt"):
        raise ValueError("Unsupported guarded allocation strategy for this simulation")
    has_impact = "dispatch_impact" in scenario or "dispatch_impact_sha256" in scenario
    has_constraint = "dispatch_constraint" in scenario or "dispatch_constraint_sha256" in scenario
    if has_impact and not operator_input:
        raise ValueError("A dispatch impact requires an editable receipt scenario")
    has_fit = "ingredient_fit" in scenario or "ingredient_fit_sha256" in scenario
    if has_constraint and not operator_input:
        raise ValueError("A dispatch capacity proof requires an editable receipt scenario")
    if has_fit and not operator_input:
        raise ValueError("An ingredient fit report requires an editable receipt scenario")
    impact = None
    constraint = None
    fit = None
    alternate_coverage = scenario.get("id") == COVERAGE_REPAIR_ID or operator_input
    if alternate_coverage and "scenario" not in record:
        raise ValueError("Alternative coverage requires the original shipment context")
    if "scenario" in record:
        context = {field: record[field] for field in CONTEXT_FIELDS}
        evidence_fingerprint = json_sha256(context)
        if evidence_fingerprint != record["evidence_sha256"]:
            raise ValueError("The purchase evidence fingerprint does not match its contents")
        if order_id != context["order_id"] or context["native_lead"]["shelf_life_verified"] is not False:
            raise ValueError("The purchase evidence and simulation do not describe the same unverified receipt")
        if context["snapshot_sha256"] != simulation["snapshot_sha256"]:
            raise ValueError("The purchase evidence and simulation refer to different snapshots")
        if operator_input:
            inputs = scenario.get("inputs")
            if scenario.get("origin") != "hypothetical_receipt" or simulation["violations"]:
                raise ValueError("The receipt must describe a verified simulation")
            if scenario.get("inputs_sha256") != operator_inputs_sha256(order_id, evidence_fingerprint, inputs):
                raise ValueError("The receipt inputs fingerprint does not match its contents")
            proposal = operator_receipt_proposal(context, inputs)
            if has_impact:
                impact = scenario.get("dispatch_impact")
                if not valid_dispatch_impact(impact, simulation, scenario_id=OPERATOR_RECEIPT_ID):
                    raise ValueError("The dispatch impact does not match the simulated orders")
                if scenario.get("dispatch_impact_sha256") != operator_dispatch_impact_sha256(simulation, impact):
                    raise ValueError("The dispatch impact fingerprint does not match its contents")
            if has_constraint:
                constraint = scenario.get("dispatch_constraint")
                if not has_impact or not valid_dispatch_constraint(
                    constraint, scenario_id=OPERATOR_RECEIPT_ID, as_of=context["as_of"], ship_by=context["ship_by"],
                ):
                    raise ValueError("The dispatch capacity proof has invalid inputs")
                if scenario.get("dispatch_constraint_sha256") != operator_dispatch_constraint_sha256(simulation, constraint):
                    raise ValueError("The dispatch capacity fingerprint does not match its contents")
            if has_fit:
                fit = scenario.get("ingredient_fit")
                if not has_impact or not valid_ingredient_fit(
                    fit, scenario_id=OPERATOR_RECEIPT_ID, as_of=context["as_of"], ship_by=context["ship_by"],
                    protected_count=impact["protected_count"],
                    fefo_count=simulation["same_input_fefo"]["complete_orders"],
                ):
                    raise ValueError("The ingredient fit report has invalid inputs")
                if scenario.get("ingredient_fit_sha256") != operator_ingredient_fit_sha256(simulation, fit):
                    raise ValueError("The ingredient fit fingerprint does not match its contents")
        else:
            proposal = scenario_proposal(context, scenario["id"])
        if simulation["proposal"] != proposal:
            raise ValueError("The simulation proposal does not match its named scenario")

    if snapshot is not None:
        digest = json_sha256({key: value for key, value in snapshot.items() if key != "source"})
        if digest != simulation["snapshot_sha256"]:
            raise ValueError("The supplied snapshot differs from the one in the receipt")
        if context is not None:
            verify_context_against_snapshot(context, snapshot)
        if operator_input:
            require_native_snapshot(snapshot)
            prepared = PreparedRecovery(snapshot, priority_sku=PRIORITY_SKU, protected_order_ids=None)
            ship_by = {order["id"]: order["ship_by"] for order in snapshot["orders"]}
            rebuilt = simulate_operator_receipt(prepared, order_id, proposal, ship_by)
            # Older receipts must reproduce a whole earlier selection against
            # the same snapshot. Never let the download choose a set of orders.
            if rebuilt != simulation:
                efficient = efficiency_operator_receipt(prepared, order_id, proposal, ship_by)
                if (efficient == simulation
                        or exchange_operator_receipt(prepared, order_id, proposal, ship_by, efficient) == simulation
                        or tie_break_operator_receipt(prepared, order_id, proposal, ship_by) == simulation
                        or prepared.simulate(order_id=order_id, proposal=proposal,
                                             alternate_coverage=True) == simulation):
                    rebuilt = simulation
                    legacy_operator_plan = True
        elif guarded_capacity:
            prepared = PreparedRecovery(snapshot, priority_sku=PRIORITY_SKU, protected_order_ids=None)
            if simulation["protected_order_ids"] != list(prepared.protected_order_ids):
                raise ValueError("The guarded allocation must preserve all reference orders")
            rebuilt = prepared.simulate(order_id=order_id, proposal=proposal, alternate_coverage=alternate_coverage,
                                        guarded_capacity=True)
            if alternate_coverage:
                standard = prepared.simulate(order_id=order_id, proposal=scenario_proposal(context, "full_quantity"))
                if standard["status"] != "blocked" or not improves_fefo(rebuilt):
                    raise ValueError("The guarded coverage repair does not match a blocked full receipt")
        else:
            rebuilt = simulate(snapshot, order_id=order_id, proposal=simulation["proposal"],
                               protected_order_ids=simulation["protected_order_ids"], priority_sku=PRIORITY_SKU,
                               alternate_coverage=alternate_coverage)
        if rebuilt != simulation:
            raise ValueError("Replaying the simulation produced a different result")
        if has_impact and build_dispatch_impact(snapshot, rebuilt, scenario_id=OPERATOR_RECEIPT_ID) != impact:
            raise ValueError("The dispatch impact dates differ from the supplied snapshot")
        if has_constraint or has_fit:
            rebuilt_constraint, rebuilt_fit = operator_diagnostics(prepared, rebuilt)
            if has_constraint and rebuilt_constraint != constraint:
                raise ValueError("The dispatch capacity proof differs from the supplied snapshot")
            if has_fit and rebuilt_fit != fit:
                raise ValueError("The ingredient fit report differs from the supplied snapshot")

    result = {
        "order_id": order_id, "scenario": scenario["id"], "status": simulation["status"],
        "simulation_sha256": simulation["simulation_sha256"], "evidence_sha256": evidence_fingerprint,
        "snapshot_replayed": snapshot is not None,
        "context_checked_against_snapshot": context is not None and snapshot is not None,
    }
    if snapshot is not None:
        result["comparison"] = {
            "mode": rebuilt["mode"],
            "resulting_plan": rebuilt["after"],
            "same_input_fefo": rebuilt["same_input_fefo"],
            "protected_count": len(rebuilt["protected_order_ids"]),
        }
    if operator_input:
        if legacy_operator_plan:
            result["legacy_operator_plan"] = True
        result["dispatch_impact_replayed"] = has_impact and snapshot is not None
        result["dispatch_constraint_replayed"] = has_constraint and snapshot is not None
        result["ingredient_fit_replayed"] = has_fit and snapshot is not None
    return result


def _unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("JSON contains duplicate fields")
    return result


def _nonfinite(value):
    raise ValueError(f"JSON contains a non-finite value: {value}")


def _finite_float(text):
    value = float(text)
    if not math.isfinite(value):
        raise ValueError("JSON contains a non-finite number")
    return value


def _read_object(path, label):
    try:
        data = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_unique_fields,
                          parse_constant=_nonfinite, parse_float=_finite_float)
    except RecursionError as exc:
        raise ValueError(f"{label} JSON is nested too deeply") from exc
    except ValueError as exc:
        raise ValueError(f"{label}: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"{label} must contain a JSON object")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("--snapshot", type=Path, help="replay using an exported SCO stock snapshot")
    args = parser.parse_args()
    try:
        receipt = _read_object(args.receipt, "Recovery download")
        snapshot = _read_object(args.snapshot, "--snapshot") if args.snapshot else None
        result = verify_receipt(receipt, snapshot)
    except KeyError as exc:
        parser.exit(1, f"Could not verify recovery receipt: missing field {exc}\n")
    except (OSError, ValueError, TypeError) as exc:
        parser.exit(1, f"Could not verify recovery receipt: {exc}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
