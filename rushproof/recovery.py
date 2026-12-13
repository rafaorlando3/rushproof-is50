"""Rehearse one dispatch intervention against evidence from a dated snapshot."""
from collections import Counter
from copy import deepcopy
from datetime import date
from functools import cached_property

from rushproof import baseline
from rushproof.cohort_witness import find_cohort_witness
from rushproof.dispatch_constraint import find_dispatch_constraint
from rushproof.dispatch_expiry_boundary import replay_dispatch_boundary, replay_partial_receipt
from rushproof.dispatch_replenishment import find_dispatch_replenishment
from rushproof.ingredient_fit import build_ingredient_fit
from rushproof.joint_window import find_later_second_expiry, find_second_lot_window
from rushproof.recovery_coverage import eligible_capacity_priority, scarcity_priority
from rushproof.recovery_verify import verify
from rushproof.report import plan_summary, validate_snapshot
from rushproof.supplier_gate import rank_shipments
from rushproof.triage import json_sha256


GUARDED_CAPACITY = "guarded_eligible_capacity"


def residual_snapshot(snapshot, allocations, order_ids):
    reserved = Counter()
    for line in allocations:
        reserved[line["lot_id"]] += line["quantity"]
    return {
        **snapshot,
        "orders": [order for order in snapshot["orders"] if order["id"] in order_ids],
        "lots": [
            {**lot, "quantity": lot["quantity"] - reserved[lot["id"]]}
            for lot in snapshot["lots"] if lot["quantity"] > reserved[lot["id"]]
        ],
    }


def _proposal_snapshot(snapshot, proposal, lot_ids, skus):
    if proposal == {"kind": "reallocate"}:
        return snapshot
    fields = {"id", "sku", "quantity", "available_on", "expires_on"}
    if (
        not isinstance(proposal, dict)
        or set(proposal) != {"kind", "evidence_ref", "lot"}
        or proposal["kind"] != "confirmed_receipt"
        or not isinstance(proposal["evidence_ref"], str)
        or not proposal["evidence_ref"].strip()
        or not isinstance(proposal["lot"], dict)
        or set(proposal["lot"]) != fields
    ):
        raise ValueError("Expected a reallocation or a documented hypothetical receipt")
    lot = proposal["lot"]
    if lot["id"] in lot_ids:
        raise ValueError("The receipt would duplicate a lot already in the snapshot")
    if lot["sku"] not in skus:
        raise ValueError("The receipt SKU is not used by an order in this snapshot")
    updated = {**snapshot, "lots": [*snapshot["lots"], lot]}
    validate_snapshot(updated)
    if date.fromisoformat(lot["available_on"]) < date.fromisoformat(snapshot["as_of"]):
        raise ValueError("A simulated receipt cannot be recorded before the snapshot")
    if date.fromisoformat(lot["expires_on"]) <= date.fromisoformat(lot["available_on"]):
        raise ValueError("A receipt lot must expire after it becomes available")
    return updated


def _view(summary, target):
    return {
        "complete_orders": summary["complete_orders"],
        "remaining_at_risk": summary["remaining_at_risk"],
        "target_complete": target in summary["accepted_order_ids"],
    }


class PreparedRecovery:
    """Reuse the validated reference plan across independent what-if runs.

    Passing None for protected_order_ids protects every complete order.
    Each call starts with the same original stock and returns its own receipt.
    """

    supports_receipt_efficiency = True
    supports_receipt_exchange = True
    supports_receipt_frontier = True

    def __init__(self, snapshot, *, priority_sku=None, protected_order_ids=()):
        self._snapshot = deepcopy(snapshot)
        self._orders, self._lots, _, _, _, _ = validate_snapshot(self._snapshot)
        self._skus = {sku for order in self._orders.values() for sku in order["demand"]}
        protected = set(protected_order_ids) if protected_order_ids is not None else None
        if protected is not None and protected - self._orders.keys():
            raise ValueError("A protected order is missing from the snapshot")

        self._priority_sku = priority_sku
        self._reference = baseline.allocate(self._snapshot, priority_sku=priority_sku)
        self._before = plan_summary(self._snapshot, self._reference)
        self._covered = set(self._before["accepted_order_ids"])
        self._protected = self._covered if protected is None else protected
        if self._protected - self._covered:
            raise ValueError("A protected order has no verified reference allocation")
        self._protected_ids = tuple(sorted(self._protected))
        self._protected_lines = [line for line in self._reference if line["order_id"] in self._protected]
        self._unlocked = self._orders.keys() - self._protected
        self._snapshot_sha256 = json_sha256({key: value for key, value in self._snapshot.items() if key != "source"})
        self._reference_sha256 = json_sha256(self._reference)

    @property
    def snapshot_sha256(self):
        return self._snapshot_sha256

    @property
    def priority_sku(self):
        return self._priority_sku

    @property
    def protected_order_ids(self):
        return self._protected_ids

    @property
    def supports_guarded_capacity(self):
        """Whether every reference reservation is fixed for this simulation."""
        return self._protected == self._covered

    def _compare(self, snapshot):
        comparator_plan = self._protected_lines + baseline.allocate(
            residual_snapshot(snapshot, self._protected_lines, self._unlocked), priority_sku=self._priority_sku,
        )
        return plan_summary(snapshot, comparator_plan)

    @cached_property
    def _no_receipt_comparator(self):
        return self._compare(self._snapshot)

    def dispatch_constraint_for(self, order_id, proposal, expected_fefo):
        """Prove a shortage for the target together with earlier FEFO promises."""
        constraint, _ = self.dispatch_details_for(order_id, proposal, expected_fefo)
        return constraint

    def _dispatch_inputs(self, order_id, proposal, expected_fefo):
        updated = _proposal_snapshot(self._snapshot, proposal, self._lots, self._skus)
        comparison = self._compare(updated)
        if _view(comparison, order_id) != expected_fefo:
            return None
        ship_by = self._orders[order_id]["ship_by"]
        earlier = {
            candidate for candidate in comparison["accepted_order_ids"]
            if candidate not in self._protected and self._orders[candidate]["ship_by"] < ship_by
        }
        return updated, earlier | {order_id}, ship_by

    def operator_diagnostics_for(self, order_id, proposal, expected_fefo, *, scenario_id):
        """Rebuild one protected cohort for both editable stock checks."""
        inputs = self._dispatch_inputs(order_id, proposal, expected_fefo)
        if inputs is None:
            return None, None
        updated, required, _ = inputs
        remaining = residual_snapshot(updated, self._protected_lines, required)
        constraint = find_dispatch_constraint(remaining, required)
        fit = build_ingredient_fit(remaining, scenario_id=scenario_id, protected_count=len(self._protected_ids))
        return constraint, fit

    def joint_receipt_for(
        self, order_id, *, reference, revised, secondary, expected_fefo, include_window=False, include_expiry_recovery=False,
    ):
        """Test revised lots against the fixed deadlines from the reference receipt."""
        inputs = self._dispatch_inputs(order_id, reference, expected_fefo)
        if inputs is None:
            raise ValueError("The reference receipt does not match its FEFO comparison")
        _, required, _ = inputs
        updated = _proposal_snapshot(self._snapshot, revised, self._lots, self._skus)
        updated = _proposal_snapshot(updated, secondary, self._lots.keys() | {revised["lot"]["id"]}, self._skus)
        residual = residual_snapshot(updated, self._protected_lines, required)
        allocation = find_cohort_witness(residual)
        shortages = None
        if allocation is None:
            shortage_report = build_ingredient_fit(
                residual, scenario_id="operator_joint_receipt", protected_count=len(self._protected_ids),
            )
            if shortage_report is None:
                raise RuntimeError("The two receipt calculations disagree")
            shortages = shortage_report["ingredients"]
        else:
            full_plan = self._protected_lines + allocation
            summary = plan_summary(updated, full_plan)
            if (
                set(summary["accepted_order_ids"]) != required | self._protected
                or verify(updated, self._reference, full_plan, self._protected_ids)
            ):
                raise RuntimeError("The joint receipt allocation did not pass reconciliation")
        result = {
            "cohort_order_ids": sorted(required), "protected_count": len(self._protected_ids),
            "protected_plan_sha256": json_sha256(self._protected_lines),
            "status": "cohort_complete" if allocation is not None else "cohort_shortage",
            "allocation": allocation, "shortages": shortages,
        }
        if include_window:
            result["secondary_date_limits"] = (
                find_second_lot_window(residual, secondary["lot"]["id"]) if allocation is not None else None
            )
        if include_expiry_recovery:
            result["secondary_expiry_recovery"] = None
            if shortages and {row["sku"] for row in shortages} == {secondary["lot"]["sku"]}:
                result["secondary_expiry_recovery"] = find_later_second_expiry(residual, secondary["lot"]["id"])
        return result

    def dispatch_details_for(self, order_id, proposal, expected_fefo, *, pending=None, warehouse=None):
        inputs = self._dispatch_inputs(order_id, proposal, expected_fefo)
        if inputs is None:
            return None, None
        updated, required, ship_by = inputs
        remaining = residual_snapshot(updated, self._protected_lines, required)
        constraint = find_dispatch_constraint(remaining, required)
        if constraint is None or pending is None or warehouse is None:
            return constraint, None
        sku = constraint["sku"]
        try:
            candidates = rank_shipments(
                pending.get(sku, []), sku=sku, ship_by=ship_by,
                as_of=self._snapshot["as_of"], warehouse_id=warehouse,
            )
            replenishment = find_dispatch_replenishment(
                updated, self._reference, self._protected, required, constraint, candidates,
                primary_proposal=proposal, priority_sku=self._priority_sku,
            )
        except (KeyError, TypeError, ValueError, OverflowError, RuntimeError):
            return constraint, None
        return constraint, replenishment

    def dispatch_boundary_for(self, order_id, proposal, expected_fefo, secondary):
        return self._replay_dispatch_for(replay_dispatch_boundary, order_id, proposal, expected_fefo, secondary)

    def dispatch_partial_receipt_for(self, order_id, proposal, expected_fefo, secondary):
        return self._replay_dispatch_for(replay_partial_receipt, order_id, proposal, expected_fefo, secondary)

    def _replay_dispatch_for(self, replay, order_id, proposal, expected_fefo, secondary):
        inputs = self._dispatch_inputs(order_id, proposal, expected_fefo)
        if inputs is None:
            return None
        updated, required, _ = inputs
        return replay(
            updated, self._reference, self._protected, required, secondary,
            order_id=order_id, priority_sku=self._priority_sku,
        )

    def _guarded_capacity(self, snapshot, fixed_lines, remaining, current):
        priority = eligible_capacity_priority(remaining)
        trial = fixed_lines + baseline.allocate(remaining, order_priority=priority)
        if verify(snapshot, self._reference, trial, self._protected_ids):
            return None
        alternative = plan_summary(snapshot, trial)
        better_count = alternative["complete_orders"] - current["complete_orders"]
        less_risk = current["remaining_at_risk"] - alternative["remaining_at_risk"]
        if better_count < 0 or less_risk < 0 or (better_count == 0 and less_risk == 0):
            return None
        return alternative

    def exchange_capacity(self, proposal):
        """Units per SKU left after the exact protected lines, with the proposal, and every order's demand."""
        updated = _proposal_snapshot(self._snapshot, proposal, self._lots, self._skus)
        supply = Counter()
        for lot in residual_snapshot(updated, self._protected_lines, set())["lots"]:
            supply[lot["sku"]] += lot["quantity"]
        return supply, {order["id"]: dict(order["demand"]) for order in self._snapshot["orders"]}

    def frontier_inputs(self, order_id, proposal):
        """Per-request stock left after the exact protected lines, with the receipt, for the frontier model."""
        if order_id not in self._orders:
            raise ValueError("The target order is missing from the snapshot")
        if self._protected != self._covered:
            return None  # partial protection: the frontier model does not apply
        updated = _proposal_snapshot(self._snapshot, proposal, self._lots, self._skus)
        required = (self._covered | {order_id}) - self._protected
        base = residual_snapshot(updated, self._protected_lines, ())
        return {
            "lots": base["lots"],
            "orders": {order["id"]: order for order in updated["orders"]},
            "free": self._unlocked - required,
            "days": updated["min_shelf_life_days"],
            "as_of": updated["as_of"],
            "risk_through": updated["risk_through"],
        }

    def exchange_screen(self, order_id, proposal):
        """Per-request evaluator of exact order sets, without verification or comparator.

        Builds the same residual and calls the same allocator as simulate(exchange_order_ids=...), so the
        accepted orders, the complete-order count and the units at risk equal what the full simulation
        reports for that set. The residual after the exact protected lines is computed once per call and
        is never shared between requests. Callers must still run the full simulation for any result.
        """
        if order_id not in self._orders:
            raise ValueError("The target order is missing from the snapshot")
        # The screen counts only newly recovered orders. With partial protection the
        # residual also contains previously covered orders. Use the full search there.
        if self._protected != self._covered:
            return None
        updated = _proposal_snapshot(self._snapshot, proposal, self._lots, self._skus)
        required = (self._covered | {order_id}) - self._protected
        free = self._unlocked - required
        base = residual_snapshot(updated, self._protected_lines, ())
        _, lots, _, stock_dates, as_of, risk_through = validate_snapshot(updated)
        risk_lots = {key for key, (_, expiry) in stock_dates.items() if as_of <= expiry <= risk_through}
        usage = Counter()
        for line in self._protected_lines:
            usage[line["lot_id"]] += line["quantity"]
        base_risk = sum(lots[key]["quantity"] - usage[key] for key in risk_lots)
        protected_orders = frozenset(line["order_id"] for line in self._protected_lines)
        orders = updated["orders"]
        priority_sku = self._priority_sku

        def evaluate(exchange_order_ids):
            if not isinstance(exchange_order_ids, frozenset) or not exchange_order_ids <= free:
                raise ValueError("The exact order set must use unreserved orders other than the target")
            ids = required | exchange_order_ids
            lines = baseline.allocate({**base, "orders": [o for o in orders if o["id"] in ids]},
                                      priority_sku=priority_sku)
            accepted = frozenset(line["order_id"] for line in lines)
            risk = base_risk - sum(line["quantity"] for line in lines if line["lot_id"] in risk_lots)
            return accepted, len(protected_orders | accepted), risk

        return evaluate

    def simulate(self, *, order_id, proposal, alternate_coverage=False, guarded_capacity=False,
                 receipt_efficiency=False, exchange_order_ids=None):
        if receipt_efficiency and (alternate_coverage or guarded_capacity
                                   or not isinstance((proposal.get("lot") or {}).get("sku"), str)):
            raise ValueError("Receipt efficiency ordering needs a single receipt lot and no other strategy")
        if exchange_order_ids is not None and (alternate_coverage or guarded_capacity or receipt_efficiency
                                               or not isinstance(exchange_order_ids, frozenset)):
            raise ValueError("An exact order set needs a frozenset and no other strategy")
        if order_id not in self._orders:
            raise ValueError("The target order is missing from the snapshot")
        if guarded_capacity and not self.supports_guarded_capacity:
            raise ValueError("The guarded allocation must preserve all reference orders")
        orders = self._orders
        priority_sku = self._priority_sku
        reference, before, covered = self._reference, self._before, self._covered
        protected, protected_lines, unlocked = self._protected, self._protected_lines, self._unlocked
        updated = _proposal_snapshot(self._snapshot, proposal, self._lots, self._skus)
        comparator = self._no_receipt_comparator if updated is self._snapshot else self._compare(updated)

        # Account for all prior coverage before spending any remaining stock.
        # The exact protected lines stay reserved throughout both calculations.
        required = (covered | {order_id}) - protected
        candidate_plan = protected_lines + baseline.allocate(
            residual_snapshot(updated, protected_lines, required), priority_sku=priority_sku,
        )
        fixed_lines = candidate_plan
        candidate_ids = {line["order_id"] for line in fixed_lines}
        remaining = residual_snapshot(updated, fixed_lines, unlocked - required)
        if exchange_order_ids is not None:
            # Exact set: the target and every extra order allocated together, in the native canonical
            # deadline order, on the stock left after the exact protected lines.
            if not exchange_order_ids <= unlocked - required:
                raise ValueError("The exact order set must use unreserved orders other than the target")
            exact = residual_snapshot(updated, protected_lines, required | exchange_order_ids)
            candidate_plan = protected_lines + baseline.allocate(exact, priority_sku=priority_sku)
        elif receipt_efficiency:
            # After the target: fewest units of the received SKU, then earliest ship date, then the
            # largest BOM as a proxy, then the id. The selector compares actual at-risk balances.
            sku = proposal["lot"]["sku"]
            priority = {
                order["id"]: (order["demand"].get(sku, 0), order["ship_by"], -sum(order["demand"].values()), order["id"])
                for order in remaining["orders"]
            }
            candidate_plan = fixed_lines + baseline.allocate(remaining, order_priority=priority)
        elif alternate_coverage:
            # Weight scarcity on the unlocked pool before reserving the target.
            priority = scarcity_priority(residual_snapshot(updated, protected_lines, unlocked - required))
            candidate_plan = fixed_lines + baseline.allocate(remaining, order_priority=priority)
        else:
            candidate_plan = fixed_lines + baseline.allocate(remaining, priority_sku=priority_sku)
        violations = verify(updated, reference, candidate_plan, self._protected_ids)
        candidate = before if violations else plan_summary(updated, candidate_plan)
        lost = covered - candidate_ids
        if violations:
            reason = "The proposed allocation did not pass independent verification."
        elif order_id in covered:
            reason = "The selected order already has a complete allocation."
        elif order_id not in candidate_ids:
            incoming = proposal.get("lot")
            if incoming and incoming["available_on"] > orders[order_id]["ship_by"]:
                reason = "The simulated receipt arrives after dispatch, and no safe allocation was found."
            else:
                reason = "The basket cannot be completed with eligible stock while keeping prior commitments."
        elif lost:
            reason = "The intervention would leave a previously covered order incomplete."
        elif candidate["complete_orders"] < comparator["complete_orders"]:
            reason = "The intervention would cover fewer orders than FEFO with the same inputs."
        else:
            reason = None

        accepted_alternative = None
        if guarded_capacity and reason is None and proposal["kind"] == "confirmed_receipt":
            accepted_alternative = self._guarded_capacity(updated, fixed_lines, remaining, candidate)
        outcome = before if reason else accepted_alternative or candidate
        after = _view(outcome, order_id)
        reference_view = _view(comparator, order_id)
        compared_ids = set(comparator["accepted_order_ids"])
        result_ids = set(outcome["accepted_order_ids"])
        gain_from_proposal = comparator["complete_orders"] - before["complete_orders"]
        result = {
            "schema_version": 1,
            "mode": "simulation",
            "status": "blocked" if reason else "recoverable",
            "order_id": order_id,
            "proposal_kind": proposal["kind"],
            "reason": reason or "The basket can be completed in simulation while preserving prior coverage.",
            "before": _view(before, order_id),
            "after": after,
            "same_input_fefo": reference_view,
            "coverage_change_from_scenario": gain_from_proposal,
            "coverage_change_vs_same_input_fefo": after["complete_orders"] - reference_view["complete_orders"] if not reason else None,
            "covered_by_same_input_fefo_only": sorted(compared_ids - result_ids) if not reason else [],
            "covered_by_candidate_only": sorted(result_ids - compared_ids) if not reason else [],
            "recovered_order_ids": sorted(result_ids - covered),
            "displaced_order_ids": sorted(covered - result_ids),
            "would_displace_order_ids": sorted(lost) if reason else [],
            "protected_order_ids": list(self._protected_ids),
            "violations": violations,
            "snapshot_sha256": self._snapshot_sha256,
            "proposal": deepcopy(proposal),
            "reference_plan_sha256": self._reference_sha256,
            "result_plan_sha256": self._reference_sha256 if reason else json_sha256(outcome["allocations"]),
        }
        if accepted_alternative is not None:
            result["allocation_strategy"] = GUARDED_CAPACITY
        return {**result, "simulation_sha256": json_sha256(result)}


def simulate(snapshot, *, order_id, proposal, priority_sku=None, protected_order_ids=(), alternate_coverage=False,
             guarded_capacity=False):
    """Compare one read-only intervention with FEFO under the same constraints."""
    prepared = PreparedRecovery(snapshot, priority_sku=priority_sku, protected_order_ids=tuple(protected_order_ids))
    return prepared.simulate(order_id=order_id, proposal=proposal, alternate_coverage=alternate_coverage,
                             guarded_capacity=guarded_capacity)
