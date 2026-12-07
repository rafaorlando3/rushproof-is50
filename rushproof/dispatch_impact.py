"""Read-only dispatch-date projection for a verified recovery alternative."""
from datetime import date


def _order_ids(ids, orders=None):
    if not isinstance(ids, list) or any(not isinstance(order_id, str) for order_id in ids):
        raise ValueError("Order groups must contain order IDs")
    unique = set(ids)
    if len(unique) != len(ids) or (orders is not None and not unique <= orders.keys()):
        raise ValueError("Order groups contain duplicate or unknown orders")
    return unique


def _dispatch_rows(ids, orders):
    rows = []
    for order_id in ids:
        ship_by = orders[order_id]
        if date.fromisoformat(ship_by).isoformat() != ship_by:
            raise ValueError("Dispatch date must use YYYY-MM-DD")
        rows.append({"order_id": order_id, "ship_by": ship_by})
    return sorted(rows, key=lambda row: (row["ship_by"], row["order_id"]))


def build_dispatch_impact(snapshot, simulation, *, scenario_id="coverage_repair"):
    """Project the two exclusive groups using dispatch dates from the same snapshot."""
    try:
        if (
            simulation["mode"] != "simulation"
            or simulation["status"] != "recoverable"
            or simulation["violations"] != []
            or simulation["displaced_order_ids"] != []
        ):
            return None
        source_orders = snapshot["orders"]
        orders = {row["id"]: row["ship_by"] for row in source_orders}
        if len(orders) != len(source_orders):
            return None

        alternative = _order_ids(simulation["covered_by_candidate_only"], orders)
        fefo = _order_ids(simulation["covered_by_same_input_fefo_only"], orders)
        protected = _order_ids(simulation["protected_order_ids"], orders)
        plan = simulation["after"]
        reference = simulation["same_input_fefo"]
        plan_total, reference_total = plan["complete_orders"], reference["complete_orders"]
        target = simulation["order_id"]
        if (
            alternative & fefo
            or protected & (alternative | fefo)
            or type(plan_total) is not int
            or type(reference_total) is not int
            or plan_total < len(protected) + len(alternative)
            or reference_total < len(protected) + len(fefo)
            or len(alternative) - len(fefo) != plan_total - reference_total
            or target not in orders
            or target in fefo
            or plan["target_complete"] is not True
            or type(reference["target_complete"]) is not bool
            or (target in alternative) == reference["target_complete"]
        ):
            return None
        return {
            "scenario_id": scenario_id,
            "alternative_only": _dispatch_rows(alternative, orders),
            "fefo_only": _dispatch_rows(fefo, orders),
            "protected_count": len(protected),
        }
    except (KeyError, TypeError, ValueError):
        # An incomplete projection leaves the existing simulation and its receipt available.
        return None


def _matching_rows(rows, expected_ids):
    if not isinstance(rows, list):
        return False
    keys = []
    for row in rows:
        if not isinstance(row, dict) or row.keys() != {"order_id", "ship_by"}:
            return False
        order_id, due = row["order_id"], row["ship_by"]
        if not isinstance(order_id, str) or not isinstance(due, str) or date.fromisoformat(due).isoformat() != due:
            return False
        keys.append((due, order_id))
    ids = {order_id for _, order_id in keys}
    return len(ids) == len(keys) and ids == expected_ids and keys == sorted(keys)


def valid_dispatch_impact(impact, simulation, *, scenario_id):
    """Check structure and group membership. Replay verifies dates from the snapshot."""
    try:
        if (
            not isinstance(impact, dict)
            or impact.keys() != {"scenario_id", "alternative_only", "fefo_only", "protected_count"}
            or impact["scenario_id"] != scenario_id
            or simulation["mode"] != "simulation" or simulation["status"] != "recoverable"
            or simulation["violations"] != [] or simulation["displaced_order_ids"] != []
        ):
            return False
        alternative = _order_ids(simulation["covered_by_candidate_only"])
        fefo = _order_ids(simulation["covered_by_same_input_fefo_only"])
        protected = _order_ids(simulation["protected_order_ids"])
        return (
            not (alternative & fefo or protected & (alternative | fefo))
            and type(impact["protected_count"]) is int and impact["protected_count"] == len(protected)
            and _matching_rows(impact["alternative_only"], alternative)
            and _matching_rows(impact["fefo_only"], fefo)
        )
    except (KeyError, TypeError, ValueError):
        return False
