"""Supplier on-time as a statistical process control (p-chart), by committed delivery day.

Why by committed day and not by delivery day: near the as-of date, shipments that will arrive on time are still on
the road, while late ones keep arriving. A chart by delivery day therefore shows a false collapse in the last days
(on the official CrunchCo data it drops to 16% on Dec 8 to 10). Grouping by the day the supplier committed to, and
counting a shipment that passed its commitment without arriving as late, removes that bias.

p-chart: centre line p = on-time share over all commitments up to as-of; each day's limits are p ± 3·sqrt(p(1-p)/n).
A day below the lower limit is a slump Sam should act on; a day above the upper limit is unusually good.
Standard library only. Pure functions, no I/O.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
import math

__all__ = ["control_chart"]


def _day(value):
    return datetime.fromisoformat(value).date() if value else None


def control_chart(rows, as_of, days=14):
    """rows: dicts with CommittedDeliveryDate and DeliveryDate (ISO, may be empty). Returns the chart as a dict."""
    as_of = as_of if isinstance(as_of, date) else date.fromisoformat(as_of)
    cohorts = {}
    for row in rows:
        committed = _day(row.get("CommittedDeliveryDate"))
        if committed is None or committed > as_of:
            continue
        delivered = _day(row.get("DeliveryDate"))
        on_time = delivered is not None and delivered <= committed and delivered <= as_of
        n, k = cohorts.get(committed, (0, 0))
        cohorts[committed] = (n + 1, k + on_time)
    total = sum(n for n, _ in cohorts.values())
    if total == 0:
        raise ValueError("no shipment committed up to the as-of date")
    p = sum(k for _, k in cohorts.values()) / total
    first = as_of - timedelta(days=days - 1)
    points = []
    for offset in range(days):
        day = first + timedelta(days=offset)
        n, k = cohorts.get(day, (0, 0))
        if n == 0:
            continue
        sigma = math.sqrt(p * (1 - p) / n)
        lcl, ucl = max(0.0, p - 3 * sigma), min(1.0, p + 3 * sigma)
        share = k / n
        points.append({"day": day.isoformat(), "n": n, "on_time": k, "p": round(share, 4),
                       "lcl": round(lcl, 4), "ucl": round(ucl, 4),
                       "signal": "slump" if share < lcl else "unusually_good" if share > ucl else None})
    return {"method": "p-chart by committed delivery day, 3 sigma", "as_of": as_of.isoformat(),
            "centre": round(p, 4), "commitments": total, "points": points,
            "slumps": [pt["day"] for pt in points if pt["signal"] == "slump"]}
