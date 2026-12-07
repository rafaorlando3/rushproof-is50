"""Package a two-receipt rehearsal without altering its primary receipt."""

from copy import deepcopy
import re

from rushproof.inbound_recovery import CONTEXT_FIELDS, COVERAGE_REPAIR_ID, scenario_proposal
from rushproof.triage import json_sha256

KIND = "dual_receipt_rehearsal"
PRIMARY_FIELDS = (*CONTEXT_FIELDS, "evidence_sha256", "scenario")
_FINGERPRINT = re.compile(r"[a-f0-9]{64}")


def build_dual_receipt(deck):
    """Return the independent download when both receipts support this order."""
    try:
        matches = [entry for entry in deck["scenarios"] if entry["id"] == COVERAGE_REPAIR_ID]
        if len(matches) != 1:
            return None
        scenario = matches[0]
        simulation = scenario["simulation"]
        shortage, secondary = deck["dispatch_constraint"], deck["dispatch_replenishment"]
        if (
            simulation["status"] != "recoverable" or simulation["order_id"] != deck["order_id"]
            or simulation["snapshot_sha256"] != deck["snapshot_sha256"]
            or shortage["scenario_id"] != COVERAGE_REPAIR_ID or secondary["scenario_id"] != COVERAGE_REPAIR_ID
            or simulation["after"]["target_complete"] is not True
            or simulation["violations"] != [] or simulation["displaced_order_ids"] != []
            or deck["native_lead"]["shelf_life_verified"] is not False
            or shortage["sku"] != secondary["sku"] or secondary["shipment_id"] == deck["native_lead"]["shipment_id"]
            or secondary["protected_count"] != len(simulation["protected_order_ids"])
        ):
            return None
        context = {key: deck[key] for key in CONTEXT_FIELDS}
        simulation_body = {key: value for key, value in simulation.items() if key != "simulation_sha256"}
        if (
            json_sha256(context) != deck["evidence_sha256"]
            or json_sha256(simulation_body) != simulation["simulation_sha256"]
            or simulation["proposal"] != scenario_proposal(context, COVERAGE_REPAIR_ID)
            or not _FINGERPRINT.fullmatch(secondary["proof_sha256"])
            or shortage["demand_units"] <= shortage["capacity_upper_bound"]
            or secondary["hypothetical_receipt_units"] != shortage["demand_units"] - shortage["capacity_upper_bound"]
        ):
            return None
        primary = context | {"evidence_sha256": deck["evidence_sha256"], "scenario": scenario}
        body = {"schema_version": 1, "kind": KIND, "primary": primary, "shortage": shortage, "secondary": secondary}
        body = deepcopy(body)
        return {**body, "receipt_sha256": json_sha256(body)}
    except (TypeError, KeyError, ValueError, OverflowError):
        return None
