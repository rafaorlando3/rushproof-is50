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
import json
from datetime import date, timedelta
from pathlib import Path
import sys

RUNTIME = Path("/proof/runtime")
LEAD_SUPPLIER = "SUP-0005"  # ships the PART001 receipt that the short-stock decision depends on (context.json)


class BuildRefused(ValueError):
    pass


def _need(condition, message):
    if not condition:
        raise BuildRefused(message)


def build(tasks, context, workqueue, opened, decided, alternative=None):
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
    for r in recorded:
        _need(r["step"] == "decided" and r["issue"]["status"] == "closed" and r["issue"]["resolutionUser"] == "Sam",
              f"option {r.get('option')} was not closed by Sam in SCO")
        _need(r["issue"]["uid"] == issue["uid"] and r["facts"] == facts, "recorded runs disagree on the facts")
        _need((r["issue"]["resolutionNote"] or "").startswith(f"Option {r['option']}:"), "resolution note names another option")
    _need(len({r["option"] for r in recorded}) == len(recorded), "the same option was recorded twice")
    as_of = date.fromisoformat(tasks["as_of"])
    monday = as_of + timedelta(days=(7 - as_of.weekday()) % 7 or 7)
    weather = tasks["weather"]
    return {
        "format": "rushproof_sam_monday_v1", "as_of": tasks["as_of"], "monday": monday.isoformat(), "warehouse": tasks["warehouse"],
        "snapshot_sha256": tasks["snapshot_sha256"], "live": False,
        "call": {"supplier": lead["supplier_name"], "on_time": lead["on_time"], "delivered": lead["eligible"],
                 "all_on_time": overall["on_time"], "all_delivered": overall["eligible"],
                 "truck": {"sku": context["sku"], "units": lead_truck["quantity"], "eta": lead_truck["eta"]}},
        "pack": {"part": tasks["lot"]["part"], "day": switch[1]["ship"], "from": {"id": excluded["id"],
                 "days_left": excluded["days_left"]}, "to": {"id": switch[1]["id"], "days_left": switch[1]["days_left"]},
                 "rule_days": tasks["lot"]["strict_over_days"]},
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
            "recorded": [{"option": r["option"], "issue": {k: r["issue"][k] for k in
                          ("uid", "status", "resolutionUser", "resolutionNote", "processName")}} for r in recorded],
        },
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--tasks", required=True, help="sco-tasks-snapshot.json path, or - for stdin")
    parser.add_argument("--context", required=True, help="judge-demo/context.json path")
    parser.add_argument("--alternative", help="shortage-decided.json of a second clean run that recorded the other option")
    args = parser.parse_args(argv)
    try:
        tasks = json.load(sys.stdin if args.tasks == "-" else open(args.tasks, encoding="utf-8"))
        read = lambda name: json.loads((RUNTIME / name).read_text(encoding="utf-8"))
        context = json.loads(Path(args.context).read_text(encoding="utf-8"))
        alternative = json.loads(Path(args.alternative).read_text(encoding="utf-8")) if args.alternative else None
        out = build(tasks, context, read("workqueue-verified.json"), read("shortage-opened.json"),
                    read("shortage-decided.json"), alternative)
    except (BuildRefused, OSError, ValueError, KeyError) as error:
        print(f"Sam's Monday not built: {error}", file=sys.stderr)
        return 1
    print(json.dumps(out, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
