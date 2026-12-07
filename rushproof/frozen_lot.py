"""Reconstruct the REST lot check from a matching frozen native stock snapshot."""

from datetime import date, timedelta


_NATIVE_MIN_SHELF_LIFE_DAYS = 21


def _date(value):
    if not isinstance(value, str):
        raise ValueError("Expected an ISO date")
    result = date.fromisoformat(value)
    if result.isoformat() != value:
        raise ValueError("Expected a canonical ISO date")
    return result


def frozen_lot_check(snapshot, query):
    """Return one comparable physical lot result, or None for unsupported input."""
    if not isinstance(snapshot, dict) or not isinstance(query, dict):
        return None
    source = snapshot.get("source")
    if (
        not isinstance(source, dict) or source.get("mode") != "sco_native"
        or source.get("sco_connected") is not True or source.get("include_confirmed_future_lots") is not False
        or type(snapshot.get("min_shelf_life_days")) is not int or snapshot["min_shelf_life_days"] != _NATIVE_MIN_SHELF_LIFE_DAYS
        or query.keys() != {"sku", "warehouse", "as_of"}
        or not all(isinstance(query[key], str) and query[key].strip() for key in query)
        or source.get("warehouse_filter") != query["warehouse"]
        or not isinstance(snapshot.get("lots"), list)
    ):
        return None
    storage_dates = source.get("native_lot_storage_dates")
    if not isinstance(storage_dates, dict):
        return None
    try:
        as_of = _date(query["as_of"])
        if as_of < _date(snapshot["as_of"]):
            return None
        cutoff = as_of + timedelta(days=_NATIVE_MIN_SHELF_LIFE_DAYS)
        first_lot = None
        for lot in snapshot["lots"]:
            if lot["sku"] != query["sku"]:
                continue
            lot_id = lot["id"]
            if not isinstance(lot_id, str) or not lot_id or type(lot["quantity"]) is not int or lot["quantity"] <= 0:
                return None
            stored_on = storage_dates[lot_id]
            expires = _date(lot["expires_on"])
            if (stored_on is None or _date(stored_on) <= as_of) and expires > cutoff:
                key = (expires, lot_id)
                if first_lot is None or key < first_lot[0]:
                    first_lot = (key, lot["quantity"])
    except (KeyError, TypeError, ValueError, OverflowError):
        return None

    result = {**query, "ship_by": query["as_of"], "cutoff_exclusive": cutoff.isoformat()}
    if first_lot is None:
        return {**result, "status": "no_eligible_lot", "lot_id": None, "expires_on": None, "quantity": None}
    (expires, lot_id), quantity = first_lot
    return {**result, "status": "eligible", "lot_id": lot_id, "expires_on": expires.isoformat(), "quantity": quantity}
