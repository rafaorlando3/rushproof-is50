"""Plain-ASCII terminal explanation renderer for PART004 lot-hold decisions.

Pure presentation module for rushproof.inspection_text. Consumes the verified
decision(r) dictionary without mutating state or assuming trade-off directions.
"""

from __future__ import annotations

from datetime import date
from typing import Any

POLICY_LABELS = {
    "strict": "strict (more than 21 days)",
    "inclusive": "inclusive (at least 21 days)",
}
VALID_PORTFOLIOS = ("RushProof", "FEFO")
PLAN_NAMES = (
    ("greedy", "By date"),
    ("protect", "Commitments first"),
    ("volume", "Volume first"),
)


def _is_int(value: Any) -> bool:
    return type(value) is int


def _is_nonneg_int(value: Any) -> bool:
    return type(value) is int and value >= 0


def _is_pos_int(value: Any) -> bool:
    return type(value) is int and value > 0


def _signed(value: int) -> str:
    return f"+{value}" if value > 0 else str(value)


def _validate_iso_date(value: Any) -> str:
    if type(value) is not str or len(value) != 10:
        raise ValueError("date must be an ISO YYYY-MM-DD string")
    try:
        date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError(f"Invalid ISO date: {value!r}") from exc
    return value


def _validate_plan(entry: Any, name: str, protected_count: int) -> tuple[int, int, bool]:
    if type(entry) is not dict:
        raise ValueError(f"{name} must be a dict")
    complete = entry.get("complete")
    kept = entry.get("kept")
    includes_first = entry.get("includes_first")
    if not _is_nonneg_int(complete):
        raise ValueError(f"{name}.complete must be a non-negative int")
    if not _is_nonneg_int(kept) or kept > protected_count or kept > complete:
        raise ValueError(f"{name}.kept must be an int in 0..min(protected_count, complete)")
    if type(includes_first) is not bool:
        raise ValueError(f"{name}.includes_first must be a bool")
    return complete, kept, includes_first


def render(f: dict[str, Any]) -> str:
    """Render a narrow-terminal ASCII English summary of a decision(r) dict."""
    if type(f) is not dict:
        raise ValueError("f must be a dict")

    policy = f.get("policy")
    if policy not in POLICY_LABELS:
        raise ValueError(f"Unsupported policy: {policy!r}")

    portfolio = f.get("portfolio")
    if portfolio not in VALID_PORTFOLIOS:
        raise ValueError(f"Unsupported portfolio: {portfolio!r}")

    protected_count = f.get("protected_count")
    if not _is_pos_int(protected_count):
        raise ValueError("protected_count must be a positive int")

    first_id = f.get("first_id")
    if type(first_id) is not str or not first_id.strip() or not first_id.isascii():
        raise ValueError("first_id must be a non-empty ASCII string")
    if not first_id.isprintable() or first_id != first_id.strip():
        raise ValueError("Invalid order ID")

    gap_date = _validate_iso_date(f.get("date"))

    short_units = f.get("short")
    if not _is_pos_int(short_units):
        raise ValueError("short must be a positive int")

    plans: dict[str, tuple[int, int, bool]] = {}
    for key, _label in PLAN_NAMES:
        plans[key] = _validate_plan(f.get(key), key, protected_count)

    delta_complete = f.get("delta_complete")
    delta_kept = f.get("delta_kept")
    if not _is_int(delta_complete) or not _is_int(delta_kept):
        raise ValueError("delta_complete and delta_kept must be ints")

    protect_complete, protect_kept, _ = plans["protect"]
    volume_complete, volume_kept, _ = plans["volume"]
    if delta_complete != protect_complete - volume_complete:
        raise ValueError("delta_complete must equal protect.complete - volume.complete")
    if delta_kept != protect_kept - volume_kept:
        raise ValueError("delta_kept must equal protect.kept - volume.kept")

    unit_word = "unit" if short_units == 1 else "units"
    order_word = "order" if abs(delta_complete) == 1 else "orders"

    lines = [
        "Simulation. PART004 lot on hold. Release not allowed.",
        "Incoming expiry is hypothetical and unconfirmed. Check on arrival.",
        f"Rule: {POLICY_LABELS[policy]}. Portfolio: {portfolio}.",
        "Before replanning, this order is the first to run short.",
        f"{first_id} on {gap_date} ({short_units} {unit_word} short).",
    ]
    for key, label in PLAN_NAMES:
        complete, kept, includes_first = plans[key]
        status = "kept" if includes_first else "dropped"
        lines.append(
            f"{label}: {status}, {complete} orders, {kept}/{protected_count} originals kept."
        )
    lines.append(
        f"Commitments vs volume: {_signed(delta_complete)} complete {order_word}, "
        f"{_signed(delta_kept)} originals kept."
    )
    return "\n".join(lines)
