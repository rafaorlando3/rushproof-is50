"""Full-list test: one verified decision for every open basket (Claude, IS50 Monday panel item 8).

Usage:
    python3 -m scripts.monday_decisions SNAPSHOT.json DATASET_DIR OUT.json [--life DAYS]

For each open basket in the SCO snapshot the report gives exactly one decision:

* ``complete_today``: completed by deadline-ordered, atomic, earliest-eligible-expiry allocation with the
  eligible stock already in the warehouse;
* ``conditional``: completed only when the announced shipments are received at their ETA with lots that keep
  ``DAYS`` of shelf life at arrival, while every basket complete today keeps its own units (protected joint
  allocation, ``rushproof.group_oracle``). A hypothesis: nothing is released until receiving confirms lot
  and expiry;
* ``held``: not completed even under that hypothesis.

An unconstrained recount (every lot reassigned at once) is reported beside it as a reference only: with short
shelf life it completes more baskets by moving the lots of baskets that are already complete.

Both plans are checked by ``rushproof.oracle.check_plan`` (an independent checker: shelf life, lot balances,
all-or-nothing baskets, availability dates). The report also gives the shelf-life curve and the smallest whole
number of days that completes every basket, tested day by day, and the SHA-256 of every input and of the report
body, so anyone can repeat the run and compare. The SCO stock is not changed: the baskets stay open.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
from datetime import date, timedelta
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.group_oracle import protected_joint, unconstrained
from rushproof.oracle import check_plan

INPUT_FILES = ("supplyShipments.csv", "supplyShipmentLines.csv")


def _sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _day(value):
    return date.fromisoformat(str(value)[:10])


def _rows(dataset, name):
    with open(Path(dataset) / name, newline="") as handle:
        return list(csv.DictReader(handle))


def incoming_lots(dataset, as_of, life, _cache={}):
    key = str(Path(dataset).resolve())
    if key not in _cache:
        _cache[key] = ({r["ID"]: r for r in _rows(dataset, "supplyShipments.csv")}, _rows(dataset, "supplyShipmentLines.csv"))
    ships, lines = _cache[key]
    lots = []
    for line in lines:
        ship = ships.get(line["ShipmentId"])
        if not ship or ship["Status"] != "Shipped" or ship["DestinationId"] != "LOC-WARE-001" or not ship["ETA"]:
            continue
        eta = _day(ship["ETA"])
        if eta < as_of:
            continue
        lots.append({"id": "incoming-" + line["ID"], "sku": line["ProductId"], "quantity": int(line["Quantity"]),
                     "available_on": eta.isoformat(), "expires_on": (eta + timedelta(days=life)).isoformat()})
    return lots


def run(snapshot, dataset, life):
    as_of = _day(snapshot["as_of"])
    today = allocate(snapshot)
    incoming = incoming_lots(dataset, as_of, life)
    with_inbound_snapshot = dict(snapshot, lots=snapshot["lots"] + incoming)
    protected, served_hypothesis, used = protected_joint(snapshot, incoming)
    hypothesis = [{"order_id": o, "lot_id": lot, "quantity": q} for o, lot, q in used]
    served_today = {line["order_id"] for line in today}
    reference = unconstrained(snapshot, incoming)
    decisions = []
    for order in sorted(snapshot["orders"], key=lambda o: (o["ship_by"], o["id"])):
        oid = order["id"]
        decision = ("complete_today" if oid in served_today
                    else "conditional" if oid in served_hypothesis else "held")
        decisions.append({"order_id": oid, "ship_by": order["ship_by"], "decision": decision})
    counts = {k: sum(1 for d in decisions if d["decision"] == k) for k in ("complete_today", "conditional", "held")}

    def count(days):
        lots = incoming_lots(dataset, as_of, days)
        return len(protected_joint(snapshot, lots)[1]), len(unconstrained(snapshot, lots))

    curve = []
    for d in range(22, 121):
        guarded, free = count(d)
        curve.append({"days": d, "baskets": guarded, "reference_baskets": free})
    total = len(snapshot["orders"])
    minimum = next((p["days"] for p in curve if p["baskets"] == total), None)
    stable = minimum is not None and all(p["baskets"] == total for p in curve if p["days"] >= minimum)
    return {
        "decisions": decisions,
        "counts": counts,
        "violations": {"today": check_plan(snapshot, today), "hypothesis": check_plan(with_inbound_snapshot, hypothesis)},
        "protected_equals_today": protected == served_today,
        "served_today_but_not_in_hypothesis": sorted(served_today - served_hypothesis),
        "reference": {"baskets": len(reference), "gained_beyond_protected_plan": len(reference - served_hypothesis),
                      "complete_today_dropped": len(served_today - reference)},
        "shelf_life_curve": curve,
        "min_life_all_baskets": minimum,
        "all_baskets_for_every_longer_life": stable,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("snapshot")
    parser.add_argument("dataset")
    parser.add_argument("out")
    parser.add_argument("--life", type=int, default=60, help="shelf life of arriving lots, in days (default 60)")
    args = parser.parse_args(argv)
    if args.life < 1:
        parser.error("--life must be at least 1 day")
    snapshot = json.loads(Path(args.snapshot).read_text())
    result = run(snapshot, args.dataset, args.life)
    body = {
        "schema": "rushproof-monday-decisions/1",
        "mode": "simulation",
        "as_of": snapshot["as_of"],
        "parameters": {"life_days_at_arrival": args.life, "min_shelf_life_days": snapshot["min_shelf_life_days"]},
        "inputs": {"snapshot_sha256": _sha(args.snapshot),
                   **{name: _sha(Path(args.dataset) / name) for name in INPUT_FILES}},
        "statement": ("Every open basket has one decision. 'conditional' is a simulated hypothesis that depends on "
                      "receiving the announced shipments with the stated shelf life; baskets stay on hold until "
                      "receiving confirms lot and expiry. The SCO stock is not changed."),
        **result,
    }
    canonical = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    report = {**body, "report_sha256": hashlib.sha256(canonical.encode()).hexdigest()}
    Path(args.out).write_text(json.dumps(report, ensure_ascii=False, indent=1))
    c = result["counts"]
    print(f"{sum(c.values())} baskets: {c['complete_today']} complete today, {c['conditional']} conditional, "
          f"{c['held']} held; violations today={len(result['violations']['today'])} "
          f"hypothesis={len(result['violations']['hypothesis'])}; smallest shelf life for all baskets: "
          f"{result['min_life_all_baskets']} days (stable above: {result['all_baskets_for_every_longer_life']}); "
          f"report sha256 {report['report_sha256']}")
    return 0 if not any(result["violations"].values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
