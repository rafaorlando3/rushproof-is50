"""Run one operator-supplied receipt hypothesis against a native case."""

from collections import Counter
from datetime import date
from itertools import combinations, islice

from rushproof.dispatch_impact import build_dispatch_impact
from rushproof.operator_joint_receipt import build_joint_receipt, joint_option, secondary_lead_from_dual
from rushproof.inbound_recovery import CONTEXT_FIELDS, PRIORITY_SKU, _eligible_lead
from rushproof.receipt_input import OPERATOR_RECEIPT_ID, ReceiptInputError, operator_receipt_proposal
from rushproof.receipt_frontier import FRONTIER_REPLAYS, frontier_proposals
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


def efficiency_operator_receipt(prepared, order_id, proposal, ship_by):
    """Selection used by exports from 996a28c: tie-break, then receipt efficiency when strictly better.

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


# Deterministic bounds per request, independent of the clock: combinations examined and exact-set
# simulations run. Larger swaps come first because restoring more FEFO promises ranks first.
EXCHANGE_SCAN_LIMIT = 4096
EXCHANGE_LIMIT = 64
EXCHANGE_SIZES = (2, 1)


def _dates_never_fewer(added, removed, ship_by):
    """Necessary condition: swapping `removed` for `added` never lowers the count due by any date."""
    dates = {ship_by[i] for i in (*added, *removed)}
    return all(sum(ship_by[i] <= d for i in added) >= sum(ship_by[i] <= d for i in removed) for d in dates)


def exchange_candidates(selected, order_id, ship_by, supply, demand):
    """Lazily yield (removed, added) swaps that pass the date and per-SKU capacity pre-filters.

    Plan-only orders (never the target) are given back for as many FEFO-only orders. At most
    EXCHANGE_SCAN_LIMIT combinations are examined, in a fixed order.
    """
    plan_only = sorted(set(selected["covered_by_candidate_only"]) - {order_id})
    fefo_only = sorted(selected["covered_by_same_input_fefo_only"])
    if not all(isinstance(ship_by.get(i), str) and i in demand for i in (*plan_only, *fefo_only)):
        return
    need = Counter()
    for oid in selected["recovered_order_ids"]:
        need.update(demand[oid])
    scanned = 0
    for size in EXCHANGE_SIZES:
        for added in combinations(fefo_only, size):
            for removed in combinations(plan_only, size):
                scanned += 1
                if scanned > EXCHANGE_SCAN_LIMIT:
                    return
                if not _dates_never_fewer(added, removed, ship_by):
                    continue
                skus = {sku for oid in (*added, *removed) for sku in demand[oid]}
                if any(need[sku] - sum(demand[r].get(sku, 0) for r in removed)
                       + sum(demand[a].get(sku, 0) for a in added) > supply.get(sku, 0) for sku in skus):
                    continue
                yield removed, added


def exchange_operator_receipt(prepared, order_id, proposal, ship_by, selected):
    """Replace `selected` by an exact one- or two-order swap only when it is strictly better on risk.

    Only for an individual confirmed receipt lot. A swap gives back plan-only orders for the same number
    of FEFO-only orders; the target and all extra orders are allocated together by the native deadline
    allocator on the stock left after the exact protected lines. It wins only if both simulations are
    intact and describe the same context, the total and target are unchanged, the plan holds exactly the
    intended orders, the FEFO-only losses shrink to a proper subset, no ship date ends with fewer
    recovered orders and the units at risk are strictly lower. Among winners: fewest FEFO-only losses,
    then lowest risk, then restored ids, then removed ids. At most EXCHANGE_LIMIT swaps are considered.

    The first EXCHANGE_LIMIT candidates are ranked with the prepared recovery's exact-set screen (same
    residual and allocator, no verification); the full simulation then runs in ranking order and the
    first one that passes every guard is returned. A full simulation that disagrees with its screen
    raises instead of choosing silently.
    """
    if (not _intact(selected, order_id) or not isinstance(ship_by, dict)
            or proposal.get("kind") != "confirmed_receipt" or not isinstance(proposal.get("lot"), dict)
            or getattr(prepared, "supports_receipt_exchange", False) is not True):
        return selected
    supply, demand = prepared.exchange_capacity(proposal)
    kept = set(selected["recovered_order_ids"]) - {order_id}
    lost = set(selected["covered_by_same_input_fefo_only"])
    total, risk_now = selected["after"]["complete_orders"], selected["after"]["remaining_at_risk"]
    recovered_now = set(selected["recovered_order_ids"])
    candidates = list(islice(exchange_candidates(selected, order_id, ship_by, supply, demand), EXCHANGE_LIMIT))
    if not candidates:
        return selected
    screen_factory = getattr(prepared, "exchange_screen", None)
    screen = screen_factory(order_id, proposal) if callable(screen_factory) else None
    full = {}

    # Phase 1: rank the same candidates as before by values that equal the full simulation's.
    ranked = []
    for removed, added in candidates:
        extras = frozenset((kept - set(removed)) | set(added))
        if screen is None:  # no screen available: the full simulation is the screen
            trial = full[extras] = prepared.simulate(order_id=order_id, proposal=proposal, exchange_order_ids=extras)
            if not _intact(trial, order_id):
                continue
            values = (frozenset(trial["recovered_order_ids"]), trial["after"]["complete_orders"],
                      trial["after"]["remaining_at_risk"], frozenset(trial["covered_by_same_input_fefo_only"]))
        else:
            # Removed orders are plan-only and added ones FEFO-only, so FEFO keeps losing the rest.
            values = screen(extras) + (frozenset(lost - set(added)),)
        accepted, count, risk, remaining_lost = values
        if (accepted != extras | {order_id} or count != total or not remaining_lost < lost or risk >= risk_now
                or not _never_fewer_by_date(set(accepted), recovered_now, ship_by)):
            continue
        ranked.append(((len(remaining_lost), risk, added, removed), extras, values))
    ranked.sort(key=lambda item: item[0])

    # Phase 2: the full simulation, with every original guard, decides in ranking order.
    for _, extras, values in ranked:
        trial = full.get(extras) or prepared.simulate(order_id=order_id, proposal=proposal, exchange_order_ids=extras)
        if not _intact(trial, order_id) or any(trial.get(key) != selected.get(key) for key in _SAME_CONTEXT):
            continue
        observed = (frozenset(trial["recovered_order_ids"]), trial["after"]["complete_orders"],
                    trial["after"]["remaining_at_risk"], frozenset(trial["covered_by_same_input_fefo_only"]))
        if observed != values:
            raise RuntimeError("The exchange screen disagreed with the full simulation for the same order set")
        if (
            trial["after"]["complete_orders"] == total
            and set(trial["recovered_order_ids"]) == extras | {order_id}
            and set(trial["covered_by_same_input_fefo_only"]) < lost
            and _never_fewer_by_date(set(trial["recovered_order_ids"]), recovered_now, ship_by)
            and trial["after"]["remaining_at_risk"] < risk_now
        ):
            return trial
    return selected


def frontier_operator_receipt(prepared, order_id, proposal, ship_by, selected):
    """Replace `selected` by the frontier plan only when the native exact-set simulation passes every guard.

    Guards: intact and same context, same total, the plan holds exactly the proposed orders and every
    order shared with FEFO, the FEFO-only losses shrink to a proper subset, no ship date ends with fewer
    recovered orders and the units at risk are strictly lower. Proposals come from
    rushproof.receipt_frontier in ranking order; at most FRONTIER_REPLAYS are simulated.
    """
    if (not _intact(selected, order_id) or not isinstance(ship_by, dict)
            or proposal.get("kind") != "confirmed_receipt" or not isinstance(proposal.get("lot"), dict)
            or getattr(prepared, "supports_receipt_frontier", False) is not True):
        return selected
    current = set(selected["recovered_order_ids"])
    lost = set(selected["covered_by_same_input_fefo_only"])
    shared = current - set(selected["covered_by_candidate_only"])
    proposals = frontier_proposals(prepared.frontier_inputs(order_id, proposal), selected, order_id, ship_by)
    for extras in proposals[:FRONTIER_REPLAYS]:
        trial = prepared.simulate(order_id=order_id, proposal=proposal, exchange_order_ids=frozenset(extras))
        if (
            _intact(trial, order_id)
            and all(trial.get(key) == selected.get(key) for key in _SAME_CONTEXT)
            and trial["after"]["complete_orders"] == selected["after"]["complete_orders"]
            and set(trial["recovered_order_ids"]) == set(extras) | {order_id}
            and shared <= set(trial["recovered_order_ids"])
            and set(trial["covered_by_same_input_fefo_only"]) < lost
            and _never_fewer_by_date(set(trial["recovered_order_ids"]), current, ship_by)
            and trial["after"]["remaining_at_risk"] < selected["after"]["remaining_at_risk"]
        ):
            return trial
    return selected


def simulate_operator_receipt(prepared, order_id, proposal, ship_by):
    """Current selection: the 996a28c choice, an exact swap, then the frontier refinement."""
    selected = efficiency_operator_receipt(prepared, order_id, proposal, ship_by)
    selected = exchange_operator_receipt(prepared, order_id, proposal, ship_by, selected)
    return frontier_operator_receipt(prepared, order_id, proposal, ship_by, selected)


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
