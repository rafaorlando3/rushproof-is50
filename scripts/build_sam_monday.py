"""Build judge-demo/receipts/sam-monday.json: the four Monday cards and the short-stock decision.

Every value comes from a native SCO run (inside the RushProof container) and is cross-checked against the saved
SCO checks the judge demo already publishes (judge-demo/receipts/sco-tasks-snapshot.json). A difference stops the
build with its reason. The online demo replays this file; nothing in it is typed by hand.

  docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.build_sam_monday \
      --tasks - --context /tmp/context.json < judge-demo/receipts/sco-tasks-snapshot.json \
      > judge-demo/receipts/sam-monday.json   (copy judge-demo/context.json to /tmp/context.json first)
"""
from __future__ import annotations

import argparse
import csv
from hashlib import sha256
import json
from datetime import date, timedelta
from pathlib import Path
import sys

RUNTIME = Path("/proof/runtime")
DATASET = Path(__file__).resolve().parents[1] / "dataset"
LEAD_SUPPLIER = "SUP-0005"  # ships the PART001 receipt that the short-stock decision depends on (context.json)


class BuildRefused(ValueError):
    pass


def _need(condition, message):
    if not condition:
        raise BuildRefused(message)


def supplier_control(dataset=DATASET, as_of="2026-12-11"):
    """p-chart of supplier on-time by committed day, from the pinned official CSV."""
    from rushproof.dock_inputs import CSV_PINS
    from rushproof.supplier_control import control_chart
    raw = (Path(dataset) / "supplyShipments.csv").read_bytes()
    _need(sha256(raw).hexdigest() == CSV_PINS["supplyShipments.csv"], "supplyShipments.csv differs from the pinned file")
    rows = list(csv.DictReader(raw.decode("utf-8-sig").splitlines()))
    return control_chart(rows, as_of)


def current_periods():
    """Week and horizon of the short-stock decision, computed by the same code that opens the SCO issue."""
    from scripts import native_shortage_issue as nsi
    try:
        return nsi.shortage_facts(*nsi.load_inputs())
    except nsi.ShortageRefused as error:
        raise BuildRefused(f"short-stock facts: {error}") from None


def shelf_lots(part, warehouse, on_day, dataset=DATASET):
    """Every lot of the part in the warehouse with its days left on the switch day, from the official CSV."""
    raw = (Path(dataset) / "productInventory.csv").read_bytes()
    rows = [r for r in csv.DictReader(raw.decode("utf-8-sig").splitlines())
            if r["ProductId"] == part and r["LocationId"] == warehouse]
    _need(rows, f"no {part} lots in {warehouse}")
    day = date.fromisoformat(on_day)
    lots = []
    for r in rows:
        expires = date.fromisoformat(r["ExpirationDate"][:10])
        qty = float(r["Quantity"])
        _need(qty > 0 and qty.is_integer(), f"lot {r['id'][:8]} has quantity {r['Quantity']}")
        lots.append({"id": r["id"][:8], "units": int(qty), "expires": expires.isoformat(), "days_left": (expires - day).days})
    _need(len({l["id"] for l in lots}) == len(lots), "two lots share the same short id")
    lots.sort(key=lambda l: (l["expires"], l["id"]))
    return {"lots": lots, "sha256": sha256(raw).hexdigest()}


def _digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def check_recorded(tasks, context, paired, opened, run):
    """Every field the screen shows from a recorded SCO run, bound to the inputs (Sol 17/12 15h36: the old checks let
    30 of 33 edited runs through). Raises BuildRefused naming the first field that does not hold."""
    _need(opened["step"] == "opened" and opened["option"] is None and opened["issue"]["status"] == "open",
          "the opened receipt is not an open issue without a choice")
    _need(run["step"] == "decided" and run["issue"]["status"] == "closed", "the run is not a closed decision")
    _need(type(run["option"]) is int and run["option"] in (1, 2), f"option {run['option']!r} is not the integer 1 or 2")
    _need(run["facts"] == opened["facts"] and run["scenarios"] == opened["scenarios"],
          "facts or scenarios changed between opening and deciding")
    _need(run["analysis"] == opened["analysis"] and (run["analysis"] or {}).get("status") == "completed",
          "the SCO analysis differs or did not complete")
    facts = run["facts"]
    uid = "IS50-SHORTAGE-" + _digest(facts)[:22]
    _need(run["issue"]["uid"] == uid == opened["issue"]["uid"], "the issue uid does not match its facts")
    _need(_digest(paired) == facts["sources"]["paired_receipt_sha256"], "the paired receipt differs from the one decided on")
    _need(tasks["snapshot_sha256"] == paired["snapshot_sha256"], "the SCO checks come from another snapshot")
    _need(facts["as_of"] == tasks["as_of"] and tasks["live"] is False, "the run is from another day or a live snapshot")
    _need(all(r["reserved"] is False and r["shipped"] is False for r in (opened, run)), "a run reserved or shipped stock")
    policy = paired["policy"]
    _need(tasks["lot"]["strict_over_days"] == policy["minimum_days"] and policy["id"] == "strict"
          and paired["physical_expiry_confirmed"] is False, "the lot rule differs from the strict rule decided on")
    _need(context["native_lead"]["quantity"] == paired["receipt"]["quantity"] and context["sku"] == paired["receipt"]["sku"],
          "the guided receipt differs from the paired receipt")
    _need(facts["plan"]["orders"] == len({a["order_id"] for a in paired["alternative"]["allocations"]})
          and facts["fefo"]["orders"] == paired["fefo_orders"], "order counts differ from the paired receipt")
    _need(len(facts["waiting"]) == paired["fefo_orders"] - paired["alternative"]["kept_fefo"],
          "the waiting orders differ from the paired receipt")
    for n, key in enumerate(("plan", "fefo"), 1):
        row, f = run["scenarios"][n - 1], facts[key]
        _need(row == {"option": str(n), "name": f["name"], "recommended": int(n == 1), "revenue": f["revenue"]},
              f"SCO scenario {n} differs from the facts")
    chosen = facts["plan" if run["option"] == 1 else "fefo"]
    _need(run["issue"]["resolutionNote"] == f"Option {run['option']}: {chosen['name']}. {chosen['description']}",
          "the resolution note is not the chosen option's note")
    _need(run["issue"]["resolutionUser"] == "Sam", "the decision is not recorded as Sam's")


def build(tasks, context, workqueue, opened, decided, alternative=None, control=None, shelf=None, periods=None,
          paired=None):
    lead_truck = context["native_lead"]
    _need(lead_truck["supplier_id"] == LEAD_SUPPLIER, "the guided receipt comes from another supplier")
    perf = workqueue["supplier_performance"]
    overall = perf["overall"]
    _need([overall["on_time"], overall["eligible"]] == [tasks["supplier"]["on_time"], tasks["supplier"]["delivered"]],
          "supplier KPI differs between the native run and the saved SCO checks")
    _need(tasks["dashboard"]["kpi"] == [overall["on_time"], overall["eligible"]], "dashboard KPI differs")
    lead = [s for s in perf["suppliers"] if s["supplier_id"] == LEAD_SUPPLIER]
    _need(len(lead) == 1, f"{LEAD_SUPPLIER} is missing from the supplier KPI")
    lead = lead[0]
    others = [x for x in perf["suppliers"] if x["supplier_id"] != LEAD_SUPPLIER and x["eligible"]]
    best = max(others, key=lambda x: (x["on_time"] / x["eligible"], x["supplier_id"]))
    backup = {"supplier": best["supplier_name"], "on_time": best["on_time"], "delivered": best["eligible"]}
    if control is not None:
        _need(control["as_of"] == tasks["as_of"], "control chart as-of differs from the SCO checks")
    switch = tasks["lot"]["switch"]
    excluded = tasks["excluded_at_switch"]
    _need(len(switch) == 2 and excluded["id"] == switch[0]["id"] and not excluded["eligible"],
          "the lot switch does not match the saved next-lot check")
    _need(opened["step"] == "opened" and decided["step"] == "decided", "shortage receipts are not open and decide")
    _need(opened["issue"]["uid"] == decided["issue"]["uid"], "open and decide name different SCO issues")
    issue = decided["issue"]
    _need(issue["status"] == "closed" and issue["resolutionUser"] == "Sam", "the SCO issue was not closed by Sam")
    facts = decided["facts"]
    _need([s["name"] for s in decided["scenarios"]] == [facts["plan"]["name"], facts["fefo"]["name"]],
          "saved scenarios differ from the verified facts")
    recorded = [decided] + ([alternative] if alternative else [])
    _need(paired is not None, "the paired receipt is required to check the recorded runs")
    for r in recorded:
        check_recorded(tasks, context, paired, opened, r)
        _need(r["step"] == "decided" and r["issue"]["status"] == "closed" and r["issue"]["resolutionUser"] == "Sam",
              f"option {r.get('option')} was not closed by Sam in SCO")
        _need(r["issue"]["uid"] == issue["uid"] and r["facts"] == facts, "recorded runs disagree on the facts")
        _need((r["issue"]["resolutionNote"] or "").startswith(f"Option {r['option']}:"), "resolution note names another option")
    _need(len({r["option"] for r in recorded}) == len(recorded), "the same option was recorded twice")
    if shelf is not None:
        by_id = {l["id"]: l for l in shelf["lots"]}
        for side in (excluded, switch[1]):
            _need(side["id"] in by_id, f"lot {side['id']} is missing from productInventory.csv")
        _need(by_id[excluded["id"]]["days_left"] == excluded["days_left"] and
              by_id[switch[1]["id"]]["days_left"] == switch[1]["days_left"],
              "shelf days left differ from the saved next-lot check")
    if periods is not None:
        # Fresh facts from the same snapshot and CSVs: the counts the recorded runs decided on must be identical.
        fresh = periods
        for side in ("plan", "fefo"):
            _need({k: fresh[side][k] for k in ("orders", "baskets", "revenue", "added", "removed")} ==
                  {k: facts[side][k] for k in ("orders", "baskets", "revenue", "added", "removed")},
                  f"{side} counts differ between the recorded run and the current inputs")
        _need([w["order_id"] for w in fresh["waiting"]] == [w["order_id"] for w in facts["waiting"]],
              "waiting orders differ between the recorded run and the current inputs")
        week = fresh["week"]
        _need(0 <= week["plan"] <= week["orders"] and 0 <= week["fefo"] <= week["orders"], "week counts out of range")
    as_of = date.fromisoformat(tasks["as_of"])
    monday = as_of + timedelta(days=(7 - as_of.weekday()) % 7 or 7)
    weather = tasks["weather"]
    _need(periods is None or periods["week"]["start"] == monday.isoformat(), "the decision week does not start on Monday")
    return {
        "format": "rushproof_sam_monday_v1", "as_of": tasks["as_of"], "monday": monday.isoformat(), "warehouse": tasks["warehouse"],
        "snapshot_sha256": tasks["snapshot_sha256"], "live": False,
        "call": {"supplier": lead["supplier_name"], "on_time": lead["on_time"], "delivered": lead["eligible"],
                 "all_on_time": overall["on_time"], "all_delivered": overall["eligible"],
                 "truck": {"sku": context["sku"], "units": lead_truck["quantity"], "eta": lead_truck["eta"]},
                 "backup": backup, "control": control},
        "pack": {"part": tasks["lot"]["part"], "day": switch[1]["ship"], "from": {"id": excluded["id"],
                 "days_left": excluded["days_left"]}, "to": {"id": switch[1]["id"], "days_left": switch[1]["days_left"]},
                 "rule_days": tasks["lot"]["strict_over_days"],
                 **({"lots": shelf["lots"], "lots_sha256": shelf["sha256"]} if shelf else {})},
        "check": {"threshold_pct": weather["threshold_pct"], "window_minutes": weather["window_minutes"],
                  "scope": weather["scope"], "stock_action": weather["stock_action"]},
        "dashboard": {"open_alerts": tasks["dashboard"]["open_advisories"]},
        "decide": {
            "issue": issue["uid"], "question": f"Pack {facts['plan']['orders']} or {facts['fefo']['orders']} orders?",
            "open_orders": facts["open_orders"],
            "options": [
                {"option": 1, "orders": facts["plan"]["orders"], "name": facts["plan"]["name"], "recommended": True,
                 "gain": facts["plan"]["orders"] - facts["fefo"]["orders"]},
                {"option": 2, "orders": facts["fefo"]["orders"], "name": facts["fefo"]["name"], "recommended": False},
            ],
            "waiting": [{"store": w["store"], "ship_by": w["ship_by"], "baskets": w["baskets"]} for w in facts["waiting"]],
            "expiry_assumed": True,
            "assumption": {"sku": paired["receipt"]["sku"], "units": paired["receipt"]["quantity"],
                           "expires_on": paired["receipt"]["expires_on"], "confirmed": paired["physical_expiry_confirmed"],
                           "rule_days": paired["policy"]["minimum_days"]},
            **({"week": periods["week"], "horizon": periods["horizon"]} if periods else {}),
            "recorded": [{"option": r["option"], "issue": {k: r["issue"][k] for k in
                          ("uid", "status", "resolutionUser", "resolutionNote", "processName")}} for r in recorded],
        },
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--tasks", required=True, help="sco-tasks-snapshot.json path, or - for stdin")
    parser.add_argument("--context", required=True, help="judge-demo/context.json path")
    parser.add_argument("--alternative", help="shortage-decided.json of a second clean run that recorded the other option")
    parser.add_argument("--opened", help="shortage-opened.json to use instead of the runtime one")
    parser.add_argument("--decided", help="shortage-decided.json to use instead of the runtime one")
    args = parser.parse_args(argv)
    try:
        tasks = json.load(sys.stdin if args.tasks == "-" else open(args.tasks, encoding="utf-8"))
        read = lambda name: json.loads((RUNTIME / name).read_text(encoding="utf-8"))
        context = json.loads(Path(args.context).read_text(encoding="utf-8"))
        alternative = json.loads(Path(args.alternative).read_text(encoding="utf-8")) if args.alternative else None
        path_or = lambda given, name: json.loads(Path(given).read_text(encoding="utf-8")) if given else read(name)
        paired = json.loads((Path(__file__).resolve().parents[1] / "sco" / "receipts" / "paired-promises.json").read_text())
        out = build(tasks, context, read("workqueue-verified.json"), path_or(args.opened, "shortage-opened.json"),
                    path_or(args.decided, "shortage-decided.json"), alternative, supplier_control(as_of=tasks["as_of"]),
                    shelf_lots(tasks["lot"]["part"], tasks["warehouse"], tasks["lot"]["switch"][1]["ship"]),
                    current_periods(), paired)
    except (BuildRefused, OSError, ValueError, KeyError) as error:
        print(f"Sam's Monday not built: {error}", file=sys.stderr)
        return 1
    print(json.dumps(out, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
