"""Serve the reviewer demo on loopback and proxy the sample lot requests to IRIS."""

import argparse
import base64
import errno
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
from pathlib import Path
import os
import shlex
import subprocess
import sys
from threading import BoundedSemaphore, Lock, Thread
from urllib.error import URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from rushproof import group_actions, lot_docs
from rushproof.dual_receipt import build_dual_receipt
from rushproof.group_actions import build as build_monday_groups, preview as preview_monday_groups
from rushproof.monday_oracle import check as check_monday_forecast
from rushproof.operator_joint_receipt import SCHEMA_VERSION as JOINT_RECEIPT_SCHEMA
from rushproof.public_case_audit import audit_public_cases
from rushproof.reviewer_build import BUILD_ROUTE, asset_identities, reviewer_manifest, snapshot_identity
from rushproof.operator_receipt import OperatorReceiptRehearsal
from rushproof.reviewer_example import select_reviewer_example
from rushproof.step_suggestion import receiving_scenario, recovery_scenario
from rushproof.triage import json_sha256
from rushproof.triage_ai import prioritize
from scripts.gpt_triage import KEY_ENV as GPT_TRIAGE_KEY_ENV
from scripts.gpt_summary_audio import GPT_VOICES, gpt_voice_available, synthesize_gpt_summary
from scripts.private_lot import COMPOSE_CONTAINER, require_isolation
from scripts.summary_audio import MAX_SUMMARY_CHARACTERS, VOICES, synthesize_summary


DEFAULT_VOICE_BUDGET = 16
DEFAULT_LIVE_BUDGET = 16
LOGGER = logging.getLogger(__name__)


# A separate, read-only simulation built from the pinned CSVs. Never selected-shipment data.
ARRIVAL_EXAMPLE_SHA256 = "175d7d9b1286ebde49c6bd339dc727514980bc5bd589835239757de42905aa43"
ARRIVAL_SNAPSHOT = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734"
# Verified carrier rows (rushproof.dispatch_carriers) for that snapshot: overdue ETA on purchases due by the cut-off.
CARRIER_ROWS_SHA256 = "19925f8b2f973ecc28352f85989a2fca2f1f4bd4c1d294c10a86ff149cf51acc"
CARRIER_SCOPE = "overdue_eta_and_purchase_due"

# The queue explanation refers to this receiving plan. A valid alternative could
# protect a different order set even if the underlying stock snapshot is identical.
LOT_RULE_HORIZON = "10175f6aa418f35c5e0484e17f5c0b38b6a61655193cb90e7ea336e459541b83"
LOT_RULE_SHA256 = "378fca9c40789492e1d38dbcc22b0612d1b80142728f64e73f639ad079454eee"
# Conditional dock simulation (two hypothetical receipts, saldos-1135 receipts). Read only, never a release.
# The client pins the same digest. It is served under the same gate as the lot-rule example.
DOCK_EXAMPLE_SHA256 = "1effac03ac6ecf742d72ee4e861414ab814640b28c9814087790845e8df222a9"
# Identity receipt of the same dock case (identidade-1307): file bytes including the final LF. Read only, never a
# release, not a live simulation. Same gate as the dock example.
DOCK_IDENTITY_SHA256 = "a158d7686d73ddaea66c4ed8edaf283a24e8eeacb55896835468085aee228378"
# Pick-lock proof (escolha-1149): tools.pick_lock replayed on the official snapshot and receiving plan. Historical
# simulation of 2026-12-11, expiry not confirmed, read only. Canonical json_sha256 of the parsed operator/pick-lock.json.
PICK_LOCK_SHA256 = "a6e78c1ce6e68edc25da47049907c62f1f091e0c4fda71ad4ad2428ae6ff5e5e"
# API path, file stem, status prefix and trusted digest for the fixed examples.
PINNED_EXAMPLES = {
    "/api/arrival-example": ("arrival-example", "arrival_example", ARRIVAL_EXAMPLE_SHA256),
    "/api/lot-rule-example": ("lot-rule", "lot_rule_example", LOT_RULE_SHA256),
    "/api/dock-example": ("dock-example", "dock_example", DOCK_EXAMPLE_SHA256),
    "/api/dock-identity": ("dock-identity", "dock_identity", DOCK_IDENTITY_SHA256),
}
# Examples that also require the receiving plan the lot-rule explanation refers to.
HORIZON_GATED = frozenset({"lot-rule", "dock-example", "dock-identity"})

# 95 versus 96 on the same stock, strict shelf life (>21 days), no receipt. On 2026-12-17 the panel's date-and-ID plan
# gives the two PART001 units to one order and completes 95. The reservation queue takes the two smaller orders of
# that day and completes 96. 94 orders are common. Simulation only, reservations kept, nothing ships. The marker is
# served only when every pin below holds on the frozen server data. Values verified on the Codex bench.
ORDER_DELTA = "strict-stock-95-96-v1"
ORDER_DELTA_PINS = {
    "queue": "04cb728fc136ff797545a3f4607c105a76d939ec3922393e1bc5ea910555a44c",
    "customers_at_risk": "f80ca1d48a4983f76eeffb87809a43c3bbe1e942dbee283fbf79587e18d5af07",
    "cases": "e14427a21175b4d9a65647dba70526d81540528706aa13c84176406076cac3a5",
    "reality": "6772c5e01467a5c63c53e9fec842c8e60b6522015dd77d65ac2264593aeff40a",
}
ORDER_DELTA_DAY = "2026-12-17"
ORDER_DELTA_QUEUE_HELD = frozenset({"2d98041d-b803-43e1-8d59-f73a29ee86b4"})
ORDER_DELTA_PANEL_HELD = frozenset({"4ffd0ee1-e22d-4116-8f83-a7521281b0ac", "b27fa38f-be41-49e0-99cf-03bb66071a39"})

ASSETS = {
    "/sams-monday.js": ("sams-monday.js", "text/javascript; charset=utf-8"),
    "/sams-monday.css": ("sams-monday.css", "text/css; charset=utf-8"),
    "/sam-monday.json": ("sam-monday.json", "application/json"),
    "/sam-ai.json": ("sam-ai.json", "application/json"),
    # Recorded narration (scripts/record_sam_ai.py): served only when the file was recorded and shipped.
    **{f"/audio/sam-monday-{loc}.{ext}": (f"audio/sam-monday-{loc}.{ext}", mime)
       for loc in ("en", "pt-BR", "es", "zh-Hans") for ext, mime in (("m4a", "audio/mp4"), ("wav", "audio/wav"))
       if (Path(__file__).resolve().parents[1] / "operator" / "audio" / f"sam-monday-{loc}.{ext}").is_file()},
    "/docs": ("lot-docs.html", "text/html; charset=utf-8"),
    "/lot-docs.js": ("lot-docs.js", "text/javascript; charset=utf-8"),
    "/lot-docs.css": ("lot-docs.css", "text/css; charset=utf-8"),
    "/lot-rule.js": ("lot-rule.js", "text/javascript; charset=utf-8"),
    "/lot-rule.css": ("lot-rule.css", "text/css; charset=utf-8"),
    "/arrival-example.js": ("arrival-example.js", "text/javascript; charset=utf-8"),
    "/arrival-example.css": ("arrival-example.css", "text/css; charset=utf-8"),
    "/": ("triage.html", "text/html; charset=utf-8"),
    "/favicon.ico": ("favicon.ico", "image/x-icon"),
    "/triage.html": ("triage.html", "text/html; charset=utf-8"),
    "/shell.css": ("shell.css", "text/css; charset=utf-8"),
    "/shell.js": ("shell.js", "text/javascript; charset=utf-8"),
    "/triage.css": ("triage.css", "text/css; charset=utf-8"),
    "/brief.css": ("brief.css", "text/css; charset=utf-8"),
    "/triage.js": ("triage.js", "text/javascript; charset=utf-8"),
    "/triage-details.js": ("triage-details.js", "text/javascript; charset=utf-8"),
    "/triage-menu.js": ("triage-menu.js", "text/javascript; charset=utf-8"),
    "/triage-guide.js": ("triage-guide.js", "text/javascript; charset=utf-8"),
    "/triage-search.js": ("triage-search.js", "text/javascript; charset=utf-8"),
    "/triage-summary.js": ("triage-summary.js", "text/javascript; charset=utf-8"),
    "/recovery.html": ("recovery.html", "text/html; charset=utf-8"),
    "/recovery.css": ("recovery.css", "text/css; charset=utf-8"),
    "/recovery.js": ("recovery.js", "text/javascript; charset=utf-8"),
    "/receiving-horizon.js": ("receiving-horizon.js", "text/javascript; charset=utf-8"),
    "/humidity.html": ("humidity.html", "text/html; charset=utf-8"),
    "/weather-advisory.css": ("weather-advisory.css", "text/css; charset=utf-8"),
    "/weather-advisory.js": ("weather-advisory.js", "text/javascript; charset=utf-8"),
    "/humidity.js": ("humidity.js", "text/javascript; charset=utf-8"),
    "/public-cases.html": ("public-cases.html", "text/html; charset=utf-8"),
    "/public-cases.css": ("public-cases.css", "text/css; charset=utf-8"),
    "/public-cases.js": ("public-cases.js", "text/javascript; charset=utf-8"),
    "/editable-receipt.js": ("editable-receipt.js", "text/javascript; charset=utf-8"),
    "/editable-joint-receipt.js": ("editable-joint-receipt.js", "text/javascript; charset=utf-8"),
    "/joint-handoff.js": ("joint-handoff.js", "text/javascript; charset=utf-8"),
    "/recovery-quantity.js": ("recovery-quantity.js", "text/javascript; charset=utf-8"),
    "/suppliers.html": ("suppliers.html", "text/html; charset=utf-8"),
    "/suppliers.css": ("suppliers.css", "text/css; charset=utf-8"),
    "/suppliers.js": ("suppliers.js", "text/javascript; charset=utf-8"),
    "/queue.html": ("queue.html", "text/html; charset=utf-8"),
    "/queue.css": ("queue.css", "text/css; charset=utf-8"),
    "/queue.js": ("queue.js", "text/javascript; charset=utf-8"),
    "/monday.html": ("monday.html", "text/html; charset=utf-8"),
    "/monday-impact.js": ("monday-impact.js", "text/javascript; charset=utf-8"),
    "/monday.js": ("monday.js", "text/javascript; charset=utf-8"),
    "/monday.css": ("monday.css", "text/css; charset=utf-8"),
    "/monday-page.css": ("monday-page.css", "text/css; charset=utf-8"),
    "/monday-charts.js": ("monday-charts.js", "text/javascript; charset=utf-8"),
    "/groups.css": ("groups.css", "text/css; charset=utf-8"),
    "/groups.js": ("groups.js", "text/javascript; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/language.js": ("language.js", "text/javascript; charset=utf-8"),
    "/messages.js": ("messages.js", "text/javascript; charset=utf-8"),
}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def lot_lookup(query, lot_command):
    if lot_command:
        run = subprocess.run(
            lot_command, input=json.dumps(query), capture_output=True, text=True,
            timeout=12, check=True,
        )
        return json.loads(run.stdout)

    origin = os.environ.get("SCO_LOT_URL")
    username = os.environ.get("SCO_LOT_USER")
    password = os.environ.get("SCO_LOT_PASSWORD")
    if not origin or not username or not password:
        raise ValueError("The private SCO lot service is not configured")
    address = urlsplit(origin)
    if address.scheme != "https" and address.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise ValueError("The SCO lot service needs HTTPS or a loopback address")
    if address.username or address.password or address.query or address.fragment:
        raise ValueError("Invalid SCO lot service URL")
    auth = base64.b64encode(f"{username}:{password}".encode()).decode()
    request = Request(f"{origin}?{urlencode(query)}", headers={
        "Authorization": f"Basic {auth}", "Accept": "application/json",
    })
    with build_opener(NoRedirect()).open(request, timeout=5) as result:
        return json.load(result)


def receiving_horizon_source(workqueue, stock_snapshot):
    """Valid, self-consistent plan for the queue snapshot (digest recomputed). Does not check the official pin."""
    if workqueue is None or "receiving_horizon" not in workqueue:
        return 404, {"status": "receiving_horizon_not_configured"}
    envelope = workqueue["receiving_horizon"]
    queue_hash = workqueue["queue"].get("snapshot", {}).get("sha256")
    if isinstance(envelope, dict) and isinstance(queue_hash, str) and len(queue_hash) == 64:
        body = {key: value for key, value in envelope.items() if key != "evidence_sha256"}
        counts = [envelope.get(key) for key in
                  ("protected_orders", "verified_stock_orders", "optimistic_fefo_orders", "total_orders")]
        if (isinstance(envelope.get("shipments"), list) and envelope["shipments"]
                and all(type(count) is int and count >= 0 for count in counts)
                and counts == sorted(counts) and counts[-1] > 0
                and type(envelope.get("schema_version")) is int and envelope["schema_version"] == 1
                and envelope.get("mode") == "conditional_receiving_simulation"
                and envelope.get("dispatch_guarantee") is False
                and envelope.get("snapshot_sha256") == queue_hash
                and (stock_snapshot is None or snapshot_identity(stock_snapshot) == queue_hash)
                and envelope.get("evidence_sha256") == json_sha256(body)):
            return 200, envelope
    return 409, {"status": "receiving_horizon_incompatible"}


def pick_lock_proof(assets, receiving_status, receiving_view, stock_snapshot):
    """(status, error, raw bytes). Served only on the official snapshot and plan, from the pinned proof file."""
    if (receiving_status != 200 or stock_snapshot is None or snapshot_identity(stock_snapshot) != ARRIVAL_SNAPSHOT
            or receiving_view.get("snapshot_sha256") != ARRIVAL_SNAPSHOT
            or receiving_view.get("evidence_sha256") != LOT_RULE_HORIZON):
        return 409, {"status": "pick_lock_incompatible"}, None
    try:
        raw = (assets / "pick-lock.json").read_bytes()
    except OSError:
        return 404, {"status": "pick_lock_unavailable"}, None
    try:
        proof = json.loads(raw)
    except ValueError:
        return 409, {"status": "pick_lock_unverified"}, None
    if (not isinstance(proof, dict) or json_sha256(proof) != PICK_LOCK_SHA256
            or proof.get("snapshot_sha256") != ARRIVAL_SNAPSHOT or proof.get("plan_sha256") != LOT_RULE_HORIZON
            or proof.get("simulation") is not True or proof.get("expiry_confirmed") is not False
            or not isinstance(proof.get("results"), dict) or set(proof["results"]) != {"strict", "inclusive"}):
        return 409, {"status": "pick_lock_unverified"}, None
    return 200, None, raw


def receiving_horizon_for(workqueue, stock_snapshot):
    """The served plan. On the official snapshot the other receipts cite this exact plan, so a re-hashed
    alternative would diverge from them and is refused."""
    status, view = receiving_horizon_source(workqueue, stock_snapshot)
    if status == 200 and view["snapshot_sha256"] == ARRIVAL_SNAPSHOT and view["evidence_sha256"] != LOT_RULE_HORIZON:
        return 409, {"status": "receiving_horizon_incompatible"}
    return status, view


def read_public_cases(assets):
    try:
        case_view = json.loads((assets / "public-cases.json").read_text(encoding="utf-8"))
        audit_public_cases(case_view)
    except FileNotFoundError:
        return 404, {"status": "public_cases_not_configured"}
    except (OSError, ValueError):
        return 409, {"status": "public_cases_incompatible"}
    return 200, case_view


def with_carrier_priority(view, workqueue):
    """Shallow copy of a supplier view, with carrier_priority only when every pin matches. Never mutates."""
    out = {key: value for key, value in view.items() if key != "carrier_priority"}
    try:
        snapshot, rows, case = workqueue["queue"]["snapshot"], workqueue["carrier_rows"], view["case"]
        if (snapshot["as_of"] == view["as_of"] == "2026-12-11" and snapshot["sha256"] == ARRIVAL_SNAPSHOT
                and json_sha256(rows) == CARRIER_ROWS_SHA256 and case["release_allowed"] is False):
            matching = [row for row in rows if row["sku"] == case["sku"]]
            if matching:
                out["carrier_priority"] = {"scope": CARRIER_SCOPE, "as_of": view["as_of"], "sku": case["sku"],
                                           "rows": matching}
    except (KeyError, TypeError, ValueError):
        pass
    return out


def monday_forecast_for(workqueue, stock_snapshot):
    forecast = (workqueue or {}).get("monday_forecast")
    if forecast is None:
        return 404, {"status": "monday_not_configured"}
    rejected = (409, {"status": "monday_forecast_unverified"})
    if not isinstance(forecast, dict) or not isinstance(stock_snapshot, dict):
        return rejected
    if (forecast.get("as_of") != stock_snapshot.get("as_of")
            or forecast.get("snapshot_sha256") != snapshot_identity(stock_snapshot)):
        return rejected
    try:
        problems = check_monday_forecast(forecast, stock_snapshot)
    except (AttributeError, KeyError, TypeError, ValueError):
        return rejected
    if problems:
        return rejected
    order_cases = workqueue.get("cases", {})
    for action in forecast.get("actions", []):
        case_id = parse_qs(urlsplit(action["case"]).query)["case"][0]
        if case_id not in order_cases:
            return rejected
    view = {**forecast, "mode": "simulation", "release_allowed": False}
    view.pop("projection_reasons", None)  # Derived locally, never taken from the queue.
    return 200, view


def order_delta_proven(workqueue, stock_snapshot, receiving_status, receiving_view, monday_status, monday_view):
    """True only when the frozen panel and queue are exactly the 95 versus 96 case. Any doubt omits the marker."""
    try:
        queue = workqueue["queue"]
        if "order_delta" in queue or "order_delta" in monday_view:
            return False  # a marker in the source data is never trusted
        if monday_status != 200 or receiving_status != 200:
            return False
        # The HTTP adapter forces simulation and read-only values. Check their provenance before trusting them.
        source = workqueue["monday_forecast"]
        if source.get("mode") != "simulation" or source.get("release_allowed") is not False:
            return False
        if any(case.get("id") != oid for oid, case in workqueue["cases"].items()):
            return False
        if (receiving_view.get("evidence_sha256") != LOT_RULE_HORIZON
                or receiving_view.get("snapshot_sha256") != ARRIVAL_SNAPSHOT
                or receiving_view.get("mode") != "conditional_receiving_simulation"
                or receiving_view.get("dispatch_guarantee") is not False
                or type(receiving_view.get("total_orders")) is not int or receiving_view["total_orders"] != 389
                or type(receiving_view.get("verified_stock_orders")) is not int
                or receiving_view["verified_stock_orders"] != 96):
            return False
        if (queue["snapshot"].get("sha256") != ARRIVAL_SNAPSHOT or queue["snapshot"].get("as_of") != "2026-12-11"
                or monday_view.get("snapshot_sha256") != ARRIVAL_SNAPSHOT or monday_view.get("as_of") != "2026-12-11"
                or monday_view.get("mode") != "simulation" or monday_view.get("release_allowed") is not False
                or snapshot_identity(stock_snapshot) != ARRIVAL_SNAPSHOT):
            return False
        if (json_sha256(queue) != ORDER_DELTA_PINS["queue"]
                or json_sha256(monday_view["customers_at_risk"]) != ORDER_DELTA_PINS["customers_at_risk"]
                or json_sha256(sorted(workqueue["cases"])) != ORDER_DELTA_PINS["cases"]
                or json_sha256(monday_view["reality"]) != ORDER_DELTA_PINS["reality"]):
            return False
        # Recount both plans from the same order set: 389 orders, 95 versus 96, exactly one for two on one day.
        ship_by = {order["id"]: order["ship_by"] for order in stock_snapshot["orders"]}
        queue_held = {row["order_id"] for row in queue["orders"]}
        reality = monday_view["reality"]
        panel_complete = set(reality["protected_order_ids"])
        queue_complete = set(ship_by) - queue_held
        at_risk = {row["order_id"]: row for row in monday_view["customers_at_risk"]}
        if (len(ship_by) != 389 or monday_view["waterfall"]["total"] != 389
                or reality["served_baskets"] != 95 or len(panel_complete) != 95 or len(queue_complete) != 96
                or not queue_held <= set(ship_by) or not set(at_risk) <= set(ship_by) - panel_complete
                or not ORDER_DELTA_PANEL_HELD <= set(at_risk) or ORDER_DELTA_QUEUE_HELD & set(at_risk)
                or panel_complete - queue_complete != ORDER_DELTA_QUEUE_HELD
                or queue_complete - panel_complete != ORDER_DELTA_PANEL_HELD
                or len(panel_complete & queue_complete) != 94):
            return False
        if any(ship_by[order_id] != ORDER_DELTA_DAY for order_id in ORDER_DELTA_QUEUE_HELD | ORDER_DELTA_PANEL_HELD):
            return False
        return all(at_risk[order_id].get("case_available") is False and at_risk[order_id].get("ship_by") == ORDER_DELTA_DAY
                   for order_id in ORDER_DELTA_PANEL_HELD)
    except (AttributeError, KeyError, TypeError, ValueError):
        return False


def with_order_delta(view, proven):
    """Shallow copy for one response. Never mutates the source and never echoes a marker found in it."""
    out = {key: value for key, value in view.items() if key != "order_delta"}
    return {"order_delta": ORDER_DELTA, **out} if proven else out


def handler_for(catalog, assets, model_command=None, lot_command=None, live_budget=DEFAULT_LIVE_BUDGET, *,
                recovery=None, supplier_coverage=None, workqueue=None, stock_snapshot=None, source_root=None,
                voice_budget=DEFAULT_VOICE_BUDGET, compose_docs=False):
    queue = workqueue["queue"] if workqueue is not None else None
    receiving_status, receiving_view = receiving_horizon_for(workqueue, stock_snapshot)
    # The independent arrival example keeps the previous rule: a valid plan source for the official snapshot.
    source_status, source_view = ((receiving_status, receiving_view) if receiving_status == 200
                                  else receiving_horizon_source(workqueue, stock_snapshot))
    monday_status, monday_view = monday_forecast_for(workqueue, stock_snapshot)
    delta_proven = (workqueue is not None and stock_snapshot is not None
                    and order_delta_proven(workqueue, stock_snapshot, receiving_status, receiving_view,
                                           monday_status, monday_view))
    monday_body = with_order_delta(monday_view, delta_proven) if monday_status == 200 else monday_view
    queue_body = with_order_delta(workqueue["queue"], delta_proven) if workqueue is not None else None
    # Rebuild only on request. One successful result per immutable server snapshot.
    impact_lock = Lock()
    impact_view = None

    def verified_impact():
        nonlocal impact_view
        if monday_status != 200 or monday_view.get("snapshot_sha256") != ARRIVAL_SNAPSHOT:
            return None
        with impact_lock:
            if impact_view is None:
                try:
                    from rushproof.customer_impact import impact
                    result = impact(stock_snapshot)
                    if (result["snapshot_sha256"] != ARRIVAL_SNAPSHOT or result["simulation"] is not True
                            or result["release_allowed"] is not False or result["physical_expiry_confirmed"] is not False):
                        return None
                except (ImportError, OSError, ValueError, TypeError, KeyError, RuntimeError, RecursionError):
                    LOGGER.warning("Could not verify the customer impact example")
                    return None
                impact_view = result
            return impact_view

    group_input = (workqueue or {}).get("monday_group_input")
    group_status, group_view = 404, {"status": "monday_groups_not_configured"}
    group_inbound = None
    if group_input is not None:
        group_status, group_view = 409, {"status": "monday_groups_unverified"}
        if (monday_status == 200 and isinstance(group_input, dict)
                and group_input.get("snapshot_sha256") == monday_view["snapshot_sha256"]
                and isinstance(group_input.get("inbound"), list)):
            try:
                groups = build_monday_groups(stock_snapshot, group_input["inbound"])
            except (AttributeError, KeyError, RuntimeError, TypeError, ValueError):
                pass
            else:
                group_inbound = group_input["inbound"]
                group_status = 200
                group_view = {**groups, "snapshot_sha256": monday_view["snapshot_sha256"]}
    # Bind to the original forecast, before the HTTP adapter forces simulation flags.
    # A legacy or mismatched queue must still serve Monday without the optional detail.
    if group_status == 200 and group_input.get("detail_binding"):
        try:
            from rushproof.monday_detail import build as explain_monday
            detail = explain_monday(stock_snapshot, workqueue["monday_forecast"], group_inbound,
                                    group_input["detail_binding"])
        except (ImportError, ValueError, RuntimeError, TypeError, LookupError, AttributeError, OverflowError):
            LOGGER.warning("Could not verify Monday projection detail")
        else:
            if detail is not None:
                monday_body = {**monday_body, "projection_reasons": detail}
    group_slots = BoundedSemaphore(2)
    group_summary_slot = BoundedSemaphore(1)
    public_case_status, public_case_view = read_public_cases(assets)
    humidity = (workqueue or {}).get("humidity_advisory")
    native_dashboard = (workqueue or {}).get("native_warehouse_dashboard")
    if not (monday_status == 200 and isinstance(native_dashboard, dict)
            and native_dashboard.get("verified") is True
            and native_dashboard.get("snapshot_sha256") == monday_view["snapshot_sha256"]):
        native_dashboard = None
    if humidity is None:
        # Older queues can contain a standalone dashboard with no weather card.
        humidity = {"state": "unavailable", "scope": "regional_outdoor"}
    else:
        try:
            from scripts.weather_evidence import checked as check_humidity
        except ImportError:
            LOGGER.warning("Could not load the humidity evidence check")
            humidity, native_dashboard = {"state": "unavailable", "scope": "regional_outdoor"}, None
        else:
            humidity, native_dashboard = check_humidity(humidity, native_dashboard)
    reviewer_example = select_reviewer_example(workqueue)
    order_cases = workqueue["cases"] if workqueue is not None else {}
    supplier_cases = workqueue["suppliers"] if workqueue is not None else {}
    inbound_recovery = workqueue.get("inbound_recovery", {}) if workqueue is not None else {}
    dual_receipts = {
        order_id: receipt for order_id, deck in inbound_recovery.items()
        if (receipt := build_dual_receipt(deck)) is not None and receipt["primary"]["order_id"] == order_id
    }
    rehearsal = (OperatorReceiptRehearsal(stock_snapshot, inbound_recovery, supplier_cases, dual_receipts=dual_receipts)
                 if stock_snapshot is not None and inbound_recovery else None)
    reviewer_build = None
    if source_root is not None and rehearsal is not None and reviewer_example is not None:
        stock_digest = snapshot_identity(stock_snapshot)
        if stock_digest == queue.get("snapshot", {}).get("sha256"):
            manifest = reviewer_manifest(source_root, ASSETS)
            reviewer_build = {
                "schema_version": manifest["schema_version"],
                "scope": "startup_source",
                "source_sha256": manifest["sha256"],
                "snapshot_sha256": stock_digest,
                "receipt_schema_version": JOINT_RECEIPT_SCHEMA,
                "assets": asset_identities(manifest, ASSETS),
            }
    rehearsal_slots = BoundedSemaphore(2)
    # Reserve capacity for two running and at most two waiting rehearsals.
    rehearsal_admission = BoundedSemaphore(4)
    inbound_views = {}
    for order_id, deck in inbound_recovery.items():
        flags = {}
        if order_id in dual_receipts:
            flags["dual_receipt_available"] = True
        if rehearsal and rehearsal.available_for(order_id):
            flags["editable_receipt_available"] = True
        inbound_views[order_id] = {**deck, **flags}
    if not inbound_recovery.keys() <= supplier_cases.keys():
        raise ValueError("Inbound recovery requires supplier coverage for the same order")
    supplier_performance = workqueue.get("supplier_performance") if workqueue is not None else None
    supplier_delivery_evidence = workqueue.get("supplier_delivery_evidence") if workqueue is not None else None
    # A natively verified supplier history must agree with its saved shipment excerpts. Checked once.
    supplier_history_ok = True
    if isinstance(supplier_performance, dict) and "native_verification" in supplier_performance:
        try:
            from rushproof.supplier_delivery_evidence import matches_native
            from scripts.native_supplier_kpi import IRIS as KPI_SOURCE
            definition = json.loads((KPI_SOURCE / "supplier-kpi.json").read_text(encoding="utf-8"))
            supplier_history_ok = matches_native(supplier_performance, supplier_delivery_evidence,
                                                 definition["deepseeKpiSpec"]["cube"])
        except (ImportError, OSError, ValueError, LookupError, TypeError):
            supplier_history_ok = False
        if not supplier_history_ok:
            LOGGER.warning("Supplier history differs from its native shipment evidence; supplier ranking withheld")
    examples = {scenario["id"]: scenario for scenario in catalog["scenarios"]}
    if examples.keys() & order_cases.keys():
        raise ValueError("Order cases must use distinct IDs from the examples")
    scenarios = examples | order_cases
    lot_queries = {frozenset(scenario["lot_query"].items()) for scenario in scenarios.values()}
    class_docs = {}
    documentation = None
    if compose_docs and lot_command:
        try:
            class_docs = lot_docs.catalog()
            documentation = lot_docs.checked_spec(class_docs["RushProof.LotREST"])
        except (OSError, KeyError, TypeError, ValueError, lot_docs.ElementTree.ParseError):
            logging.exception("Invalid lot documentation. Explorer disabled.")
    docs_slot = BoundedSemaphore(1)
    live_requests = 0
    hosted_voice_requests = 0
    budget_lock = Lock()
    speech_slot = BoundedSemaphore(1)
    live_model_slot = BoundedSemaphore(1)

    def reserve_live_request():
        nonlocal live_requests
        with budget_lock:
            if not model_command or live_requests >= live_budget:
                return False
            live_requests += 1
            return True

    def live_suggestion(scenario):
        if not live_model_slot.acquire(blocking=False):
            return None, "busy"
        try:
            if not reserve_live_request():
                return None, "budget"
            return prioritize(scenario, model_command), None
        finally:
            live_model_slot.release()

    def compare_suggestion(scenario, mode):
        if mode == "live":
            result, _ = live_suggestion(scenario)
            if result is not None:
                return result
        return {**prioritize(scenario), "mode": "fallback" if mode == "live" else "deterministic"}

    def hosted_voice_budget_available(*, reserve=False):
        nonlocal hosted_voice_requests
        with budget_lock:
            if hosted_voice_requests >= voice_budget:
                return False
            if reserve:
                hosted_voice_requests += 1
            return True

    class DemoHandler(BaseHTTPRequestHandler):
        def send_data(self, status, content_type, payload, *, filename=None):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if filename is not None:
                self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.end_headers()
            self.wfile.write(payload)

        def send_json(self, status, value):
            self.send_data(status, "application/json", json.dumps(value).encode())

        def log_message(self, message, *args):
            # Do not log user input or provider details.
            pass

        def step_suggestion(self):
            # Steps 2 and 3: the model may only pick one verified candidate and cite its evidence.
            try:
                if self.headers.get_content_type() != "application/json":
                    raise ValueError("Expected JSON request")
                length = int(self.headers.get("Content-Length", "0"))
                if not 1 <= length <= 512:
                    raise ValueError("Invalid request length")
                body = json.loads(self.rfile.read(length))
                if (not isinstance(body, dict) or set(body) != {"step", "order_id", "mode"}
                        or body["step"] not in {"receiving", "recovery"}
                        or body["mode"] not in {"live", "deterministic"}
                        or not isinstance(body["order_id"], str) or not body["order_id"].strip()):
                    raise ValueError("Invalid suggestion request")
            except (ValueError, TypeError):
                self.send_json(400, {"status": "invalid_request"})
                return
            order_id, step, mode = body["order_id"], body["step"], body["mode"]
            if step == "receiving":
                view = supplier_cases.get(order_id)
                if view is not None and not supplier_history_ok:
                    self.send_json(409, {"status": "supplier_history_unverified"})
                    return
                scenario = receiving_scenario(view, supplier_performance) if view is not None else None
            else:
                deck = inbound_recovery.get(order_id)
                scenario = recovery_scenario(deck) if deck is not None else None
            if scenario is None:
                self.send_json(404, {"status": "no_suggestion_candidates"})
                return
            result = compare_suggestion(scenario, mode)
            self.send_json(200, {**result, "step": step, "order_id": order_id,
                                 "candidate_ids": [c["id"] for c in scenario["candidates"]]})

        def send_order_view(self, query, cases, *, add_performance=False, dual_download=False):
            values = parse_qs(query, keep_blank_values=True)
            ids = values.get("order_id", [])
            if values.keys() != {"order_id"} or len(ids) != 1 or not ids[0].strip():
                self.send_json(400, {"status": "invalid_order_query"})
                return
            view = cases.get(ids[0])
            if view is None:
                self.send_json(404, {"status": "order_view_not_found"})
                return
            if add_performance:
                if not supplier_history_ok:
                    self.send_json(409, {"status": "supplier_history_unverified"})
                    return
                if supplier_performance is not None:
                    view = {**view, "performance": supplier_performance}
                if ids[0] in inbound_recovery:
                    lead = inbound_recovery[ids[0]]["native_lead"]
                    view = {**view, "simulation_available": True, "simulation_lead": lead}
                view = with_carrier_priority(view, workqueue)
            if dual_download:
                filename = f'holiday-rush-two-receipt-{view["receipt_sha256"][:12]}.json'
                self.send_data(200, "application/json", json.dumps(view).encode(), filename=filename)
            else:
                self.send_json(200, view)

        def send_supplier_delivery_evidence(self, query):
            values = parse_qs(query, keep_blank_values=True)
            if values.keys() != {"order_id", "supplier_id"} or any(
                len(value) != 1 or not value[0] or value[0].strip() != value[0]
                for value in values.values()
            ):
                self.send_json(400, {"status": "invalid_supplier_evidence_query"})
                return
            if not supplier_history_ok and values["order_id"][0] in supplier_cases:
                self.send_json(409, {"status": "supplier_history_unverified"})
                return
            if supplier_delivery_evidence is None:
                self.send_json(404, {"status": "supplier_delivery_evidence_not_configured"})
                return
            view = supplier_delivery_evidence.get(values["supplier_id"][0])
            if values["order_id"][0] not in supplier_cases or view is None:
                self.send_json(404, {"status": "supplier_delivery_evidence_not_found"})
                return
            self.send_json(200, view)

        def send_lot_example(self, query):
            try:
                example = lot_docs.resolve(documentation, parse_qs(
                    query, keep_blank_values=True, strict_parsing=True, max_num_fields=4))
            except ValueError:
                self.send_json(400, {"status": "unknown_lot_query"})
                return
            if not docs_slot.acquire(blocking=False):
                self.send_json(503, {"status": "busy"})
                return
            try:
                reply = lot_lookup(example, lot_command)
                lot_docs.validate_reply(example, reply)
            except (OSError, ValueError, OverflowError, subprocess.SubprocessError):
                self.send_json(503, {"status": "sco_unavailable"})
                return
            finally:
                docs_slot.release()
            self.send_json(200, reply)

        def do_GET(self):
            url = urlsplit(self.path)
            if url.path == "/api/scenarios":
                self.send_json(200, catalog)
            elif url.path == BUILD_ROUTE:
                if reviewer_build is None or url.query:
                    self.send_json(404, {"status": "reviewer_build_unavailable"})
                else:
                    self.send_json(200, reviewer_build)
            elif url.path == "/api/summary-voices":
                available = hosted_voice_budget_available() and gpt_voice_available()
                self.send_json(200, {"available": available, "default": GPT_VOICES[0] if available else None,
                                     "voices": GPT_VOICES if available else []})
            elif url.path == "/api/reviewer-example":
                if reviewer_example is None or url.query:
                    self.send_json(404, {"status": "reviewer_example_not_available"})
                else:
                    self.send_json(200, reviewer_example)
            elif url.path == "/reviewer-start":
                if url.query:
                    self.send_json(400, {"status": "invalid_reviewer_start_query"})
                    return
                destination = "/queue.html" if queue is not None else "/"
                if reviewer_example is not None:
                    destination = "/?" + urlencode({"case": reviewer_example["order_id"]}) + "#triage-main"
                self.send_response(303)
                self.send_header("Location", destination)
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", "0")
                self.end_headers()
            elif url.path == "/api/order-queue":
                if queue is None:
                    self.send_json(404, {"status": "order_queue_not_configured"})
                else:
                    self.send_json(200, queue_body)
            elif url.path == "/api/order-case":
                self.send_order_view(url.query, order_cases)
            elif url.path == "/api/dual-receipt":
                self.send_order_view(url.query, dual_receipts, dual_download=True)
            elif url.path == "/api/inbound-recovery":
                self.send_order_view(url.query, inbound_views)
            elif url.path == "/api/public-cases":
                if url.query:
                    self.send_json(400, {"status": "invalid_public_cases_query"})
                elif public_case_status == 200:
                    filename = f'holiday-rush-public-cases-{public_case_view["evidence_sha256"][:12]}.json'
                    self.send_data(200, "application/json", json.dumps(public_case_view).encode(), filename=filename)
                else:
                    self.send_json(public_case_status, public_case_view)
            elif url.path in PINNED_EXAMPLES:
                stem, status, expected = PINNED_EXAMPLES[url.path]
                if url.query:
                    self.send_json(400, {"status": f"invalid_{status}_query"})
                    return
                gate_status, gate_view = ((receiving_status, receiving_view) if stem in HORIZON_GATED
                                          else (source_status, source_view))
                if (gate_status != 200 or stock_snapshot is None
                        or gate_view.get("snapshot_sha256") != ARRIVAL_SNAPSHOT
                        or (stem in HORIZON_GATED and gate_view.get("evidence_sha256") != LOT_RULE_HORIZON)):
                    self.send_json(409, {"status": f"{status}_incompatible"})
                    return
                try:
                    example = (assets / f"{stem}.json").read_bytes()
                except OSError:
                    self.send_json(404, {"status": f"{status}_unavailable"})
                    return
                if hashlib.sha256(example).hexdigest() != expected:
                    self.send_json(409, {"status": f"{status}_unverified"})
                    return
                self.send_data(200, "application/json", example)
            elif url.path == "/api/pick-lock":
                if url.query:
                    self.send_json(400, {"status": "invalid_pick_lock_query"})
                    return
                status, error, raw = pick_lock_proof(assets, receiving_status, receiving_view, stock_snapshot)
                if raw is None:
                    self.send_json(status, error)
                else:
                    self.send_data(200, "application/json", raw)
            elif url.path == "/api/receiving-horizon":
                if url.query:
                    self.send_json(400, {"status": "invalid_receiving_horizon_query"})
                else:
                    self.send_json(receiving_status, receiving_view)
            elif url.path == "/api/monday":
                if url.query:
                    self.send_json(400, {"status": "invalid_monday_query"})
                else:
                    self.send_json(monday_status, monday_body)
            elif url.path == "/api/monday/impact":
                if url.query:
                    self.send_json(400, {"status": "invalid_impact_query"})
                    return
                result = verified_impact()
                if result is None:
                    self.send_json(409, {"status": "customer_impact_unverified"})
                else:
                    self.send_json(200, result)
            elif url.path == "/api/monday/groups":
                if url.query:
                    self.send_json(400, {"status": "invalid_monday_groups_query"})
                else:
                    self.send_json(group_status, group_view)
            elif url.path == "/api/sam/shortage":
                from scripts.native_shortage_issue import api_status
                self.send_json(*api_status())
            elif url.path == "/api/humidity-advisory":
                if url.query:
                    self.send_json(400, {"status": "invalid_humidity_advisory_query"})
                else:
                    self.send_json(200, humidity)
            elif url.path == "/api/warehouse-dashboard-proof":
                if url.query:
                    self.send_json(400, {"status": "invalid_warehouse_dashboard_query"})
                elif native_dashboard is None:
                    self.send_json(404, {"status": "warehouse_dashboard_proof_unavailable"})
                else:
                    self.send_json(200, native_dashboard)
            elif url.path == "/api/recovery":
                if recovery is None:
                    self.send_json(404, {"status": "recovery_not_configured"})
                else:
                    self.send_json(200, recovery)
            elif url.path == "/api/supplier-coverage":
                if url.query:
                    self.send_order_view(url.query, supplier_cases, add_performance=True)
                elif supplier_coverage is None:
                    self.send_json(404, {"status": "supplier_coverage_not_configured"})
                else:
                    self.send_json(200, with_carrier_priority(supplier_coverage, workqueue))
            elif url.path == "/api/supplier-delivery-evidence":
                self.send_supplier_delivery_evidence(url.query)
            elif url.path.startswith("/docs/classes/"):
                name, _, suffix = url.path[len("/docs/classes/"):].partition("/")
                if not documentation or name not in class_docs or suffix not in ("", "openapi.json"):
                    self.send_json(404, {"status": "unknown_class"})
                elif suffix:
                    self.send_json(200, class_docs[name])
                else:
                    try:
                        preview = lot_docs.preview(class_docs[name], url.query)
                    except (KeyError, TypeError, ValueError):
                        self.send_json(400, {"status": "invalid_example"})
                        return
                    self.send_data(200, "text/html; charset=utf-8", preview.encode())
            elif url.path in ("/docs/openapi.json", "/docs/lot") and not documentation:
                self.send_json(404, {"status": "docs_require_compose"})
            elif url.path == "/docs/openapi.json":
                self.send_json(200, documentation)
            elif url.path == "/docs/lot":
                self.send_lot_example(url.query)
            elif url.path == "/api/lot":
                query = parse_qs(url.query, keep_blank_values=True)
                selection = {key: values[0] for key, values in query.items() if len(values) == 1}
                if len(query) != len(selection) or frozenset(selection.items()) not in lot_queries:
                    self.send_json(400, {"status": "unknown_lot_query"})
                    return
                try:
                    response = lot_lookup(selection, lot_command)
                    if not isinstance(response, dict) or response.get("status") not in {"eligible", "no_eligible_lot"}:
                        raise ValueError("Unexpected lot service result")
                    if any(response.get(field) != value for field, value in selection.items()):
                        raise ValueError("Lot service returned another request")
                except (OSError, ValueError, URLError, subprocess.SubprocessError):
                    self.send_json(503, {"status": "sco_unavailable"})
                    return
                self.send_json(200, response)
            elif url.path in ASSETS:
                asset, content_type = ASSETS[url.path]
                path = assets / asset
                if path.is_file():
                    self.send_data(200, content_type, path.read_bytes())
                else:
                    self.send_json(404, {"status": "not_found"})
            else:
                self.send_json(404, {"status": "not_found"})

        def rehearse_receipt(self, *, joint=False):
            if rehearsal is None:
                self.send_json(404, {"status": "receipt_simulation_unavailable"})
                return
            try:
                if self.headers.get_content_type() != "application/json":
                    raise ValueError("Expected JSON request")
                length = int(self.headers.get("Content-Length", "0"))
                if not 1 <= length <= (1024 if joint else 512):
                    raise ValueError("Invalid request length")
                original_timeout = self.connection.gettimeout()
                self.connection.settimeout(3)
                try:
                    body = json.loads(self.rfile.read(length))
                finally:
                    self.connection.settimeout(original_timeout)
                fields = ({"order_id", "reference_inputs", "reference_simulation_sha256", "primary_quantity", "secondary"}
                          if joint else {"order_id", "quantity", "arrival", "expiry"})
                if not isinstance(body, dict) or body.keys() != fields:
                    raise ValueError("Unexpected receipt request fields")
                order_id = body.pop("order_id")
                if not isinstance(order_id, str) or not order_id:
                    raise ValueError("Expected an order ID")
            except TimeoutError:
                self.close_connection = True
                self.send_json(408, {"status": "receipt_request_timeout"})
                return
            except (TypeError, ValueError):
                self.send_json(400, {"status": "invalid_request"})
                return
            if not rehearsal.available_for(order_id):
                self.send_json(404, {"status": "receipt_case_not_found"})
                return
            status, result = 503, {"status": "receipt_simulation_busy"}
            if not rehearsal_admission.acquire(blocking=False):
                self.send_json(status, result)
                return
            try:
                # Nearby requests can share the next free slot, without
                # leaving unbounded HTTP threads waiting for the solver.
                if rehearsal_slots.acquire(timeout=1.5):
                    try:
                        run = rehearsal.rehearse_joint if joint else rehearsal.rehearse
                        status, result = 200, run(order_id, body)
                    except ValueError as exc:
                        status, result = 400, {"status": "invalid_receipt", "detail": str(exc)}
                    except (RuntimeError, OverflowError):
                        status, result = 503, {"status": "receipt_simulation_unavailable"}
                    finally:
                        rehearsal_slots.release()
            finally:
                rehearsal_admission.release()
            self.send_json(status, result)

        def read_summary(self):
            if self.headers.get("Sec-Fetch-Site") == "cross-site":
                self.send_json(403, {"status": "summary_origin"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if self.headers.get_content_type() != "application/json" or not 1 <= length <= 4096:
                    raise ValueError("Invalid summary request")
                original_timeout = self.connection.gettimeout()
                self.connection.settimeout(3)
                try:
                    raw = self.rfile.read(length)
                finally:
                    self.connection.settimeout(original_timeout)
                body = json.loads(raw)
                if not isinstance(body, dict) or body.keys() not in (
                    {"language", "text"}, {"language", "text", "voice"},
                ):
                    raise ValueError("Invalid summary request fields")
                language, content, voice = body["language"], body["text"], body.get("voice")
                if "voice" in body and voice not in GPT_VOICES:
                    raise ValueError("Invalid GPT voice")
                if not isinstance(language, str) or language not in VOICES or not isinstance(content, str):
                    raise ValueError("Invalid summary language or text")
                content = " ".join(content.split())
                if not 1 <= len(content) <= MAX_SUMMARY_CHARACTERS or any(ord(c) < 32 for c in content):
                    raise ValueError("Invalid summary length or control character")
            except TimeoutError:
                self.close_connection = True
                self.send_json(408, {"status": "summary_request_timeout"})
                return
            except (ValueError, TypeError):
                self.send_json(400, {"status": "invalid_summary"})
                return

            if voice is not None and not gpt_voice_available():
                self.send_json(503, {"status": "summary_voice_unavailable"})
                return
            if not speech_slot.acquire(blocking=False):
                self.send_json(503, {"status": "summary_busy"})
                return
            try:
                if voice is not None and not hosted_voice_budget_available(reserve=True):
                    self.send_json(429, {"status": "summary_voice_budget"})
                    return
                wave = (synthesize_summary(language, content) if voice is None
                        else synthesize_gpt_summary(language, content, voice))
            except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
                self.send_json(503, {"status": "summary_voice_unavailable"})
                return
            finally:
                speech_slot.release()
            try:
                self.send_data(200, "audio/wav", wave)
            except (BrokenPipeError, ConnectionResetError):
                # The page stopped listening while the audio was sent (pause, replay or navigation). Close this
                # connection without a second response. The slot is already free and the spent budget stays spent.
                self.close_connection = True

        def group_selection(self, *, summary=False):
            if group_status != 200:
                self.send_json(group_status, group_view)
                return
            if self.headers.get("Sec-Fetch-Site") == "cross-site":
                self.send_json(403, {"status": "monday_group_origin"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if self.headers.get_content_type() != "application/json" or not 1 <= length <= 65536:
                    raise ValueError("Invalid group selection request")
                old_timeout = self.connection.gettimeout()
                self.connection.settimeout(3)
                try:
                    body = json.loads(self.rfile.read(length))
                finally:
                    self.connection.settimeout(old_timeout)
                fields = {"snapshot_sha256", "life_days", "selected_order_ids", "excluded_order_ids"}
                if summary:
                    fields.add("group_keys")
                if not isinstance(body, dict) or body.keys() != fields:
                    raise ValueError("Invalid group selection fields")
                life = body["life_days"]
                if type(life) is not int or str(life) not in group_view["lives"]:
                    raise ValueError("Unsupported group validity")
                selected, excluded = body["selected_order_ids"], body["excluded_order_ids"]
                for ids in (selected, excluded):
                    if (not isinstance(ids, list) or len(ids) > group_view["held"]
                            or any(not isinstance(value, str) or not value for value in ids)
                            or len(set(ids)) != len(ids)):
                        raise ValueError("Invalid basket list")
                if summary:
                    keys = body["group_keys"]
                    if (not isinstance(keys, list) or not 1 <= len(keys) <= len(group_view["groups"])
                            or any(not isinstance(key, str) for key in keys) or len(set(keys)) != len(keys)):
                        raise ValueError("Invalid group list")
                    groups = [group for group in group_view["groups"] if group["key"] in keys]
                    group_order_ids = {
                        order_id for group in groups for lane in [group["same_solution"], *group["similar"]]
                        if lane is not None for order_id in lane["order_ids"]
                    }
                    if excluded or len(groups) != len(keys) or set(selected) != group_order_ids:
                        raise ValueError("Selection does not match marked groups")
            except TimeoutError:
                self.close_connection = True
                self.send_json(408, {"status": "monday_group_timeout"})
                return
            except (TypeError, ValueError):
                self.send_json(400, {"status": "invalid_monday_group_selection"})
                return
            if body["snapshot_sha256"] != group_view["snapshot_sha256"]:
                self.send_json(409, {"status": "monday_group_snapshot_changed"})
                return
            if not group_slots.acquire(blocking=False):
                self.send_json(503, {"status": "monday_group_simulation_busy"})
                return
            try:
                result = preview_monday_groups(stock_snapshot, group_inbound, life, selected, excluded)
            except ValueError:
                self.send_json(400, {"status": "invalid_monday_group_selection"})
                return
            except (RuntimeError, OverflowError):
                self.send_json(503, {"status": "monday_group_simulation_unavailable"})
                return
            finally:
                group_slots.release()
            if summary:
                return groups, result
            self.send_json(200, {**result, "snapshot_sha256": group_view["snapshot_sha256"]})

        def summarize_group_selection(self):
            if not model_command:
                self.send_json(503, {"status": "monday_group_summary_unavailable"})
                return
            if not group_summary_slot.acquire(blocking=False):
                self.send_json(503, {"status": "monday_group_summary_busy"})
                return
            try:
                selection = self.group_selection(summary=True)
                if selection is None:
                    return
                try:
                    facts = group_actions.summary_facts(*selection)
                except ValueError as exc:
                    LOGGER.warning("Monday group facts invalid: %s", exc)
                    self.send_json(503, {"status": "monday_group_facts_invalid"})
                    return
                counts = {key: facts[key] for key in ("checked", "joint_on_time")}
                evidence = [{"id": "preview", "label": "Joint simulation",
                             "detail": json.dumps(counts)}]
                candidates = [{"id": "timing", "label": "Review the joint on-time estimate",
                               "priority": 0, "evidence_ids": ["preview"]}]
                reasons = {}
                for index, reason in enumerate(facts["reasons"]):
                    reason_id = f"group-{index}"
                    reasons[reason_id] = reason
                    evidence.append({"id": reason_id, "label": "Calculated group reason",
                                     "detail": json.dumps(reason)})
                    label = ("Check shared-stock competition" if reason["kind"] == "competition"
                             else "Confirm the incoming component's shelf life")
                    candidates.append({"id": reason_id, "label": label,
                                       "priority": index + 1, "evidence_ids": ["preview", reason_id]})
                try:
                    suggestion, unavailable = live_suggestion({
                        "id": "monday-group-selection", "title": "Group selection",
                        "focus": "Select one verified reason or the timing estimate to emphasize",
                        "evidence": evidence, "candidates": candidates,
                    })
                except (KeyError, TypeError, ValueError):
                    self.send_json(503, {"status": "monday_group_summary_failed"})
                    return
                if unavailable == "busy":
                    self.send_json(503, {"status": "monday_group_summary_busy"})
                    return
                if unavailable == "budget":
                    self.send_json(429, {"status": "monday_group_summary_budget"})
                    return
                choice = suggestion.get("action_id") if isinstance(suggestion, dict) else None
                if (not isinstance(choice, str) or suggestion.get("mode") != "live"
                        or (choice != "timing" and choice not in reasons)):
                    self.send_json(503, {"status": "monday_group_summary_failed"})
                    return
                reason = reasons.get(choice)
                self.send_json(200, {**counts, "focus": reason["kind"] if reason else "timing",
                                     **({"sku": reason["sku"]} if reason and reason["kind"] == "main_part" else {})})
            finally:
                group_summary_slot.release()

        def do_POST(self):
            if self.path == "/api/monday/groups/preview":
                self.group_selection()
                return
            if self.path == "/api/monday/groups/summary":
                self.summarize_group_selection()
                return
            if self.path == "/api/read-summary":
                self.read_summary()
                return
            if self.path in {"/api/rehearse-receipt", "/api/rehearse-joint-receipt"}:
                self.rehearse_receipt(joint=self.path == "/api/rehearse-joint-receipt")
                return
            if self.path == "/api/sam/shortage/decide":
                from scripts.native_shortage_issue import api_decide
                length = int(self.headers.get("Content-Length", "0") or 0)
                self.send_json(*api_decide(self.rfile.read(length) if 0 < length <= 256 else b"{}"))
                return
            if self.path == "/api/step-suggestion":
                self.step_suggestion()
                return
            if self.path != "/api/triage/priority":
                self.send_json(404, {"status": "not_found"})
                return
            try:
                if self.headers.get_content_type() != "application/json":
                    raise ValueError("Expected JSON request")
                length = int(self.headers.get("Content-Length", "0"))
                if not 1 <= length <= 1024:
                    raise ValueError("Invalid request length")
                body = json.loads(self.rfile.read(length))
                if not isinstance(body, dict) or set(body) != {"id", "mode"}:
                    raise ValueError("Invalid priority request")
                scenario = scenarios[body["id"]]
                mode = body["mode"]
                if mode not in {"live", "deterministic"}:
                    raise ValueError("Invalid mode")
            except (KeyError, ValueError, TypeError):
                self.send_json(400, {"status": "invalid_request"})
                return
            result = compare_suggestion(scenario, mode)
            self.send_json(200, result)

    return DemoHandler


class ReviewerHTTPServer(ThreadingHTTPServer):
    # A cold browser opens parallel connections for the first page's assets.
    request_queue_size = max(64, ThreadingHTTPServer.request_queue_size)


def bind_loopback(port, routes, port_fallback):
    try:
        return ReviewerHTTPServer(("127.0.0.1", port), routes)
    except OSError as exc:
        if not port_fallback or exc.errno != errno.EADDRINUSE:
            raise
        return ReviewerHTTPServer(("127.0.0.1", 0), routes)


def open_reviewer_browser(url):
    desktop_environment = {
        "BROWSER", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES",
        "PATH", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR", "USERPROFILE", "WAYLAND_DISPLAY", "WINDIR",
        "XAUTHORITY", "XDG_RUNTIME_DIR",
    }
    env = {key: value for key, value in os.environ.items() if key in desktop_environment}
    opener = "import sys, webbrowser; raise SystemExit(0 if webbrowser.open_new_tab(sys.argv[1]) else 1)"
    try:
        result = subprocess.run([sys.executable, "-I", "-c", opener, url], env=env,
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                timeout=10)
        if result.returncode == 0:
            return
    except (OSError, subprocess.TimeoutExpired):
        pass
    print(f"Open this demo address in your browser: {url}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    parser.add_argument("--recovery-catalog", type=Path)
    parser.add_argument("--supplier-coverage", type=Path)
    parser.add_argument("--workqueue", type=Path)
    parser.add_argument("--stock-snapshot", type=Path)
    parser.add_argument("--port", type=int, default=8762)
    parser.add_argument("--port-fallback", action="store_true", help="use an available local port if the requested port is busy")
    parser.add_argument("--compose-bind", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--open-browser", action="store_true", help="open the bound loopback address in the local browser")
    parser.add_argument("--model-command", default=os.environ.get("IS50_MODEL_COMMAND"))
    parser.add_argument("--lot-command")
    parser.add_argument("--live-budget", type=int, default=DEFAULT_LIVE_BUDGET,
                        help="maximum live calls per demo process, shared across model routes")
    parser.add_argument("--voice-budget", type=int, default=DEFAULT_VOICE_BUDGET,
                        help="maximum GPT voice attempts per demo process (0 disables GPT voice)")
    args = parser.parse_args()
    if args.live_budget < 0:
        parser.error("--live-budget must be nonnegative")
    if args.voice_budget < 0:
        parser.error("--voice-budget must be nonnegative")
    if args.compose_bind:
        try:
            require_isolation(None, COMPOSE_CONTAINER)
        except ValueError as exc:
            parser.error(str(exc))
    catalog = json.loads(args.catalog.read_text(encoding="utf-8"))
    recovery = (json.loads(args.recovery_catalog.read_text(encoding="utf-8"))
                if args.recovery_catalog else None)
    supplier = (json.loads(args.supplier_coverage.read_text(encoding="utf-8"))
                if args.supplier_coverage else None)
    workqueue = json.loads(args.workqueue.read_text(encoding="utf-8")) if args.workqueue else None
    stock_snapshot = json.loads(args.stock_snapshot.read_text(encoding="utf-8")) if args.stock_snapshot else None
    assets = Path(__file__).resolve().parents[1] / "operator"
    if workqueue is not None and "receiving_horizon" not in workqueue:
        fixture = assets / "receiving-horizon.json"
        if fixture.is_file():
            try:
                workqueue["receiving_horizon"] = json.loads(fixture.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                workqueue["receiving_horizon"] = {}
    model_command = shlex.split(args.model_command) if args.model_command else None
    if model_command is None and os.environ.get(GPT_TRIAGE_KEY_ENV, "").strip():
        model_command = [sys.executable, "-m", "scripts.gpt_triage"]
    routes = handler_for(
        catalog, assets, model_command,
        shlex.split(args.lot_command) if args.lot_command else None, args.live_budget,
        recovery=recovery, supplier_coverage=supplier, workqueue=workqueue, stock_snapshot=stock_snapshot,
        source_root=assets.parent, voice_budget=args.voice_budget, compose_docs=args.compose_bind,
    )
    try:
        server = (ReviewerHTTPServer(("0.0.0.0", args.port), routes) if args.compose_bind
                  else bind_loopback(args.port, routes, args.port_fallback))
    except OSError as exc:
        if exc.errno != errno.EADDRINUSE:
            raise
        parser.exit(1, f"Could not start reviewer demo. Port {args.port} is busy. Retry with a different --port.\n")
    with server:
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"Reviewer demo at {url}", flush=True)
        if args.open_browser:
            Thread(target=open_reviewer_browser, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
