"""Chance that an announced shipment arrives by a basket's ship date (Claude, IS50 Monday panel item 2).

Standard library only. The model is empirical and stated on screen:

* For every delivered shipment to the warehouse, the arrival error is ``delivered_on - eta`` in whole
  days (negative means early). In the pinned SCO snapshot all 1,667 deliveries carry both dates.
* A supplier's error distribution is shrunk toward the pooled warehouse distribution with ``prior``
  pseudo-deliveries, so a supplier with few deliveries borrows strength instead of producing 0% or 100%.
* For an open shipment, ``P(on time) = P(error <= ship_by - eta)``. The likely arrival window is the
  ETA plus the 50th and 90th percentile errors.
* The supplier on-time rate (``delivered_on <= committed_on``, the SCO KPI rule) gets a 95% Wilson
  interval so the screen can show how certain the rate is.

Nothing here allocates stock or releases a basket; it only ranks uncertainty.
"""

from __future__ import annotations

import math
from collections import Counter
from datetime import date, timedelta

__all__ = ["ArrivalModel", "wilson_interval", "SMALL_SAMPLE"]

SMALL_SAMPLE = 30


def _day(value):
    if isinstance(value, date):
        return value
    if isinstance(value, str) and len(value) >= 10:
        try:
            return date.fromisoformat(value[:10])
        except ValueError:
            return None
    return None


def wilson_interval(successes, trials, z=1.959963984540054):
    """95% Wilson score interval for a proportion; ``None`` when there are no trials."""
    if type(successes) is not int or type(trials) is not int or trials <= 0 or not 0 <= successes <= trials:
        return None
    p = successes / trials
    denominator = 1 + z * z / trials
    centre = (p + z * z / (2 * trials)) / denominator
    half = z * math.sqrt(p * (1 - p) / trials + z * z / (4 * trials * trials)) / denominator
    low = 0.0 if successes == 0 else max(0.0, centre - half)
    high = 1.0 if successes == trials else min(1.0, centre + half)
    return low, high


class ArrivalModel:
    """Empirical arrival-error model built from delivered shipments."""

    def __init__(self, deliveries, *, prior=20):
        # A positive prior keeps a supplier without history defined (it gets the pooled distribution) and
        # keeps a small history from reading as certainty. Zero is refused instead of dividing by zero later.
        if isinstance(prior, bool) or not isinstance(prior, (int, float)) or not prior > 0:
            raise ValueError("prior must be a positive number of pseudo-deliveries")
        self.prior = prior
        self.pooled = Counter()
        self.by_supplier = {}
        self.on_time = Counter()
        self.eligible = Counter()
        self.skipped = 0
        for row in deliveries:
            supplier = row.get("supplier_id") if isinstance(row, dict) else None
            eta, delivered = _day(row.get("eta")) if supplier else None, _day(row.get("delivered_on")) if supplier else None
            if not isinstance(supplier, str) or eta is None or delivered is None:
                self.skipped += 1
                continue
            error = (delivered - eta).days
            self.pooled[error] += 1
            self.by_supplier.setdefault(supplier, Counter())[error] += 1
            committed = _day(row.get("committed_on"))
            if committed is not None:
                self.eligible[supplier] += 1
                if delivered <= committed:
                    self.on_time[supplier] += 1
        self.pooled_total = sum(self.pooled.values())
        if self.pooled_total == 0:
            raise ValueError("no delivered shipment has both an ETA and a delivery date")

    def _distribution(self, supplier):
        """Smoothed probability of each whole-day error for one supplier."""
        own = self.by_supplier.get(supplier, Counter())
        n = sum(own.values())
        weight = n + self.prior
        errors = set(self.pooled) | set(own)
        return {e: (own[e] + self.prior * self.pooled[e] / self.pooled_total) / weight for e in errors}, n

    def chance_by(self, supplier, eta, ship_by):
        """``P(arrival <= ship_by)`` for a shipment announced for ``eta``."""
        eta_day, ship_day = _day(eta), _day(ship_by)
        if eta_day is None or ship_day is None:
            raise ValueError("eta and ship_by must be ISO dates")
        slack = (ship_day - eta_day).days
        distribution, _ = self._distribution(supplier)
        return min(1.0, max(0.0, sum(p for e, p in distribution.items() if e <= slack)))

    def window(self, supplier, eta, quantiles=(0.5, 0.9)):
        """Likely arrival dates: ETA plus the requested error quantiles."""
        eta_day = _day(eta)
        if eta_day is None:
            raise ValueError("eta must be an ISO date")
        distribution, _ = self._distribution(supplier)
        ordered = sorted(distribution.items())
        result = []
        for q in quantiles:
            running = 0.0
            chosen = ordered[-1][0]
            for error, p in ordered:
                running += p
                if running + 1e-12 >= q:
                    chosen = error
                    break
            result.append((eta_day + timedelta(days=chosen)).isoformat())
        return tuple(result)

    def assess(self, shipment, ship_by):
        """Everything the panel shows for one open shipment."""
        supplier = shipment.get("supplier_id")
        p50, p90 = self.window(supplier, shipment.get("eta"))
        on_time, eligible = self.on_time[supplier], self.eligible[supplier]
        interval = wilson_interval(on_time, eligible)
        return {
            "shipment_id": shipment.get("shipment_id"),
            "supplier_id": supplier,
            "eta": _day(shipment.get("eta")).isoformat(),
            "ship_by": _day(ship_by).isoformat(),
            "p_on_time": round(self.chance_by(supplier, shipment.get("eta"), ship_by), 4),
            "eta_p50": p50,
            "eta_p90": p90,
            "deliveries": sum(self.by_supplier.get(supplier, Counter()).values()),
            "on_time": on_time,
            "eligible": eligible,
            "rate_low": None if interval is None else round(interval[0], 4),
            "rate_high": None if interval is None else round(interval[1], 4),
            "small_sample": eligible < SMALL_SAMPLE,
            "empirical_cap": self.chance_by(supplier, shipment.get("eta"), ship_by) >= 0.995,
        }
