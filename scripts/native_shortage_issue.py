"""Sam's short-stock decision as a native SCO issue: open, analyse with two action scenarios, decide.

Runs inside the RushProof Compose container (next to IRIS). Every step goes through SCO itself:

  open     POST /api/SC/scdata/v1/issues           the issue carries the verified facts in issueData
           POST /api/SC/scbi/v1/runissueanalysis   Queue Issue Analysis routes it to RushProof.BP.ShortageAnalysis,
                                                   which writes two action scenarios (RushProof plan, FEFO)
  decide   POST /api/SC/scbi/v1/closeissue         closed by the SCO user "Sam" with the chosen option

The facts come only from the pinned paired receipt, re-verified against the native SCO snapshot and the official
CSVs (scripts.verify_paired_units.verify). Any divergence, timeout or HTTP error stops with its reason; nothing is
shipped, reserved or promised. The SCO workflow task API is not used on purpose: four open SCO bug reports
(sco-bug-reports #11, #24, #59, #84) can leave an issue stuck after a workflow decision. Closing with the chosen
option keeps the decision, the user and the time in SCO without that risk.

CLI (inside the container, from /opt/rushproof):
  python3 -m scripts.native_shortage_issue open   [--json]
  python3 -m scripts.native_shortage_issue status [--json]
  python3 -m scripts.native_shortage_issue decide --option 1|2 [--json]
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import csv
from datetime import date, timedelta
from hashlib import sha256
import json
from pathlib import Path
import re
import secrets
from threading import Lock
import subprocess
import sys
import time

from rushproof.dock_inputs import PacketRefused, build_packet
from scripts.verify_dock_example import original_fefo_ids, read_json
from scripts.verify_paired_units import UnitsRefused, verify

ROOT = Path(__file__).resolve().parents[1]
DATASET = ROOT / "dataset"
SNAPSHOT = Path("/proof/runtime/snapshot.json")
PAIRED = ROOT / "sco" / "receipts" / "paired-promises.json"
RECEIPT_DIR = Path("/proof/runtime")

FORMAT = "rushproof_shortage_issue_v1"
PROCESS = "RushProof.BP.ShortageAnalysis"
PREFIX = "IS50-SHORTAGE-"
BASE = "http://127.0.0.1:52773/api/SC"
CLASSES = ("RushProof.ShortageDecision.cls", "RushProof.BP.ShortageAnalysis.cls")
ANALYSIS_TIMEOUT = 150
CLOSE_ATTEMPTS = 8          # closeissue tries while SCO still answers 500 on an open issue
CLOSE_RETRY_SECONDS = 6
SAM = "Sam"
ISSUE_KEYS = ("uid", "status", "resolutionType", "resolutionUser", "resolutionNote", "closeTime", "processName")


class ShortageRefused(RuntimeError):
    """A step could not be verified. The message names the step and the cause."""


def _need(condition, message):
    if not condition:
        raise ShortageRefused(message)


# ---------------------------------------------------------------- facts (pure, unit-tested)

def _rows(dataset, name):
    with (Path(dataset) / name).open(newline="", encoding="utf-8-sig") as stream:
        return list(csv.DictReader(stream))


def _short_date(value):
    day = date.fromisoformat(value)
    return f"{day.strftime('%b')} {day.day}"


def shortage_facts(snapshot, dataset, paired):
    """Verified facts for the decision. Raises ShortageRefused with the cause on any divergence."""
    try:
        units = verify(snapshot, dataset, paired)
        packet = build_packet(snapshot, dataset, paired)
    except (UnitsRefused, PacketRefused) as error:
        raise ShortageRefused(f"paired plan not verified: {error}") from None
    plan_ids = {line["order_id"] for line in paired["alternative"]["allocations"]}
    fefo_ids = original_fefo_ids(packet["snapshot"], paired["receipt"])
    waiting_ids, added_ids = fefo_ids - plan_ids, plan_ids - fefo_ids
    _need(len(plan_ids) == units["paired"]["orders"] and len(fefo_ids) == units["fefo"]["orders"],
          "order sets differ from the verified units receipt")
    _need(len(waiting_ids) == units["removed"]["orders"] and len(added_ids) == units["added"]["orders"],
          "waiting or added orders differ from the verified units receipt")

    ship_by = {order["id"]: order["ship_by"] for order in snapshot["orders"]}
    stores = {row["ID"]: row["Name"] for row in _rows(dataset, "customers.csv")}
    orders = {row["ID"]: row for row in _rows(dataset, "salesOrders.csv")}
    baskets = packet["baskets"]
    _need(all(i in orders and orders[i]["CustomerId"] in stores for i in plan_ids | fefo_ids),
          "an order or its store is missing from the official CSVs")

    def revenue(ids):
        return round(sum(float(orders[i]["OrderValue"]) for i in ids), 2)

    waiting = sorted(({"order_id": i, "store": stores[orders[i]["CustomerId"]], "ship_by": ship_by[i],
                       "baskets": baskets[i]} for i in waiting_ids), key=lambda w: (w["ship_by"], w["order_id"]))
    open_orders = units["snapshot"]["orders"]
    gain = len(plan_ids) - len(fefo_ids)
    # Periods by committed ship date (a deadline, not a shipping date). The +gain holds over the whole horizon;
    # in Monday's week the plan completes fewer orders, because the three earlier orders wait. Both are stated.
    as_of = date.fromisoformat(snapshot["as_of"])
    monday = as_of + timedelta(days=(7 - as_of.weekday()) % 7 or 7)
    sunday = monday + timedelta(days=6)
    end = max(ship_by[o["id"]] for o in snapshot["orders"])
    in_week = {i for i, d in ship_by.items() if monday.isoformat() <= d <= sunday.isoformat()}
    week = {"start": monday.isoformat(), "end": sunday.isoformat(), "orders": len(in_week),
            "plan": len(plan_ids & in_week), "fefo": len(fefo_ids & in_week)}
    horizon = {"start": snapshot["as_of"], "end": end}
    when = ", ".join(f"{w['store']} {_short_date(w['ship_by'])}" for w in waiting)
    expiry = _short_date(paired["receipt"]["expires_on"])
    plan = {
        "name": f"Pack {len(plan_ids)} orders (RushProof)",
        "description": (f"+{gain} orders by {_short_date(end)}. Due by {_short_date(week['end'])}: {week['plan']} vs "
                        f"{week['fefo']}. Waiting: {when}. Check {paired['receipt']['sku']} label ({expiry})."),
        "orders": len(plan_ids), "baskets": units["paired"]["units"], "revenue": revenue(plan_ids),
        "added": len(added_ids), "removed": 0, "days": 0,
    }
    fefo = {
        "name": f"Keep FEFO: {len(fefo_ids)} orders",
        "description": (f"Every earlier promise holds. {gain} fewer orders by {_short_date(end)}. "
                        f"Due by {_short_date(week['end'])}: {week['fefo']} vs {week['plan']}."),
        "orders": len(fefo_ids), "baskets": units["fefo"]["units"], "revenue": revenue(fefo_ids),
        "added": 0, "removed": len(waiting), "days": 0,
    }
    facts = {
        "format": FORMAT, "as_of": snapshot["as_of"], "open_orders": open_orders,
        "cause": (f"Current stock cannot complete all {open_orders} open orders by {_short_date(end)}. "
                  "The two plans differ in which orders ship first."),
        "recommendation": (f"Pack {plan['orders']} orders if the {len(waiting)} earlier dates can move: +{gain} by "
                           f"{_short_date(end)}, {week['fefo'] - week['plan']} fewer due by {_short_date(week['end'])}. "
                           "If any is firm, keep FEFO."),
        "week": week, "horizon": horizon,
        "plan": plan, "fefo": fefo, "waiting": waiting,
        "sources": {**units["sources"], "units_format": units["format"]},
    }
    _need(plan["orders"] - fefo["orders"] == plan["added"] - fefo["removed"], "order arithmetic does not reconcile")
    _need(len(facts["recommendation"]) <= 128, f"recommendation needs {len(facts['recommendation'])} characters, SCO keeps 128")
    return facts


def facts_uid(facts):
    return PREFIX + sha256(json.dumps(facts, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:22]


ISSUE_DATA_MAX = 512  # SC.Data.Issue.issueData MAXLEN


def issue_data(facts):
    """The part of the facts that the SCO analysis needs, within SCO's 512-character field."""
    keep = ("name", "description", "orders", "revenue")
    data = {"format": FORMAT, "open_orders": facts["open_orders"],
            "plan": {**{k: facts["plan"][k] for k in keep}, "added": facts["plan"]["added"]},
            "fefo": {**{k: facts["fefo"][k] for k in keep}, "removed": facts["fefo"]["removed"]}}
    text = json.dumps(data, separators=(",", ":"))
    _need(len(text) <= ISSUE_DATA_MAX, f"issue data needs {len(text)} characters, SCO keeps {ISSUE_DATA_MAX}")
    _need(all(len(facts[o]["name"]) <= 64 for o in ("plan", "fefo")), "an option name is longer than SCO keeps (64)")
    return text


def issue_body(facts):
    return {
        "uid": facts_uid(facts), "status": "open", "triggerType": "API", "processName": PROCESS,
        "impactedObjectType": "Location", "impactedObjectId": "LOC-WARE-001",
        "description": (f"Short stock: pack {facts['plan']['orders']} or {facts['fefo']['orders']} orders by "
                        f"{_short_date(facts['horizon']['end'])}?"),
        "issueCategory": "Shortage", "severity": 2, "urgency": 2,
        "issueData": issue_data(facts),
    }


def check_scenarios(facts, rows):
    """Compare the scenarios SCO saved with the facts. rows: (optionNumber, optionName, recommended, costImpact)."""
    expected = [("1", facts["plan"]["name"], 1, facts["plan"]["revenue"]),
                ("2", facts["fefo"]["name"], 0, facts["fefo"]["revenue"])]
    got = sorted((str(r[0]), r[1], int(r[2]), round(float(r[3]), 2)) for r in rows)
    _need(got == expected, f"SCO saved different scenarios: {got} instead of {expected}")


# ---------------------------------------------------------------- SCO calls (in container)

def _run(args, *, stdin="", timeout=40):
    try:
        done = subprocess.run(args, input=stdin, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ShortageRefused(f"{args[0]} did not answer within {timeout} s") from None
    if done.returncode:
        raise ShortageRefused(f"{args[0]} failed ({done.returncode}): {(done.stderr or done.stdout).strip()[:300]}")
    return done.stdout


def iris(source, marker, namespace="SC"):
    out = _run(["iris", "session", "IRIS", "-U", namespace], stdin=source + "\nhalt\n", timeout=60)
    lines = [line.strip() for line in out.splitlines()]
    errors = [line for line in lines if line.startswith(("ERROR", "<")) or "ERROR #" in line]
    _need(not errors, f"IRIS refused: {' | '.join(errors)[:400]}")
    _need(marker in lines, f"IRIS did not confirm {marker}: {' | '.join(lines[-6:])[:400]}")
    return lines


def sql(query, *params):
    from sco.terminal import TerminalConfig, TerminalSQLClient
    return TerminalSQLClient(TerminalConfig.in_container()).query(query, list(params))


def install():
    """Compile the analysis classes and add the process to the SCO production. Idempotent."""
    for name in CLASSES:
        source = ROOT / "sco" / "iris" / name
        _need(source.is_file(), f"missing {source}")
    loads = "\n".join(
        f'set sc=$system.OBJ.Load("{ROOT / "sco" / "iris" / name}","ck-d") '
        f'if $system.Status.IsError(sc) write "ERROR ",$system.Status.GetErrorText(sc),! halt'
        for name in CLASSES)
    iris(loads + f'''
set prod=##class(Ens.Config.Production).%OpenId("SC.Core.BP.SCDefaultProduction")
if '$isobject(prod) write "ERROR SCO production not found",! halt
set found=0 for i=1:1:prod.Items.Count() if prod.Items.GetAt(i).Name="{PROCESS}" set found=1
if 'found {{ set item=##class(Ens.Config.Item).%New(), item.Name="{PROCESS}", item.ClassName="{PROCESS}", item.PoolSize=1, item.Enabled=1 do prod.Items.Insert(item) set sc=prod.%Save() if $system.Status.IsError(sc) write "ERROR ",$system.Status.GetErrorText(sc),! halt }}
if '##class(Ens.Director).IsItemEnabled("{PROCESS}")||'$data(^Ens.Runtime("ConfigItem","{PROCESS}")) {{ set sc=##class(Ens.Director).UpdateProduction(30) if $system.Status.IsError(sc) write "ERROR ",$system.Status.GetErrorText(sc),! halt }}
write "IS50_SHORTAGE_INSTALLED",!''', "IS50_SHORTAGE_INSTALLED")


ROLES = "SC_SC_API_CRUD,SC_SC_API_Analytics"


def transient_login(name):
    """A login name no one else uses: the role name plus 8 random hex digits (Sam3fa2c1d0)."""
    return f"{name}{secrets.token_hex(4)}"


@contextmanager
def sco_user(name, purpose):
    """A transient SCO API user with SCO's own API roles, under a fresh unique login. Removed afterwards even when the
    step fails. Never touches an existing account: if the login exists, creation stops (no delete, no overwrite),
    and cleanup removes only the account this call created (same login and the RushProof marker it was given)."""
    login = transient_login(name)
    _need(re.fullmatch(r"[A-Za-z]{2,24}[0-9a-f]{8}", login), f"unexpected transient login {login!r}")
    secret = "Q!1" + secrets.token_hex(24)
    marker = f"RushProof transient: {purpose}"
    iris(f'''
if ##class(Security.Users).Exists("{login}") write "ERROR login already exists",! halt
set sc=##class(Security.Users).Create("{login}","{ROLES}","{secret}","{marker}","SC","","",0,1) if $system.Status.IsError(sc) write "ERROR ",$system.Status.GetErrorText(sc),! halt
write "IS50_SHORTAGE_USER_READY",!''', "IS50_SHORTAGE_USER_READY", "%SYS")
    try:
        yield login, secret
    finally:
        iris(f'''
if ##class(Security.Users).Exists("{login}",.u) if u.FullName="{marker}" set sc=##class(Security.Users).Delete("{login}")
write "IS50_SHORTAGE_USER_REMOVED",!''', "IS50_SHORTAGE_USER_REMOVED", "%SYS")


def post(credentials, path, body, method="POST"):
    """Send JSON to SCO. Returns (status, parsed body). The full body is kept in the error on failure."""
    user, secret = credentials
    payload = json.dumps(body, separators=(",", ":"))
    config = (f'url = "{BASE}{path}"\nuser = "{user}:{secret}"\nheader = "Content-Type: application/json"\n'
              f'request = "{method}"\ndata-binary = {json.dumps(payload)}\n')
    out = _run(["curl", "-sS", "--max-time", "20", "--write-out", "\n%{http_code}", "--config", "-"], stdin=config)
    text, code = out.rsplit("\n", 1)
    try:
        parsed = json.loads(text) if text.strip() else None
    except json.JSONDecodeError:
        parsed = text
    return int(code), parsed


def read_issue(uid):
    rows = sql("SELECT uid, status, resolutionType, resolutionUser, resolutionNote, closeTime, processName "
               "FROM SC_Data.Issue WHERE uid = ?", uid)
    _need(len(rows) <= 1, f"SCO has {len(rows)} issues with uid {uid}")
    return {key: rows[0].get(key) for key in ISSUE_KEYS} if rows else None


def read_analysis(uid):
    """Latest SCO analysis of the issue and its scenarios, read through the SCO classes (the list is not in SQL)."""
    lines = iris(f'''
set out=##class(%DynamicObject).%New(), out.scenarios=##class(%DynamicArray).%New()
set rs=##class(%SQL.Statement).%ExecDirect(,"SELECT TOP 1 a.ID FROM SC_Core_Data_Internal.IssueAnalysis a JOIN SC_Data.Issue i ON a.issueId = i.ID WHERE i.uid = ? ORDER BY a.ID DESC","{uid}")
if rs.%Next() {{ set a=##class(SC.Core.Data.Internal.IssueAnalysis).%OpenId(rs.%Get("ID")) set out.status=a.status, out.message=a.statusMessage, out.recommendation=a.recommendation for k=1:1:a.scenarios.Count() {{ set s=a.scenarios.GetAt(k) do out.scenarios.%Push([(s.optionNumber),(s.optionName),(s.recommended),(+s.costImpact)]) }} }}
write "IS50_JSON ",out.%ToJSON(),!
write "IS50_ANALYSIS_READ",!''', "IS50_ANALYSIS_READ")
    data = json.loads(next(line for line in lines if line.startswith("IS50_JSON "))[len("IS50_JSON "):])
    if "status" not in data:
        return None, []
    return (None, data["status"], data.get("message"), data.get("recommendation")), data["scenarios"]


def load_inputs(snapshot_path=SNAPSHOT, dataset=DATASET, paired_path=PAIRED):
    _need(Path(snapshot_path).is_file(), "the native SCO snapshot is not ready yet; wait until RushProof is healthy")
    with open(snapshot_path, "rb") as stream:
        snapshot = read_json(stream, 2 * 1024 * 1024)
    with open(paired_path, "rb") as stream:
        paired = read_json(stream, 512 * 1024)
    return snapshot, dataset, paired


def open_issue(clock=time.monotonic, sleep=time.sleep):
    facts = shortage_facts(*load_inputs())
    body = issue_body(facts)
    uid = body["uid"]
    install()
    existing = read_issue(uid)
    if existing is not None and existing["status"] == "closed":
        # Repeated open (every container start): the issue is already decided. Report it without rewriting the
        # opened receipt, which keeps the state SCO had when the issue was opened.
        analysis, scenarios = read_analysis(uid)
        check_scenarios(facts, scenarios)
        return _receipt("status", facts, existing, analysis, scenarios)
    with sco_user("RushProofPlanner", "RushProof shortage issue") as writer:
        if existing is None:
            status, answer = post(writer, "/scdata/v1/issues", body)
            _need(status in (200, 201), f"SCO did not create the issue (HTTP {status}): {str(answer)[:300]}")
        analysis, scenarios = read_analysis(uid)
        if not scenarios:
            status, answer = post(writer, f"/scbi/v1/runissueanalysis/{uid}", {"processName": PROCESS})
            _need(status in (200, 201, 202), f"SCO did not start the analysis (HTTP {status}): {str(answer)[:300]}")
    deadline = clock() + ANALYSIS_TIMEOUT
    while True:
        analysis, scenarios = read_analysis(uid)
        state = (analysis[1] or "").lower() if analysis else ""
        _need(state not in ("failed", "error"), f"SCO analysis failed: {analysis and analysis[2]}")
        # Scenarios are saved while SCO still reports "running custom bp"; closing the issue in that window
        # answers 500 and leaves it open (sco-bug-reports #100). The issue is ready only once SCO says completed.
        if len(scenarios) == 2 and state == "completed":
            break
        _need(clock() < deadline, f"SCO analysis not completed within {ANALYSIS_TIMEOUT} s (state {state or 'none'}, "
                                  f"{len(scenarios)} scenarios)")
        sleep(3)
    check_scenarios(facts, scenarios)
    return _receipt("opened", facts, read_issue(uid), analysis, scenarios)


def valid_option(option):
    """1 or 2 as a JSON integer. true, 1.0, "1" and 2.0 are refused: they compare equal to 1 or 2 in Python."""
    return type(option) is int and option in (1, 2)


# The local HTTP server handles multiple tabs on separate threads.
_DECISION_LOCK = Lock()


def decide(option, sleep=time.sleep):
    with _DECISION_LOCK:
        return _decide_locked(option, sleep)


def _decide_locked(option, sleep):
    _need(valid_option(option), "option must be 1 (RushProof plan) or 2 (FEFO)")
    facts = shortage_facts(*load_inputs())
    uid = facts_uid(facts)
    issue = read_issue(uid)
    _need(issue is not None, "open the issue first (python3 -m scripts.native_shortage_issue open)")
    analysis, scenarios = read_analysis(uid)
    check_scenarios(facts, scenarios)
    _need(issue["status"] == "closed" or (analysis and (analysis[1] or "").lower() == "completed"),
          f"SCO is still running the analysis ({analysis and analysis[1]}); decide when it is completed")
    chosen = facts["plan"] if option == 1 else facts["fefo"]
    comment = f"Option {option}: {chosen['name']}. {chosen['description']}"
    warnings = []
    _need(issue["uid"] == uid, f"SCO answered issue {issue['uid']!r} for {uid!r}")
    if issue["status"] == "closed":
        # Already decided: report it, never write. Only the exact note of this option by Sam counts as this decision.
        _need(issue["resolutionNote"] == comment,
              f"SCO already holds another decision: {str(issue['resolutionNote'])[:200]!r}")
        _need(issue["resolutionUser"] == SAM,
              f"SCO holds this decision without Sam as its author ({issue['resolutionUser']!r}); RushProof will not "
              "attribute a decision it did not record")
    else:
        _need(issue["status"] == "open", "SCO issue is not open for a decision")
        with sco_user(SAM, "Warehouse manager decision") as sam:
            for attempt in range(1, CLOSE_ATTEMPTS + 1):
                status, answer = post(sam, f"/scbi/v1/closeissue/{uid}", {"comment": comment})
                after = read_issue(uid)
                if after and after["uid"] == uid and after["status"] == "closed":
                    _need(after["resolutionNote"] == comment,
                          f"SCO closed the issue with another note: {str(after['resolutionNote'])[:200]!r}")
                    if status not in (200, 201, 204):
                        warnings.append(f"closeissue answered HTTP {status} but SCO kept the issue closed: {str(answer)[:200]}")
                    break
                # SCO 1.7.3 answers 500 (<UNDEFINED> statusCode in CloseIssue, sco-bug-reports #100) and may leave
                # the issue open. Still open after a 500 is retried; anything else stops with SCO's answer.
                _need(after and after["uid"] == uid and after["status"] == "open" and status == 500 and attempt < CLOSE_ATTEMPTS,
                      f"SCO did not close the issue (HTTP {status}, attempt {attempt}): {str(answer)[:300]}")
                warnings.append(f"closeissue attempt {attempt} answered HTTP {status}, issue still open; retried")
                sleep(CLOSE_RETRY_SECONDS)
            # Another client may have closed the issue after our first read.
            # Identical notes do not establish authorship. Never replace an author.
            _need(not after["resolutionUser"] or after["resolutionUser"] == SAM,
                  "SCO closed the issue under another author")
            if not after["resolutionUser"]:
                status, answer = post(sam, f"/scdata/v1/issues/{uid}", {"resolutionUser": SAM}, method="PATCH")
                _need(status in (200, 201, 204), f"SCO did not record Sam on the issue (HTTP {status}): {str(answer)[:300]}")
        issue = read_issue(uid)
    _need(issue["uid"] == uid and issue["status"] == "closed", f"SCO issue is {issue['status']} after the decision")
    _need(issue["resolutionUser"] == SAM,
          f"SCO recorded {issue['resolutionUser']!r} instead of {SAM!r} as the resolution user")
    _need(issue["resolutionNote"] == comment, f"SCO kept a different decision: {issue['resolutionNote']!r}")
    return _receipt("decided", facts, issue, analysis, scenarios, option=option, warnings=warnings)


def status():
    facts = shortage_facts(*load_inputs())
    uid = facts_uid(facts)
    issue = read_issue(uid)
    analysis, scenarios = read_analysis(uid) if issue else (None, [])
    return _receipt("status", facts, issue, analysis, scenarios)


def _receipt(step, facts, issue, analysis, scenarios, option=None, warnings=()):
    receipt = {
        "format": "rushproof_shortage_receipt_v1", "step": step, "option": option,
        "issue": issue,
        "analysis": {"status": analysis[1], "recommendation": analysis[3]} if analysis else None,
        "scenarios": [{"option": str(r[0]), "name": r[1], "recommended": int(r[2]), "revenue": float(r[3])}
                      for r in sorted(scenarios)],
        "facts": facts, "shipped": False, "reserved": False, "sco_warnings": list(warnings),
    }
    try:
        path = RECEIPT_DIR / f"shortage-{step}.json"
        draft = path.with_suffix(".tmp")
        draft.write_text(json.dumps(receipt, indent=2, sort_keys=True), encoding="utf-8")
        draft.replace(path)
    except OSError as error:
        print(f"Could not keep the {step} receipt: {error}", file=sys.stderr)
    return receipt


# ---------------------------------------------------------------- HTTP (called by scripts.serve_triage)

OPEN_ERROR = RECEIPT_DIR / "shortage-open-error.txt"


def api_status():
    """(HTTP status, body) for GET /api/sam/shortage. Never hides a failure."""
    try:
        receipt = status()
    except (ShortageRefused, OSError, ValueError, KeyError, RuntimeError) as error:
        return 503, {"status": "shortage_unavailable", "reason": str(error)[:400]}
    ready = ((receipt.get("analysis") or {}).get("status") or "").lower() == "completed"
    if receipt["issue"] is None or len(receipt["scenarios"]) != 2 or (receipt["issue"]["status"] == "open" and not ready):
        if OPEN_ERROR.is_file():
            return 503, {"status": "shortage_open_failed", "reason": OPEN_ERROR.read_text(encoding="utf-8")[:400]}
        return 202, {"status": "shortage_opening", "facts": receipt["facts"]}
    return 200, {"status": "ok", **receipt, "expected_uid": facts_uid(receipt["facts"])}


def api_decide(raw):
    """(HTTP status, body) for POST /api/sam/shortage/decide with {"option": 1|2}."""
    try:
        body = json.loads(raw)
        option = body["option"] if isinstance(body, dict) and set(body) == {"option"} else None
        _need(valid_option(option), "send {\"option\": 1} or {\"option\": 2}")
    except (ValueError, ShortageRefused) as error:
        return 400, {"status": "invalid_decision", "reason": str(error)[:200]}
    try:
        receipt = decide(option)
        expected = {"expected_uid": facts_uid(receipt["facts"])} if receipt.get("facts") else {}
        return 200, {"status": "ok", **receipt, **expected}
    except (ShortageRefused, OSError, ValueError, KeyError, RuntimeError) as error:
        return 409, {"status": "decision_not_recorded", "reason": str(error)[:400]}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("step", choices=("open", "status", "decide"))
    parser.add_argument("--option", type=int)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.step == "open":
            result = open_issue()
        elif args.step == "decide":
            result = decide(args.option)
        else:
            result = status()
    except (ShortageRefused, OSError, ValueError, KeyError, RuntimeError) as error:
        print(f"Shortage issue stopped: {error}", file=sys.stderr)
        if args.step == "open":
            try:
                OPEN_ERROR.write_text(str(error), encoding="utf-8")
            except OSError as record_error:
                print(f"Could not keep the open error: {record_error}", file=sys.stderr)
        return 1
    if args.step == "open":
        OPEN_ERROR.unlink(missing_ok=True)
    if args.json:
        print(json.dumps(result, sort_keys=True))
    else:
        issue = result["issue"] or {}
        print(f"{result['step']}: {issue.get('uid')} is {issue.get('status')}"
              + (f", closed by {issue.get('resolutionUser')}" if issue.get("status") == "closed" else ""))
        for s in result["scenarios"]:
            print(f"  option {s['option']}{' (recommended)' if s['recommended'] else ''}: {s['name']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
