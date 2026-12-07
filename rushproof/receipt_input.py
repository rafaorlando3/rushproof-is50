"""Build a hypothetical receipt proposal from an operator report."""
from __future__ import annotations

from datetime import date
from typing import Any, Mapping

OPERATOR_RECEIPT_ID = "operator_receipt"

_INPUT_KEYS = frozenset({"quantity", "arrival", "expiry"})
_LEAD_KEYS = ("shipment_id", "purchase_order_id", "quantity", "shelf_life_verified")


class ReceiptInputError(ValueError):
    """Unusable native context or operator input."""


def _text(value: Any, name: str) -> str:
    if not isinstance(value, str) or not value or value != value.strip():
        raise ReceiptInputError(f"{name} must be a non-empty trimmed string")
    return value


def _int(value: Any, name: str) -> int:
    if type(value) is not int:
        raise ReceiptInputError(f"{name.capitalize()} must be a whole number.")
    return value


def _date(value: Any, name: str) -> date:
    if not isinstance(value, str):
        raise ReceiptInputError(f"{name} must be an ISO date string")
    try:
        parsed = date.fromisoformat(value)
    except ValueError as exc:
        raise ReceiptInputError(f"{name} must be a valid YYYY-MM-DD date") from exc
    if parsed.isoformat() != value:
        raise ReceiptInputError(f"{name} must be canonical YYYY-MM-DD")
    return parsed


def operator_receipt_proposal(
    context: Mapping[str, Any], inputs: Mapping[str, Any]
) -> dict[str, Any]:
    """Return a common recovery proposal without changing the inputs."""
    if not isinstance(context, Mapping):
        raise ReceiptInputError("context must be a mapping")
    if not isinstance(inputs, dict) or set(inputs) != _INPUT_KEYS:
        raise ReceiptInputError(f"inputs must be a dict with exactly {sorted(_INPUT_KEYS)}")

    as_of = _date(context.get("as_of"), "context.as_of")
    sku = _text(context.get("sku"), "context.sku")
    order_id = _text(context.get("order_id"), "context.order_id")

    lead = context.get("native_lead")
    if not isinstance(lead, Mapping) or any(k not in lead for k in _LEAD_KEYS):
        raise ReceiptInputError("context.native_lead is missing required keys")
    shipment_id = _text(lead["shipment_id"], "native_lead.shipment_id")
    purchase_order_id = _text(lead["purchase_order_id"], "native_lead.purchase_order_id")
    lead_qty = _int(lead["quantity"], "native_lead.quantity")
    if lead_qty < 0:
        raise ReceiptInputError("native_lead.quantity must be >= 0")
    if lead["shelf_life_verified"] is not False:
        raise ReceiptInputError("The purchase lead must have unverified physical shelf life")

    quantity = _int(inputs["quantity"], "quantity")
    arrival = _date(inputs["arrival"], "arrival")
    expiry = _date(inputs["expiry"], "expiry")
    if not 0 <= quantity <= lead_qty:
        raise ReceiptInputError(f"Enter a quantity from 0 to {lead_qty}.")
    if arrival < as_of:
        raise ReceiptInputError("Enter an arrival on or after the snapshot date.")
    if expiry <= arrival:
        raise ReceiptInputError("Enter an expiry after the arrival.")

    if quantity == 0:
        return {"kind": "reallocate"}
    return {
        "kind": "confirmed_receipt",
        "evidence_ref": f"hypothetical:{shipment_id}:{purchase_order_id}:{OPERATOR_RECEIPT_ID}",
        "lot": {
            "id": f"hypothetical:{order_id}:{OPERATOR_RECEIPT_ID}",
            "sku": sku,
            "quantity": quantity,
            "available_on": arrival.isoformat(),
            "expires_on": expiry.isoformat(),
        },
    }


def joint_receipt_proposals(context, secondary_lead, reference, inputs):
    """Validate two hypothetical lots while keeping the reference dates fixed."""
    if not isinstance(inputs, dict) or inputs.keys() != {"primary_quantity", "secondary"}:
        raise ReceiptInputError("Enter the first quantity and the second receipt.")
    primary = operator_receipt_proposal(context, reference)
    if primary["kind"] != "confirmed_receipt":
        raise ReceiptInputError("The comparison needs a positive first receipt quantity.")
    first_quantity = _int(inputs["primary_quantity"], "first receipt quantity")
    if first_quantity < primary["lot"]["quantity"]:
        raise ReceiptInputError("The first quantity must preserve or increase the reference quantity.")
    revised = operator_receipt_proposal(context, {**reference, "quantity": first_quantity})
    if not isinstance(secondary_lead, Mapping):
        raise ReceiptInputError("A second in-transit shipment is required.")
    sku = _text(secondary_lead.get("sku"), "second shipment ingredient")
    if (
        sku == context["sku"] or secondary_lead.get("status") != "Shipped"
        or secondary_lead.get("shipment_id") == context["native_lead"]["shipment_id"]
    ):
        raise ReceiptInputError("The second shipment must cover a different ingredient.")
    secondary = operator_receipt_proposal(
        {**context, "sku": sku, "native_lead": secondary_lead}, inputs["secondary"],
    )
    if secondary["kind"] != "confirmed_receipt":
        raise ReceiptInputError("Enter at least one unit from the second shipment.")
    secondary["lot"]["id"] += ":second"
    secondary["evidence_ref"] += ":second"
    return primary, revised, secondary
