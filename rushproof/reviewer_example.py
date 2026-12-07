"""Select a reproducible warehouse example from the active SCO catalog."""
import re


_EXAMPLE_PREFIX = "50e1fd5c"
_ORDER_ID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
_SHA256 = re.compile(r"[a-f0-9]{64}")


def _matching_ids(order_ids):
    return [
        order_id for order_id in order_ids
        if isinstance(order_id, str) and order_id.startswith(_EXAMPLE_PREFIX)
    ]


def _verified_gain(full, alternative, order_id, snapshot):
    for scenario in (full, alternative):
        if (
            scenario["order_id"] != order_id
            or scenario["snapshot_sha256"] != snapshot
            or scenario["mode"] != "simulation"
            or scenario["violations"] != []
            or scenario["displaced_order_ids"] != []
            or scenario["proposal"]["kind"] != "confirmed_receipt"
        ):
            return False

    lot = full["proposal"]["lot"]
    protected = full["protected_order_ids"]
    baseline = full["same_input_fefo"]
    after = alternative["after"]
    if (
        full["status"] != "blocked"
        or full["after"] != full["before"]
        or full["before"]["target_complete"] is not False
        or baseline["target_complete"] is not False
        or alternative["status"] != "recoverable"
        or alternative["before"] != full["before"]
        or after["target_complete"] is not True
        or not lot["id"].startswith("hypothetical:")
        or lot != alternative["proposal"]["lot"]
        or not isinstance(protected, list)
        or not protected
        or protected != alternative["protected_order_ids"]
        or baseline != alternative["same_input_fefo"]
    ):
        return False

    complete, fefo_complete = after["complete_orders"], baseline["complete_orders"]
    risk, fefo_risk = after["remaining_at_risk"], baseline["remaining_at_risk"]
    return (
        all(type(value) is int and value >= 0 for value in (complete, fefo_complete, risk, fefo_risk))
        and complete > fefo_complete
        and risk < fefo_risk
    )


def select_reviewer_example(workqueue):
    """Return the held order link only when the exact comparison is available."""
    if workqueue is None:
        return None

    try:
        queue = workqueue["queue"]
        snapshot = queue["snapshot"]["sha256"]
        if not _SHA256.fullmatch(snapshot):
            return None
        ids = _matching_ids(row["order_id"] for row in queue["orders"])
        cases = workqueue["cases"]
        if len(ids) != 1 or _matching_ids(cases) != ids:
            return None

        order_id = ids[0]
        if not _ORDER_ID.fullmatch(order_id):
            return None
        row = next(row for row in queue["orders"] if row["order_id"] == order_id)
        case = cases[order_id]
        supplier = workqueue["suppliers"][order_id]["case"]
        deck = workqueue["inbound_recovery"][order_id]
        if (
            row["supplier_available"] is not True
            or case["supplier_available"] is not True
            or case["id"] != order_id
            or case["certificate"]["order_id"] != order_id
            or supplier["order_id"] != order_id
            or supplier["release_allowed"] is not False
            or deck["order_id"] != order_id
            or deck["snapshot_sha256"] != snapshot
            or deck["native_lead"]["shelf_life_verified"] is not False
        ):
            return None

        relevant = {"full_quantity", "coverage_repair"}
        scenarios = [scenario for scenario in deck["scenarios"] if scenario["id"] in relevant]
        by_id = {scenario["id"]: scenario["simulation"] for scenario in scenarios}
        if len(scenarios) == len(relevant) and by_id.keys() == relevant and _verified_gain(
            by_id["full_quantity"], by_id["coverage_repair"], order_id, snapshot
        ):
            return {"order_id": order_id}
    except (AttributeError, KeyError, TypeError):
        # Older or incomplete catalogs retain the ordinary triage entrance.
        pass
    return None
