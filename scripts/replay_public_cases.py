"""Rebuild the published store-day comparison from the pinned Transactions.csv."""

import argparse
from collections import Counter, defaultdict
import csv
from datetime import date, time, timedelta
from fractions import Fraction
from hashlib import sha256
from io import StringIO
import json
from math import floor
from pathlib import Path

from rushproof import baseline, oracle
from rushproof.public_case_audit import CONDITIONS, audit_public_cases
from rushproof.recovery_coverage import scarcity_priority
from rushproof.report import plan_summary


def read_orders(raw):
    groups = defaultdict(list)
    seen = set()
    for row in csv.DictReader(StringIO(raw.decode("utf-8-sig"))):
        receipt = row["ReceiptNumber"]
        products = [item.strip() for item in row["Items"].split(",")]
        if (not receipt or receipt in seen or len(products) != int(row["TotalItem"])
                or not all(products)):
            raise ValueError("Recorded baskets must have unique IDs and reconcile their item counts")
        seen.add(receipt)
        key = (date.fromisoformat(row["Date"]), row["Outlet"])
        groups[key].append((time.fromisoformat(row["Time"]), receipt, Counter(products)))
    if not groups:
        raise ValueError("No baskets found")
    return groups


def exact_upper_bound(orders, lots, day, minimum_life):
    try:
        from scipy.optimize import linprog
    except ImportError as error:
        raise RuntimeError("Install SciPy in a separate environment to run the public-case replay") from error

    capacity = Counter()
    cutoff = day + timedelta(days=minimum_life)
    for lot in lots:
        if date.fromisoformat(lot["available_on"]) <= day and cutoff < date.fromisoformat(lot["expires_on"]):
            capacity[lot["sku"]] += lot["quantity"]

    # All baskets in this store-day share the same deadline. Eligible lots can be pooled by SKU.
    items = sorted({sku for order in orders for sku in order["demand"]})
    demand = [[order["demand"].get(sku, 0) for order in orders] for sku in items]
    stock = [capacity[sku] for sku in items]
    relaxed = linprog([-1] * len(orders), A_ub=demand, b_ub=stock, bounds=(0, 1), method="highs")
    if not relaxed.success:
        raise RuntimeError("Could not generate an upper bound for a store-day")

    # Any nonnegative prices yield this bound. Recompute it exactly and compare with the feasible allocation.
    prices = [Fraction(max(0.0, -float(value))).limit_denominator(10_000) for value in relaxed.ineqlin.marginals]
    stock_bound = sum(price * units for price, units in zip(prices, stock))
    order_bound = sum(max(0, 1 - sum(price * units for price, units in zip(prices, column)))
                      for column in zip(*demand))
    return floor(stock_bound + order_bound)


def compare_day(day, recorded, history):
    orders = [{"id": f"basket-{index:03d}", "ship_by": day.isoformat(), "demand": dict(items)}
              for index, (_, _, items) in enumerate(sorted(recorded), 1)]
    previous = Counter()
    for prior_day in history:
        for _, _, items in prior_day:
            previous.update(items)
    expected = {sku: units // len(history) for sku, units in previous.items()}
    initial = {sku: units // 2 for sku, units in expected.items()}
    received = {sku: (units - initial[sku] + 1) // 2 for sku, units in expected.items()}
    cutoff = day + timedelta(days=21)
    expiry = cutoff + timedelta(days=10)

    def make_lots(prefix, quantities, arrival, expires):
        return [{"id": f"{prefix}-{index}", "sku": sku, "quantity": qty,
                 "available_on": arrival.isoformat(), "expires_on": expires.isoformat()}
                for index, (sku, qty) in enumerate(sorted(quantities.items()), 1) if qty]

    stock = make_lots("initial", initial, day, expiry)
    assumptions = ((day, expiry), (day, cutoff), (day + timedelta(days=1), expiry))
    results = {}
    for condition, (arrival, expires) in zip(CONDITIONS, assumptions):
        lots = stock + make_lots("receipt", received, arrival, expires)
        snap = {"as_of": day.isoformat(), "risk_through": expiry.isoformat(), "min_shelf_life_days": 21,
                "orders": orders, "lots": lots}
        fefo = baseline.allocate(snap)
        rush = baseline.allocate(snap, order_priority=scarcity_priority(snap))
        if oracle.check_plan(snap, fefo) or oracle.check_plan(snap, rush):
            raise ValueError(f"The allocation failed an inventory check for {day} / {condition}")
        upper = exact_upper_bound(orders, lots, day, 21)
        rush_count = plan_summary(snap, rush)["complete_orders"]
        if rush_count != upper:
            raise ValueError(f"The verified allocation did not attain the upper bound for {day} / {condition}")
        results[condition] = {"fefo": plan_summary(snap, fefo)["complete_orders"], "rushproof": rush_count,
                              "exact_ceiling": upper}
    return results


def replay(transactions, evidence):
    totals = audit_public_cases(evidence)
    fingerprint = sha256(transactions).hexdigest()
    if fingerprint != evidence["source"]["transactions_sha256"]:
        raise ValueError("Transactions.csv differs from the pinned dataset")
    groups = read_orders(transactions)
    first_days = {}
    for day, outlet in sorted(groups):
        first_days.setdefault((outlet, day.year, day.month), (day, outlet))

    cases, excluded = [], []
    for day, outlet in first_days.values():
        day_rows = groups[day, outlet]
        history = [groups[prior, outlet] for offset in range(7, 0, -1)
                   if (prior := day - timedelta(days=offset), outlet) in groups]
        row = {"id": f"{outlet}-{day.isoformat()}", "date": day.isoformat(), "outlet": outlet, "baskets": len(day_rows)}
        if history:
            cases.append(row | {"results": compare_day(day, day_rows, history)})
        else:
            excluded.append(row)
    if cases != evidence["cases"] or excluded != evidence["excluded"]:
        raise ValueError("Replayed store-days or method counts differ from the published comparison")
    return {"transactions_sha256": fingerprint, "comparison_sha256": evidence["evidence_sha256"],
            "store_days_replayed": len(cases), "excluded_store_days_verified": len(excluded), "totals": totals}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("transactions", type=Path, help="Transactions.csv from Anonymous Transactional Dataset v2")
    parser.add_argument("--comparison", type=Path, default=Path(__file__).resolve().parents[1] / "operator/public-cases.json")
    args = parser.parse_args()
    try:
        result = replay(args.transactions.read_bytes(), json.loads(args.comparison.read_text(encoding="utf-8")))
    except (KeyError, OSError, RuntimeError, ValueError) as error:
        parser.exit(1, f"The comparison could not be reproduced. {error}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
