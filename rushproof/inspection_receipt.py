"""Local inspection receipt builder and verifier for PART004 lot holds (inspection-v1).

Simulation-only module: constructs and verifies a single-policy, single-portfolio
receipt without mutating warehouse state or claiming physical expiry confirmation.
"""

from __future__ import annotations

from datetime import date
import hashlib
import json
from typing import Any

SCHEMA_VERSION = "inspection-v1"
EXPECTED_PROTECTED_COUNT = 96
VALID_POLICIES = ("strict", "inclusive")
VALID_PORTFOLIOS = ("RushProof", "FEFO")
RECEIPT_KEYS = (
    "schema",
    "simulation",
    "release_allowed",
    "physical_expiry_confirmed",
    "policy",
    "portfolio",
    "lot",
    "receipt",
    "source_sha256",
    "initial",
    "protected_count",
    "partial",
    "greedy",
    "protect",
    "volume",
    "rows",
)


def _is_nonneg_int(value: Any) -> bool:
    return type(value) is int and value >= 0


def _is_pos_int(value: Any) -> bool:
    return type(value) is int and value > 0


def _validate_iso_date(value: Any, field: str) -> str:
    if type(value) is not str or len(value) != 10:
        raise ValueError(f"{field} must be an ISO YYYY-MM-DD string")
    try:
        date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError(f"{field} is not a valid ISO date: {value!r}") from exc
    return value


def _validate_stock_record(record: Any, name: str) -> dict[str, Any]:
    if type(record) is not dict:
        raise ValueError(f"{name} must be a dict")
    for field in ("id", "sku"):
        if type(record.get(field)) is not str or not record[field]:
            raise ValueError(f"{name}.{field} must be a non-empty string")
    if not _is_pos_int(record.get("quantity")):
        raise ValueError(f"{name}.quantity must be a positive int")
    _validate_iso_date(record.get("available_on"), f"{name}.available_on")
    _validate_iso_date(record.get("expires_on"), f"{name}.expires_on")
    return json.loads(json.dumps(record, allow_nan=False))


def _validate_id_list(ids: Any, field: str, valid_ids: set[str]) -> set[str]:
    if type(ids) is not list:
        raise ValueError(f"{field} must be a list of order IDs")
    seen: set[str] = set()
    for oid in ids:
        if type(oid) is not str or not oid:
            raise ValueError(f"{field} contains invalid order ID: {oid!r}")
        if oid in seen:
            raise ValueError(f"{field} contains duplicate order ID: {oid!r}")
        if oid not in valid_ids:
            raise ValueError(f"{field} contains order ID not in rows: {oid!r}")
        seen.add(oid)
    return seen


def _summarize_plan(plan_ids: set[str], protected_sorted: list[str]) -> dict[str, Any]:
    return {
        "complete": len(plan_ids),
        "kept": [pid for pid in protected_sorted if pid in plan_ids],
        "displaced": [pid for pid in protected_sorted if pid not in plan_ids],
    }


def _exact_equal(actual: Any, expected: Any) -> bool:
    if type(actual) is not type(expected):
        return False
    if type(expected) is dict:
        if len(actual) != len(expected) or set(actual.keys()) != set(expected.keys()):
            return False
        return all(_exact_equal(actual[k], expected[k]) for k in expected)
    if type(expected) is list:
        if len(actual) != len(expected):
            return False
        return all(_exact_equal(a, b) for a, b in zip(actual, expected))
    return actual == expected


def build(x: dict[str, Any]) -> dict[str, Any]:
    """Build a strict inspection-v1 receipt for one policy and one portfolio."""
    if type(x) is not dict:
        raise ValueError("x must be a dict")

    policy = x.get("policy")
    if policy not in VALID_POLICIES:
        raise ValueError(f"Unsupported policy {policy!r}; expected one of {VALID_POLICIES}")

    portfolio = x.get("portfolio")
    if portfolio not in VALID_PORTFOLIOS:
        raise ValueError(f"Unsupported portfolio {portfolio!r}; expected one of {VALID_PORTFOLIOS}")

    lot = _validate_stock_record(x.get("lot"), "lot")
    receipt_rec = _validate_stock_record(x.get("receipt"), "receipt")

    rows_raw = x.get("rows")
    if type(rows_raw) is not list or not rows_raw:
        raise ValueError("rows must be a non-empty list")

    row_ids: set[str] = set()
    greedy_ids: set[str] = set()
    prev_key: tuple[str, str] | None = None

    first_short: list[Any] | None = None
    partial_units = 0
    partial_orders = 0
    validated_rows: list[tuple[str, str, int, int, bool]] = []

    for idx, row in enumerate(rows_raw):
        if type(row) is not list or len(row) != 5:
            raise ValueError(f"rows[{idx}] must be a 5-element list")
        oid, ship_by, demand, missing, kept_greedy = row
        if type(oid) is not str or not oid:
            raise ValueError(f"rows[{idx}][0] must be a non-empty string")
        if oid in row_ids:
            raise ValueError(f"Duplicate order ID in rows: {oid!r}")
        _validate_iso_date(ship_by, f"rows[{idx}][1]")
        sort_key = (ship_by, oid)
        if prev_key is not None and sort_key <= prev_key:
            raise ValueError(f"rows must be strictly sorted by (ship_by, id) at index {idx}")
        prev_key = sort_key

        if not _is_nonneg_int(demand):
            raise ValueError(f"rows[{idx}][2] demand must be a non-negative int")
        if not _is_nonneg_int(missing) or missing > demand:
            raise ValueError(f"rows[{idx}][3] missing must be an int in 0..demand")
        if type(kept_greedy) is not bool:
            raise ValueError(f"rows[{idx}][4] kept_greedy must be a bool")
        if demand == 0 and (missing != 0 or not kept_greedy):
            raise ValueError(f"rows[{idx}] with demand=0 must have missing=0 and kept_greedy=True")

        row_ids.add(oid)
        if kept_greedy:
            greedy_ids.add(oid)
        if missing > 0:
            partial_units += missing
            partial_orders += 1
            if first_short is None:
                first_short = [oid, ship_by, missing]
        validated_rows.append((oid, ship_by, demand, missing, kept_greedy))

    protected_set = _validate_id_list(x.get("protected"), "protected", row_ids)
    if len(protected_set) != EXPECTED_PROTECTED_COUNT:
        raise ValueError(
            f"protected must contain exactly {EXPECTED_PROTECTED_COUNT} unique IDs, "
            f"got {len(protected_set)}"
        )
    protected_sorted = sorted(protected_set)

    protect_set = _validate_id_list(x.get("protect"), "protect", row_ids)
    volume_set = _validate_id_list(x.get("volume"), "volume", row_ids)

    source_sha256 = hashlib.sha256(
        json.dumps(x, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    ).hexdigest()

    out_rows = [
        [oid, ship_by, demand, missing, kept_greedy, oid in protect_set, oid in volume_set]
        for oid, ship_by, demand, missing, kept_greedy in validated_rows
    ]

    result: dict[str, Any] = {
        "schema": SCHEMA_VERSION,
        "simulation": True,
        "release_allowed": False,
        "physical_expiry_confirmed": False,
        "policy": policy,
        "portfolio": portfolio,
        "lot": lot,
        "receipt": receipt_rec,
        "source_sha256": source_sha256,
        "initial": len(validated_rows),
        "protected_count": EXPECTED_PROTECTED_COUNT,
        "partial": {
            "first": first_short,
            "units": partial_units,
            "orders": partial_orders,
        },
        "greedy": _summarize_plan(greedy_ids, protected_sorted),
        "protect": _summarize_plan(protect_set, protected_sorted),
        "volume": _summarize_plan(volume_set, protected_sorted),
        "rows": out_rows,
    }
    json.dumps(result, allow_nan=False)
    return result


def verify(x: dict[str, Any], receipt: Any) -> bool:
    """Return True iff receipt matches the strict inspection-v1 receipt rebuilt from x.

    Raises ValueError if the trusted anchor x itself is malformed.
    """
    expected = build(x)
    if not _exact_equal(receipt, expected):
        return False
    try:
        json.dumps(receipt, allow_nan=False)
    except (TypeError, ValueError):
        return False
    return True
