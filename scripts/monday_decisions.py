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

Scope note: this standalone report reads only the two shipment CSVs (``supplyShipments.csv`` and
``supplyShipmentLines.csv``) together with the snapshot and does not join ``purchaseOrders.csv`` or
``purchaseOrderLines.csv``. To verify line-by-line parity against the production SQL join over all four
supply CSVs, set IS50_NATIVE_SNAPSHOT to the snapshot file and IS50_DATASET to the CSV directory.
Run ``python3 -m unittest -v tests.test_monday_full_list`` from the repository root. A skipped test gives
no evidence of parity. This check runs offline in SQLite and does not contact SCO.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
import re
import tempfile
from datetime import date, timedelta
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.group_oracle import protected_joint, unconstrained
from rushproof.oracle import check_plan

INPUT_FILES = ("supplyShipments.csv", "supplyShipmentLines.csv")
SHIPMENT_COLUMNS = ("ID", "Status", "DestinationId", "ETA")
LINE_COLUMNS = ("ID", "ShipmentId", "ProductId", "Quantity", "UoM")


def _sha_bytes(data):
    return hashlib.sha256(data).hexdigest()


def _day(value):
    return date.fromisoformat(str(value)[:10])


def _positive_int(raw):
    # Whole pieces from a CSV export. Do not silently expand 5_0 to 50.
    match = re.fullmatch(r"([0-9]+)(?:[.]0+)?", raw.strip())
    if not match or (value := int(match[1])) < 1:
        raise ValueError("Shipment line quantity must be a positive integer")
    return value


def _parse_csv_bytes(data, required_columns):
    reader = csv.reader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
    try:
        return _read_rows(reader, required_columns)
    except csv.Error:
        raise ValueError("Invalid CSV record") from None


def _read_rows(reader, required_columns):
    try:
        header = next(reader)
    except StopIteration as exc:
        raise ValueError("CSV header is missing") from exc
    if len(header) != len(set(header)):
        raise ValueError("CSV contains duplicate column names")
    if not set(required_columns).issubset(header):
        raise ValueError("CSV is missing required columns")
    width = len(header)
    rows = []
    for raw_row in reader:
        if len(raw_row) != width:
            raise ValueError("CSV contains an irregular row")
        rows.append(dict(zip(header, raw_row)))
    return rows


def _capture_dataset(dataset):
    root = Path(dataset)
    raw = {name: (root / name).read_bytes() for name in INPUT_FILES}
    ships = {}
    for row in _parse_csv_bytes(raw["supplyShipments.csv"], SHIPMENT_COLUMNS):
        sid = row["ID"].strip()
        if not sid:
            raise ValueError("Shipment ID must not be empty")
        if sid in ships:
            raise ValueError("Duplicate shipment ID in CSV")
        ships[sid] = row

    lines = []
    seen_line_ids = set()
    for row in _parse_csv_bytes(raw["supplyShipmentLines.csv"], LINE_COLUMNS):
        lid = row["ID"].strip()
        if not lid:
            raise ValueError("Shipment line ID must not be empty")
        if lid in seen_line_ids:
            raise ValueError("Duplicate shipment line ID in CSV")
        seen_line_ids.add(lid)
        sid = row["ShipmentId"].strip()
        if not sid or sid not in ships:
            raise ValueError("Shipment line references unknown shipment ID")
        sku = row["ProductId"].strip()
        if not sku:
            raise ValueError("Shipment line SKU must not be empty")
        if row["UoM"].strip().upper() != "EACH":
            raise ValueError("Shipment line requires Each unit of measure")
        qty = _positive_int(row["Quantity"])
        lines.append({**row, "ID": lid, "ShipmentId": sid, "ProductId": sku, "_quantity": qty})

    hashes = {name: _sha_bytes(raw[name]) for name in INPUT_FILES}
    return ships, lines, hashes


def _incoming_lots_from_rows(ships, lines, as_of, life):
    lots = []
    for line in lines:
        ship = ships.get(line["ShipmentId"])
        if not ship or ship["Status"] != "Shipped" or ship["DestinationId"] != "LOC-WARE-001" or not ship["ETA"]:
            continue
        eta = _day(ship["ETA"])
        if eta < as_of:
            continue
        lots.append({"id": "incoming-" + line["ID"], "sku": line["ProductId"], "quantity": line["_quantity"],
                     "available_on": eta.isoformat(), "expires_on": (eta + timedelta(days=life)).isoformat()})
    return lots


def incoming_lots(dataset, as_of, life):
    ships, lines, _ = _capture_dataset(dataset)
    return _incoming_lots_from_rows(ships, lines, as_of, life)


def _run_with_rows(snapshot, ships, lines, life):
    as_of = _day(snapshot["as_of"])
    today = allocate(snapshot)
    incoming = _incoming_lots_from_rows(ships, lines, as_of, life)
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
        lots = _incoming_lots_from_rows(ships, lines, as_of, days)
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


def run(snapshot, dataset, life):
    ships, lines, _ = _capture_dataset(dataset)
    return _run_with_rows(snapshot, ships, lines, life)


def _reject_output_collision(out, input_paths):
    for path in input_paths:
        if out.resolve() == path.resolve() or (out.exists() and out.samefile(path)):
            raise ValueError("Output path must not overwrite an input file")


def _save_report(out, input_paths, report):
    # Keep the previous proof readable even if a write or replacement fails.
    staged = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=out.parent, delete=False)
    try:
        with staged:
            json.dump(report, staged, ensure_ascii=False, indent=1)
        _reject_output_collision(out, input_paths)
        os.replace(staged.name, out)
    finally:
        Path(staged.name).unlink(missing_ok=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("snapshot")
    parser.add_argument("dataset")
    parser.add_argument("out")
    parser.add_argument("--life", type=int, default=60, help="shelf life of arriving lots, in days (default 60)")
    args = parser.parse_args(argv)
    if args.life < 1:
        parser.error("--life must be at least 1 day")
    input_paths = [Path(args.snapshot), *(Path(args.dataset) / name for name in INPUT_FILES)]
    out = Path(args.out)
    _reject_output_collision(out, input_paths)
    snapshot_bytes = Path(args.snapshot).read_bytes()
    snapshot = json.loads(snapshot_bytes.decode("utf-8"))
    ships, lines, csv_hashes = _capture_dataset(args.dataset)
    result = _run_with_rows(snapshot, ships, lines, args.life)
    body = {
        "schema": "rushproof-monday-decisions/1",
        "mode": "simulation",
        "as_of": snapshot["as_of"],
        "parameters": {"life_days_at_arrival": args.life, "min_shelf_life_days": snapshot["min_shelf_life_days"]},
        "inputs": {"snapshot_sha256": _sha_bytes(snapshot_bytes), **csv_hashes},
        "statement": ("Every open basket has one decision. 'conditional' is a simulated hypothesis that depends on "
                      "receiving the announced shipments with the stated shelf life; baskets stay on hold until "
                      "receiving confirms lot and expiry. The SCO stock is not changed."),
        **result,
    }
    canonical = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    report = {**body, "report_sha256": hashlib.sha256(canonical.encode()).hexdigest()}
    _save_report(out, input_paths, report)
    c = result["counts"]
    print(f"{sum(c.values())} baskets: {c['complete_today']} complete today, {c['conditional']} conditional, "
          f"{c['held']} held; violations today={len(result['violations']['today'])} "
          f"hypothesis={len(result['violations']['hypothesis'])}; smallest shelf life for all baskets: "
          f"{result['min_life_all_baskets']} days (stable above: {result['all_baskets_for_every_longer_life']}); "
          f"report sha256 {report['report_sha256']}")
    return 0 if not any(result["violations"].values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
