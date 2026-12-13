"""Run one operator-supplied receipt hypothesis against a native case."""

from datetime import date

from rushproof.dispatch_impact import build_dispatch_impact
from rushproof.operator_joint_receipt import build_joint_receipt, joint_option, secondary_lead_from_dual
from rushproof.inbound_recovery import CONTEXT_FIELDS, PRIORITY_SKU, _eligible_lead
from rushproof.receipt_input import OPERATOR_RECEIPT_ID, ReceiptInputError, operator_receipt_proposal
from rushproof.recovery import PreparedRecovery
from rushproof.triage import json_sha256


def operator_inputs_sha256(order_id, evidence_sha256, inputs):
    return json_sha256({"order_id": order_id, "evidence_sha256": evidence_sha256, "inputs": inputs})


def require_native_snapshot(snapshot):
    source = snapshot.get("source") if isinstance(snapshot, dict) else None
    if (
        not isinstance(source, dict) or source.get("mode") != "sco_native"
        or source.get("sco_connected") is not True or source.get("include_confirmed_future_lots") is not False
    ):
        raise ValueError("Editable receipt simulations require the native SCO stock snapshot")


def operator_dispatch_impact_sha256(simulation, impact):
    return json_sha256({"simulation_sha256": simulation["simulation_sha256"], "dispatch_impact": impact})


def operator_diagnostics(prepared, simulation):
    if simulation["status"] != "recoverable":
        return None, None
    constraint, fit = prepared.operator_diagnostics_for(
        simulation["order_id"], simulation["proposal"], simulation["same_input_fefo"],
        scenario_id=OPERATOR_RECEIPT_ID,
    )
    if constraint is not None:
        constraint = {**constraint, "scenario_id": OPERATOR_RECEIPT_ID}
    return constraint, fit


def operator_ingredient_fit_sha256(simulation, fit):
    return json_sha256({"simulation_sha256": simulation["simulation_sha256"], "ingredient_fit": fit})


def operator_dispatch_constraint_sha256(simulation, constraint):
    return json_sha256({"simulation_sha256": simulation["simulation_sha256"], "dispatch_constraint": constraint})


# Fields that must match for two simulations to describe the same case, stock and receipt.
_SAME_CONTEXT = (
    "schema_version", "mode", "order_id", "proposal_kind", "proposal", "before", "same_input_fefo",
    "snapshot_sha256", "reference_plan_sha256", "protected_order_ids",
)


def _intact(simulation, order_id):
    """A recoverable simulation of this order whose hash still matches its own fields."""
    if not isinstance(simulation, dict) or simulation.get("order_id") != order_id:
        return False
    body = {key: value for key, value in simulation.items() if key != "simulation_sha256"}
    return (
        simulation.get("status") == "recoverable" and simulation.get("violations") == []
        and simulation.get("after", {}).get("target_complete") is True
        and simulation.get("displaced_order_ids") == [] and simulation.get("would_displace_order_ids") == []
        and "allocation_strategy" not in simulation
        and order_id in simulation.get("recovered_order_ids", ())
        and simulation.get("simulation_sha256") == json_sha256(body)
    )


def _never_fewer_by_date(candidate_ids, current_ids, ship_by):
    ids = candidate_ids | current_ids
    if not all(isinstance(ship_by.get(order_id), str) for order_id in ids):
        return False
    dates = {order_id: date.fromisoformat(ship_by[order_id]) for order_id in ids}
    return all(
        sum(dates[i] <= cutoff for i in candidate_ids) >= sum(dates[i] <= cutoff for i in current_ids)
        for cutoff in set(dates.values())
    )


def tie_break_operator_receipt(prepared, order_id, proposal, ship_by):
    """Selection used by exports from 1bd6906: scarcity plan, or deadline-first when conservatively no worse.

    The deadline-first simulation wins only if both are intact and describe the same context, it keeps
    the same total, loses a strict subset of the FEFO-only orders the current one loses, carries no more
    units at risk and never completes fewer recovered orders by any ship date. Otherwise the current
    simulation is returned unchanged, with its own fields and hash.
    """
    current = prepared.simulate(order_id=order_id, proposal=proposal, alternate_coverage=True)
    if not _intact(current, order_id) or not isinstance(ship_by, dict):
        return current
    deadline = prepared.simulate(order_id=order_id, proposal=proposal, alternate_coverage=False)
    if (
        not _intact(deadline, order_id)
        or any(deadline.get(key) != current.get(key) for key in _SAME_CONTEXT)
        or deadline["after"]["complete_orders"] != current["after"]["complete_orders"]
        or not set(deadline["covered_by_same_input_fefo_only"]) < set(current["covered_by_same_input_fefo_only"])
        or deadline["after"]["remaining_at_risk"] > current["after"]["remaining_at_risk"]
        or not _never_fewer_by_date(set(deadline["recovered_order_ids"]), set(current["recovered_order_ids"]), ship_by)
    ):
        return current
    return deadline


def simulate_operator_receipt(prepared, order_id, proposal, ship_by):
    """Tie-break selection, replaced by the receipt-efficiency plan only when it strictly lowers risk.

    The efficiency plan orders the remaining baskets by fewest units of the received SKU, ship date,
    largest bill of materials and id. It wins only if both simulations are intact and describe the same
    context, the total is equal, it retains every FEFO order the selected plan keeps, it never completes
    fewer recovered orders by any ship date and it leaves strictly fewer units at risk. Otherwise the
    tie-break result is returned unchanged.
    """
    current = tie_break_operator_receipt(prepared, order_id, proposal, ship_by)
    if (not _intact(current, order_id) or not isinstance(ship_by, dict)
            or getattr(prepared, "supports_receipt_efficiency", False) is not True
            or not isinstance((proposal.get("lot") or {}).get("sku"), str)):
        return current
    efficient = prepared.simulate(order_id=order_id, proposal=proposal, receipt_efficiency=True)
    if (
        not _intact(efficient, order_id)
        or any(efficient.get(key) != current.get(key) for key in _SAME_CONTEXT)
        or efficient["after"]["complete_orders"] != current["after"]["complete_orders"]
        or not set(efficient["covered_by_same_input_fefo_only"]) <= set(current["covered_by_same_input_fefo_only"])
        or efficient["after"]["remaining_at_risk"] >= current["after"]["remaining_at_risk"]
        or not _never_fewer_by_date(set(efficient["recovered_order_ids"]), set(current["recovered_order_ids"]), ship_by)
    ):
        return current
    return efficient


class OperatorReceiptRehearsal:
    def __init__(self, snapshot, decks, supplier_cases, *, dual_receipts=None):
        require_native_snapshot(snapshot)
        self._prepared = PreparedRecovery(snapshot, priority_sku=PRIORITY_SKU, protected_order_ids=None)
        self._dispatch_snapshot = {
            "orders": [{"id": row["id"], "ship_by": row["ship_by"]} for row in snapshot["orders"]],
        }
        self._ship_by = {row["id"]: row["ship_by"] for row in snapshot["orders"]}
        self._contexts = {}
        self._secondary_leads = {
            key: secondary_lead_from_dual(record) for key, record in (dual_receipts or {}).items()
        }
        for order_id, deck in decks.items():
            context = {key: deck[key] for key in CONTEXT_FIELDS}
            evidence_sha256 = json_sha256(context)
            supplier = supplier_cases.get(order_id, {})
            supplier_case = supplier.get("case", {})
            expected_lead = _eligible_lead(
                supplier.get("shipments", []), context["deficit_units"],
                date.fromisoformat(context["as_of"]), date.fromisoformat(context["ship_by"]),
            )
            if (
                context["order_id"] != order_id or evidence_sha256 != deck["evidence_sha256"]
                or context["snapshot_sha256"] != self._prepared.snapshot_sha256
                or supplier_case.get("sku") != context["sku"]
                or expected_lead is None or context["native_lead"] != expected_lead
            ):
                raise ValueError("The native receipt cases and stock snapshot do not match")
            self._contexts[order_id] = {**context, "evidence_sha256": evidence_sha256}

    def available_for(self, order_id):
        return order_id in self._contexts

    def rehearse_joint(self, order_id, request):
        reference = self.rehearse(order_id, request["reference_inputs"], offer_joint=False)
        if reference["scenario"]["simulation"]["simulation_sha256"] != request["reference_simulation_sha256"]:
            raise ReceiptInputError("The reference simulation changed. Run the first simulation again.")
        return build_joint_receipt(
            self._prepared, reference, self._secondary_leads.get(order_id),
            {key: request[key] for key in ("primary_quantity", "secondary")},
        )

    def rehearse(self, order_id, inputs, *, offer_joint=True):
        context = self._contexts[order_id]
        proposal = operator_receipt_proposal(context, inputs)
        simulation = simulate_operator_receipt(self._prepared, order_id, proposal, self._ship_by)
        if simulation["violations"]:
            raise RuntimeError("The calculated allocation did not pass verification")
        scenario = {
            "id": OPERATOR_RECEIPT_ID,
            "title": "Your receipt simulation",
            "origin": "hypothetical_receipt",
            "inputs": dict(inputs),
            "inputs_sha256": operator_inputs_sha256(order_id, context["evidence_sha256"], inputs),
            "simulation": simulation,
        }
        if simulation["status"] == "recoverable":
            impact = build_dispatch_impact(self._dispatch_snapshot, simulation, scenario_id=OPERATOR_RECEIPT_ID)
            if impact is None:
                raise RuntimeError("The calculated dispatch impact did not pass verification")
            scenario["dispatch_impact"] = impact
            scenario["dispatch_impact_sha256"] = operator_dispatch_impact_sha256(simulation, impact)
            constraint, fit = operator_diagnostics(self._prepared, simulation)
            if constraint is not None:
                scenario["dispatch_constraint"] = constraint
                scenario["dispatch_constraint_sha256"] = operator_dispatch_constraint_sha256(simulation, constraint)
            if fit is not None:
                scenario["ingredient_fit"] = fit
                scenario["ingredient_fit_sha256"] = operator_ingredient_fit_sha256(simulation, fit)
        result = {**context, "scenario": scenario}
        if offer_joint and (lead := joint_option(result, self._secondary_leads.get(order_id))) is not None:
            result["joint_receipt_option"] = lead
        return result
