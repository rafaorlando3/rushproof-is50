"""Build a two-receipt hypothesis bound to the original dispatch comparison."""
from datetime import date
import re

from rushproof.receipt_input import ReceiptInputError, joint_receipt_proposals
from rushproof.triage import json_sha256

KIND = "operator_joint_receipt"
SCHEMA_VERSION = 3
SUPPORTED_SCHEMA_VERSIONS = (1, 2, SCHEMA_VERSION)
LEAD_FIELDS = ("sku", "shipment_id", "purchase_order_id", "supplier_id", "supplier_name", "eta")
_LEAD_KEYS = {*LEAD_FIELDS, "status", "quantity", "shelf_life_verified", "source_proof_sha256"}


def secondary_lead_from_dual(evidence):
    """Reuse the in-transit terms from a previously verified native comparison."""
    secondary = evidence["secondary"]
    return {
        **{key: secondary[key] for key in LEAD_FIELDS},
        "status": "Shipped", "quantity": secondary["announced_quantity"],
        "shelf_life_verified": False, "source_proof_sha256": secondary["proof_sha256"],
    }


def joint_option(reference, lead):
    if not isinstance(lead, dict) or lead.keys() != _LEAD_KEYS:
        return None
    try:
        eta = date.fromisoformat(lead["eta"])
    except (ValueError, TypeError):
        return None
    if (
        eta.isoformat() != lead["eta"] or not reference["as_of"] <= lead["eta"] <= reference["ship_by"]
        or not all(isinstance(lead[key], str) and lead[key].strip() == lead[key] and lead[key] for key in LEAD_FIELDS)
        or not isinstance(lead["source_proof_sha256"], str)
        or not re.fullmatch(r"[a-f0-9]{64}", lead["source_proof_sha256"])
        or lead["status"] != "Shipped" or lead["shelf_life_verified"] is not False
        or type(lead["quantity"]) is not int or lead["quantity"] < 1
    ):
        return None
    fit = reference["scenario"].get("ingredient_fit")
    if not fit:
        return None
    shortages = {row["sku"]: row["shortfall_units"] for row in fit["ingredients"]}
    if {reference["sku"], lead["sku"]} <= shortages.keys():
        return dict(lead)
    return None


def build_joint_receipt(prepared, reference, lead, inputs, *, schema_version=SCHEMA_VERSION):
    if type(schema_version) is not int or schema_version not in SUPPORTED_SCHEMA_VERSIONS:
        raise ValueError("Unsupported editable joint receipt version")
    scenario = reference["scenario"]
    simulation = scenario["simulation"]
    if joint_option(reference, lead) is None:
        raise ReceiptInputError("These shipment terms are unavailable for the reference simulation.")
    original, revised, secondary = joint_receipt_proposals(reference, lead, scenario["inputs"], inputs)
    if simulation["proposal"] != original:
        raise ReceiptInputError("The original shipment differs from its reference simulation.")
    result = prepared.joint_receipt_for(
        reference["order_id"], reference=original, revised=revised, secondary=secondary,
        expected_fefo=simulation["same_input_fefo"], include_window=schema_version >= 2,
        include_expiry_recovery=schema_version >= 3,
    )
    if len(result["cohort_order_ids"]) != scenario["ingredient_fit"]["cohort_order_count"]:
        raise RuntimeError("The joint receipt changed the reference cohort")
    record = {
        "schema_version": schema_version, "kind": KIND, "mode": "hypothetical",
        "reference": reference, "secondary_lead": lead,
        "inputs": inputs, "result": result,
    }
    return {**record, "receipt_sha256": json_sha256(record)}
