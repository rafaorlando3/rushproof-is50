"""Read-only B8 projection. Build from one receipt and one verified IRIS extraction."""
import csv
import json
from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.recovery import residual_snapshot
from scripts.verify_dock_example import build_packet, original_fefo_ids
from scripts.verify_paired_units import verify

CUTOFF = "2026-12-11"
END = "2027-01-31"
CENT = Decimal("0.01")


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def read(path):
    return json.loads(path.read_bytes())


def csv_rows(root, name):
    with (root / (name + ".csv")).open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def dollar_cents(value):
    return int(Decimal(value).quantize(CENT) * 100)


def supplier_facts(rows):
    seen, pairs = {}, set()
    for r in rows:
        key = r["ShipmentKey"]
        item = r["PartKey"]
        value = (r["Vendor"], r["ActualDay"], r["DueDay"])
        check(all(value) and key and item and value[1] <= CUTOFF, "Invalid supplier receipt")
        check(key not in seen or value == seen[key], "Conflicting shipment")
        check((key, item) not in pairs, "Repeated shipment and part")
        pairs.add((key, item))
        seen[key] = value
    check(len(seen) == 1667 and len({v[0] for v in seen.values()}) == 6 and
          sum(a <= d for _, a, d in seen.values()) == 994, "Supplier KPI differs from SCO")
    return [[k, part, seen[k][0], int(seen[k][1] <= seen[k][2])] for k, part in sorted(pairs)]


def order_facts(root, rows, snapshot_ids):
    active = {o["ID"]: o for o in csv_rows(root, "salesOrders") if o["Status"] == "Open"}
    lines = {l["ID"]: l for l in csv_rows(root, "salesOrderLines")
             if l["OrderId"] in active and l["Status"] == "Active"}
    check(len(active) == 400 and len(rows) == len(lines) == 812 and
          set(lines) == {r["SaleKey"] for r in rows}, "SCO to CSV line mismatch")
    check(snapshot_ids == {k for k, v in active.items() if CUTOFF <= v["CommittedShipDate"] <= END},
          "Dispatch window mismatch")
    check(not any(r["OrderId"] in active for r in csv_rows(root, "salesShipmentLines")),
          "Dispatch evidence changed, review open order statuses")
    totals = defaultdict(Decimal)
    amounts = []
    for r in sorted(rows, key=lambda x: x["SaleKey"]):
        line = lines[r["SaleKey"]]
        k = line["OrderId"]
        check((k, line["ProductId"], int(line["Quantity"]), active[k]["CommittedShipDate"]) ==
              (r["OrderKey"], r["ProductKey"], int(r["Qty"]), r["DueDay"]), "Cross-source order mismatch")
        check(line["Currency"] == active[k]["ValueCurrency"] == "USD" and line["UoM"] == "Each",
              "Unexpected units")
        totals[k] += Decimal(line["Value"])
        if k in snapshot_ids:
            amounts.append([k, line["ProductId"], dollar_cents(line["Value"]), int(line["Quantity"])])
    check(all(dollar_cents(v["OrderValue"]) == dollar_cents(totals[k]) for k, v in active.items()),
          "Line sum differs at cents")
    earlier = [[k, v["CommittedShipDate"]] for k,v in sorted(active.items()) if k not in snapshot_ids]
    check(len(earlier) == 11 and all(d < CUTOFF for _,d in earlier), "Unclassified orders")
    return amounts, earlier


def audit_plan(plan, orders, lots):
    consumed, fills = Counter(), defaultdict(Counter)
    for r in plan:
        k, lot, q = r["order_id"], r["lot_id"], r["quantity"]
        check(k in orders and lot in lots and type(q) is int and q > 0, "Invalid allocation")
        d = orders[k]["ship_by"]
        l = lots[lot]
        check(l["available_on"] <= d and (date.fromisoformat(l["expires_on"]) -
              date.fromisoformat(d)).days > 21, "Ineligible lot or boundary")
        consumed[lot] += q
        check(consumed[lot] <= l["quantity"], "Lot overdrawn")
        fills[k][l["sku"]] += q
    check(all(dict(v) == orders[k]["demand"] for k, v in fills.items()), "Incomplete BOM")
    return set(fills)


def project(folder, dataset):
    snapshot = read(folder / "review-native.json")
    paired = read(Path(__file__).resolve().parents[1] / "judge-demo/receipts/paired-promises.json")
    verify(snapshot, dataset, paired)
    packet = build_packet(snapshot, dataset, paired)
    snap = packet["snapshot"]
    orders = {r["id"]: r for r in snap["orders"]}
    receipt = paired["receipt"]
    check(paired["physical_expiry_confirmed"] is False and receipt["expires_on"] == "2027-01-13" and
          receipt["quantity"] == 117 and not paired["policy"]["accept_day_21"], "Case changed")
    stock = {**snap, "lots": snap["lots"] + [receipt]}
    lots = {l["id"]: l for l in stock["lots"]}
    check(len(lots) == len(stock["lots"]) == 120, "Lot identity mismatch")
    fixed = allocate(snap, priority_sku=PRIORITY_SKU)
    remain = set(orders) - {l["order_id"] for l in fixed}
    fefo = fixed + allocate(residual_snapshot(stock, fixed, remain), priority_sku=PRIORITY_SKU)
    plan = paired["alternative"]["allocations"]
    f = audit_plan(fefo, orders, lots)
    p = audit_plan(plan, orders, lots)
    check(f == original_fefo_ids(snap, receipt) and (len(p), len(p & f), len(f - p)) == (131,123,3),
          "Receipt mismatch")
    check(len({key[:8] for key in orders}) == len(orders) and
          len({key[:8] for key in lots}) == len(lots), "Short ID collision")
    summary, changes, trace = [], [], []
    for k, o in sorted(orders.items(), key=lambda x:(x[1]["ship_by"], x[0])):
        flag = "Shared" if k in p & f else "Added" if k in p else "Displaced" if k in f else "Outside both"
        summary.append([k, k[:8], o["ship_by"], flag, int(k in p), int(k in f), packet["baskets"][k], int(k in packet["protected"])])
        if k in p ^ f:
            changes.append([k, k[:8], o["ship_by"], flag, packet["baskets"][k]])
    for name, allocation in [("Plan", plan), ("FEFO", fefo)]:
        for row in allocation:
            key, lid = row["order_id"], row["lot_id"]
            lot = lots[lid]
            assumed = lid == receipt["id"]
            trace.append([key, name, lot["sku"], "Assumed" if assumed else lid[:8], lid,
                          lot["expires_on"], row["quantity"]])
    inventory = [[l["id"], l["sku"], l["quantity"], l["expires_on"],
                  int(CUTOFF < l["expires_on"] <= "2027-01-01"), int(l["expires_on"] > CUTOFF)]
                 for l in snap["lots"]]
    lines, early = order_facts(dataset, read(folder / "review-lines.json"), set(orders))
    check(not read(folder / "review-ship.json"), "Review new shipment evidence")
    supply = supplier_facts(read(folder / "review-supply.json"))
    return {"Methods": [["Plan"], ["FEFO"]], "Orders": summary, "Swaps": changes, "Trace": trace, "Stock": inventory,
            "Parts": [[p] for p in sorted({r[1] for r in inventory + supply})],
            "Sales": lines, "Earlier": early, "Receipts": supply}
