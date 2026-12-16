"""Check the public reviewer path without credentials or model calls."""
import argparse
from datetime import date, timedelta
from hashlib import sha256
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import ssl
import sys
from time import perf_counter
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.assets = []
        self.headings = []
        self.heading = None
        self.by_id = {}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if attrs.get("id"):
            self.by_id[attrs["id"]] = (tag, attrs)
        if tag == "link" and attrs.get("rel") == "stylesheet" and attrs.get("href"):
            self.assets.append(attrs["href"])
        if tag == "script" and attrs.get("src"):
            self.assets.append(attrs["src"])
        if tag in {"h1", "h2", "h3", "h4"}:
            self.heading = []

    def handle_data(self, data):
        if self.heading is not None:
            self.heading.append(data)

    def handle_endtag(self, tag):
        if tag in {"h1", "h2", "h3", "h4"} and self.heading is not None:
            self.headings.append("".join(self.heading).strip().casefold())
            self.heading = None


def supplier_entry(html):
    """Require the actual recovery link, not an unrelated occurrence of the copy."""
    class Link(Page):
        active = False

        def handle_starttag(self, tag, attrs):
            super().handle_starttag(tag, attrs)
            if tag == "a":
                self.active = dict(attrs).get("id") == "supplier-recovery-link"

        def handle_data(self, data):
            if self.active:
                label.append(data)

        def handle_endtag(self, tag):
            if tag == "a":
                self.active = False

    label = []
    parser = Link()
    parser.feed(html)
    return " ".join("".join(label).split()) in (
        "Simulate this shipment", "Simulate inbound recovery for this order")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def valid_url(address):
    if not isinstance(address, str) or any(ord(char) <= 32 or ord(char) == 127 for char in address):
        return False
    try:
        url = urlsplit(address)
        if url.username is not None or url.password is not None or url.query or url.fragment or not url.hostname:
            return False
        if url.port == 0 or url.netloc.endswith(":"):
            return False
    except ValueError:
        return False
    return url.scheme == "https" or (url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"})


# Search prefixes from the English walkthrough, kept here so the rehearsal
# exercises the same queue discovery path as the instructions.
WALKTHROUGH_CASES = {
    "5dd8951b": ("recoverable", 97, 4),
    "0543916a": ("blocked", 98, None),
}


def check_contextual_walkthrough(fetch, record, *, native_kpi=False):
    if not __package__:
        # Preserve running this checker directly from a source checkout.
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from scripts.verify_recovery_receipt import verify_receipt

    queue = json.loads(fetch("api/order-queue"))
    triage_html = fetch("")
    record("physical and pick-plan quantities labelled separately", b"Physical units in this lot" in triage_html
           and any(label in triage_html for label in (
               b"Eligible units left in the saved pick plan", b"Eligible units left for this ingredient",
           )))
    for page, text in (
        ("queue.html", b"Find a Blocked Order"),
        ("suppliers.html", None),
        ("recovery.html", b"Order &amp; Inbound Purchase Lead"),
    ):
        raw = fetch(page)
        record(f"{page} entry surface", supplier_entry(raw.decode()) if text is None else text in raw)
        parsed = Page()
        parsed.feed(raw.decode())
        for asset in parsed.assets:
            if not asset.endswith("styles.css"):
                fetch(asset)

    for prefix, (expected, fefo_count, risk_savings) in WALKTHROUGH_CASES.items():
        matches = [row for row in queue["orders"] if row["order_id"].startswith(prefix)]
        if len(matches) != 1:
            raise ValueError(f"Walkthrough prefix {prefix} must identify exactly one order")
        row = matches[0]
        order_id = row["order_id"]
        query = urlencode({"order_id": order_id})
        case = json.loads(fetch("api/order-case?" + query))
        supplier = json.loads(fetch("api/supplier-coverage?" + query))
        deck = json.loads(fetch("api/inbound-recovery?" + query))
        if native_kpi:
            performance = supplier["performance"]
            native = performance.get("native_verification", {})
            record(f"{prefix} reconciled SCO Business KPI",
                   native.get("cube") == "IS50SupplierDelivery"
                   and native.get("warehouse_id") == "LOC-WARE-001"
                   and native.get("as_of") == performance["as_of"] == "2026-12-11"
                   and native.get("supplier_count") == len(performance["suppliers"]) == 6
                   and performance["overall"] == {"on_time": 994, "eligible": 1667, "late": 673})
        record(f"{prefix} same order from queue to simulation", row["supplier_available"]
               and order_id == case["id"] == supplier["case"]["order_id"] == deck["order_id"]
               and row["ship_by"] == case["certificate"]["ship_by"] == supplier["case"]["ship_by"] == deck["ship_by"])
        lead = deck["native_lead"]
        linked_lead = any(entry.get("status") == "Shipped"
                          and all(entry.get(field) == value for field, value in lead.items())
                          for entry in supplier["shipments"])
        record(f"{prefix} purchase evidence and hold", linked_lead
               and supplier["case"]["sku"] == deck["sku"] == case["lot_query"]["sku"]
               and supplier["case"]["release_allowed"] is False
               and lead["shelf_life_verified"] is False and supplier["simulation_available"] is True
               and supplier["simulation_lead"] == lead)

        lot_query = case["lot_query"]
        lot = json.loads(fetch("api/lot?" + urlencode(lot_query)))
        blocked_sku = next(part for part in case["certificate"]["components"] if part["sku"] == deck["sku"])
        record(f"{prefix} physical lot and pick-plan shortage",
               all(lot[field] == value for field, value in lot_query.items())
               and lot["status"] == "eligible" and lot["quantity"] > 0
               and blocked_sku["short_after_allocation"] == deck["deficit_units"] > 0,
               lot_status=lot["status"], physical_units=lot["quantity"],
               eligible_after_allocation=blocked_sku["eligible_after_allocation"],
               deficit_units=deck["deficit_units"])

        scenarios = {entry["id"]: entry for entry in deck["scenarios"]}
        context = {key: value for key, value in deck.items() if key != "scenarios"}
        minimum = scenarios["minimum_receipt"]["simulation"]
        fefo = minimum["same_input_fefo"]
        record(f"{prefix} minimum receipt versus FEFO",
               minimum["status"] == expected and fefo["complete_orders"] == fefo_count
               and (minimum["after"]["target_complete"] if expected == "recoverable"
                    else minimum["after"] == minimum["before"])
               and (risk_savings is None or (
                   minimum["after"]["complete_orders"] == fefo_count and
                   fefo["remaining_at_risk"] - minimum["after"]["remaining_at_risk"] == risk_savings
               )),
               result=minimum["status"], same_input_fefo=fefo["complete_orders"],
               resulting_complete=minimum["after"]["complete_orders"])
        for control_id in ("expiry_boundary", "late_receipt", "no_receipt"):
            control = scenarios[control_id]["simulation"]
            record(f"{prefix} {control_id} preserves plan",
                   control["status"] == "blocked" and control["after"] == control["before"]
                   and control["result_plan_sha256"] == control["reference_plan_sha256"])
        for scenario in scenarios.values():
            verify_receipt({**context, "scenario": scenario})
        record(f"{prefix} downloadable receipt fingerprints", all(
            entry["simulation"]["snapshot_sha256"] == queue["snapshot"]["sha256"]
            and not entry["simulation"]["violations"] and not entry["simulation"]["displaced_order_ids"]
            and len(entry["simulation"]["protected_order_ids"]) == 96
            for entry in scenarios.values()
        ), scenarios=len(scenarios))

    missing = fetch("api/inbound-recovery?order_id=walkthrough-missing", expected_status=404)
    record("unknown order does not serve an example", json.loads(missing) == {"status": "order_view_not_found"})


def check_coverage_repair(fetch, record, *, guarded_capacity=False):
    from rushproof.dual_receipt import build_dual_receipt
    from rushproof.inbound_recovery import CONTEXT_FIELDS
    from scripts.verify_recovery_receipt import verify_receipt

    receiving_page = Page()
    receiving_page.feed(fetch("recovery.html").decode())
    tag, attrs = receiving_page.by_id.get("receiving-decision", ("", {}))
    record("receiving decision starts hidden and names its two conditions and actions",
           tag == "section" and "hidden" in attrs and attrs.get("aria-labelledby") == "receiving-decision-heading"
           and receiving_page.by_id.get("receiving-decision-heading", ("", {}))[0] == "h5"
           and all(
               receiving_page.by_id.get(f"receiving-{choice}-{field}", ("", {}))[0] == element
               for choice in ("full", "partial") for field, element in (("condition", "dt"), ("action", "dd"))
           ))

    first_link, first_attrs = receiving_page.by_id.get("receiving-first-purchase-link", ("", {}))
    _, context_attrs = receiving_page.by_id.get("inbound-context-panel", ("", {}))
    record("receiving check links to purchase evidence in the same order",
           first_link == "a" and first_attrs.get("href") == "#inbound-context-panel"
           and context_attrs.get("tabindex") == "-1"
           and all(element in receiving_page.by_id for element in ("receiving-physical-check", "receiving-first-lot",
                                                                    "receiving-observation-note")))

    queue = json.loads(fetch("api/order-queue"))
    if guarded_capacity:
        anchors = (("50e1fd5c", 133, 126, -51, 12, 5), ("02a33955", 148, 140, -11, 18, 10))
        strategy = "guarded_eligible_capacity"
    else:
        anchors = (("50e1fd5c", 131, 126, -22, 10, 5), ("02a33955", 143, 140, 53, 14, 11))
        strategy = None
    for prefix, complete, fefo_complete, risk_delta, candidate_only, fefo_only in anchors:
        matches = [row["order_id"] for row in queue["orders"] if row["order_id"].startswith(prefix)]
        if len(matches) != 1:
            raise ValueError(f"Expected one walkthrough order with prefix {prefix}")
        if prefix == "50e1fd5c":
            record("first-visit link opens the pinned coverage example",
                   json.loads(fetch("api/reviewer-example")) == {"order_id": matches[0]})
        deck = json.loads(fetch("api/inbound-recovery?" + urlencode({"order_id": matches[0]})))
        scenarios = {row["id"]: row for row in deck["scenarios"]}
        initial = scenarios["full_quantity"]["simulation"]
        alternative = scenarios["coverage_repair"]["simulation"]
        fefo = alternative["same_input_fefo"]
        after = alternative["after"]
        record(f"{prefix} alternative uses the same blocked full receipt",
               initial["status"] == "blocked" and initial["before"] == initial["after"]
               and initial["proposal"]["lot"] == alternative["proposal"]["lot"]
               and initial["same_input_fefo"] == fefo
               and initial["protected_order_ids"] == alternative["protected_order_ids"])
        record(f"{prefix} alternative covers target and beats FEFO with the same inputs",
               alternative["status"] == "recoverable" and after["target_complete"] is True
               and after["complete_orders"] == complete and fefo["complete_orders"] == fefo_complete
               and after["remaining_at_risk"] - fefo["remaining_at_risk"] == risk_delta
               and alternative.get("allocation_strategy") == strategy
               and len(alternative["protected_order_ids"]) == 96
               and not alternative["violations"] and not alternative["displaced_order_ids"])
        impact = deck.get("dispatch_impact", {})
        alternative_rows = impact.get("alternative_only", [])
        fefo_rows = impact.get("fefo_only", [])
        record(f"{prefix} dispatch impact matches the exclusive simulation order sets",
               impact.get("scenario_id") == "coverage_repair" and impact.get("protected_count") == 96
               and len(alternative_rows) == candidate_only and len(fefo_rows) == fefo_only
               and sorted(row["order_id"] for row in alternative_rows) == sorted(alternative["covered_by_candidate_only"])
               and sorted(row["order_id"] for row in fefo_rows) == sorted(alternative["covered_by_same_input_fefo_only"]))
        if prefix == "50e1fd5c":
            record("featured example distinguishes earlier FEFO-only dispatch dates",
                   min(row["ship_by"] for row in alternative_rows) == "2026-12-20"
                   and min(row["ship_by"] for row in fefo_rows) == "2026-12-17"
                   and max(row["ship_by"] for row in fefo_rows) == "2026-12-19")
            record("featured example proves the secondary PART004 shortage with the same receipt",
                   deck.get("dispatch_constraint") == {
                       "scenario_id": "coverage_repair", "sku": "PART004",
                       "demand_units": 28, "capacity_upper_bound": 26,
                       "cohort_order_count": 17, "ship_by_through": "2026-12-22",
                   })
        follow_up = deck.get("dispatch_replenishment", {})
        record(f"{prefix} second receipt uses a different SCO shipment",
               follow_up.get("scenario_id") == "coverage_repair"
               and follow_up.get("shipment_id") != deck["native_lead"]["shipment_id"]
               and follow_up.get("protected_count") == 96
               and follow_up.get("hypothetical_receipt_units", 0) > 0)
        if prefix == "50e1fd5c":
            record("featured second receipt keeps the earlier promises under an explicit shelf-life hypothesis",
                   follow_up.get("sku") == "PART004" and follow_up.get("eta") == "2026-12-13"
                   and follow_up.get("announced_quantity") == 120
                   and follow_up.get("hypothetical_receipt_units") == 2
                   and follow_up.get("hypothetical_minimum_expiry") == "2027-01-08"
                   and follow_up.get("cohort_order_count") == 30)
        cohort, quantity = (30, 2) if prefix == "50e1fd5c" else (44, 3)
        partial = deck.get("dispatch_partial_receipt", {})
        record(f"{prefix} one fewer eligible unit leaves the target on hold",
               partial.get("scenario_id") == "coverage_repair" and partial.get("mode") == "simulation"
               and partial.get("received_units") == quantity - 1 and partial.get("required_units") == quantity
               and partial.get("expiry") == follow_up.get("hypothetical_minimum_expiry") == "2027-01-08"
               and partial.get("cohort_order_count") == cohort and partial.get("covered_order_count") == cohort - 1
               and partial.get("protected_count") == 96 and partial.get("target_complete") is False
               and partial.get("uncovered_order_ids") == matches)
        attachment = json.loads(fetch("api/dual-receipt?" + urlencode({"order_id": matches[0]})))
        record(f"{prefix} downloaded receipt matches the verified two-shipment evidence",
               build_dual_receipt(deck) == attachment and "dispatch_partial_receipt" not in attachment)
        context = {key: deck[key] for key in (*CONTEXT_FIELDS, "evidence_sha256")}
        verify_receipt({**context, "scenario": scenarios["coverage_repair"]})
        record(f"{prefix} alternative receipt fingerprints", True)

    controls = [row["order_id"] for row in queue["orders"] if row["order_id"].startswith("0543916a")]
    record("control order is present in the queue", len(controls) == 1)
    if len(controls) == 1:
        control_deck = json.loads(fetch("api/inbound-recovery?" + urlencode({"order_id": controls[0]})))
        record("quantity control without a coverage repair has no shortage proof",
               "dispatch_constraint" not in control_deck and "dispatch_replenishment" not in control_deck
               and "dispatch_partial_receipt" not in control_deck and all(row["id"] != "coverage_repair" for row in control_deck["scenarios"]))


def check_additional_coverage(fetch, record, *, expected_snapshot=None):
    if not __package__:
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from rushproof.inbound_recovery import CONTEXT_FIELDS
    from rushproof.recovery import GUARDED_CAPACITY
    from scripts.verify_recovery_receipt import verify_receipt

    queue = json.loads(fetch("api/order-queue"))
    for prefix, (complete, risk_savings) in {"75fdec50": (141, 58), "87dc1ecf": (139, 23)}.items():
        orders = [row["order_id"] for row in queue["orders"] if row["order_id"].startswith(prefix)]
        record(f"{prefix} additional order is present in the queue", len(orders) == 1)
        if len(orders) != 1:
            continue
        order_id = orders[0]
        query = urlencode({"order_id": order_id})
        deck = json.loads(fetch("api/inbound-recovery?" + query))
        supplier = json.loads(fetch("api/supplier-coverage?" + query))
        lead = deck["native_lead"]
        linked_lead = any(row.get("status") == "Shipped"
                          and all(row.get(field) == value for field, value in lead.items())
                          for row in supplier["shipments"])
        record(f"{prefix} same snapshot, purchase evidence, and physical hold",
               order_id == deck["order_id"] == supplier["case"]["order_id"]
               and deck["snapshot_sha256"] == queue["snapshot"]["sha256"]
               and lead["quantity"] == 117 and lead["shelf_life_verified"] is False
               and linked_lead and supplier["case"]["release_allowed"] is False)

        scenarios = {scenario["id"]: scenario for scenario in deck["scenarios"]}
        controls = ("full_quantity", "expiry_boundary", "late_receipt")
        missing = [name for name in ("coverage_repair", *controls) if name not in scenarios]
        record(f"{prefix} additional coverage catalog", not missing, **({"missing": missing} if missing else {}))
        repair = scenarios.get("coverage_repair")
        if repair is not None:
            sim = repair["simulation"]
            before, after, fefo = (sim[key] for key in ("before", "after", "same_input_fefo"))
            record(f"{prefix} guarded alternative covers the basket above the same-input FEFO total",
                   sim["status"] == "recoverable" and sim.get("allocation_strategy") == GUARDED_CAPACITY
                   and before["target_complete"] is False and after["target_complete"] is True
                   and after["complete_orders"] == complete and fefo["complete_orders"] == 132
                   and fefo["target_complete"] is False
                   and fefo["remaining_at_risk"] - after["remaining_at_risk"] == risk_savings
                   and len(sim["protected_order_ids"]) == 96 and not sim["displaced_order_ids"]
                   and not sim["violations"],
                   complete=after["complete_orders"], comparator=fefo["complete_orders"])
        for name in controls:
            scenario = scenarios.get(name)
            if scenario is None:
                continue
            blocked = scenario["simulation"]
            record(f"{prefix} {name} keeps its prior plan",
                   blocked["status"] == "blocked" and blocked["after"] == blocked["before"]
                   and blocked["result_plan_sha256"] == blocked["reference_plan_sha256"])
        if repair is not None:
            context = {field: deck[field] for field in (*CONTEXT_FIELDS, "evidence_sha256")}
            proof = verify_receipt({**context, "scenario": repair}, expected_snapshot)
            record(f"{prefix} additional coverage receipt",
                   expected_snapshot is None or proof["snapshot_replayed"] is True,
                   snapshot_replayed=proof["snapshot_replayed"])


def check_editable_receipt(fetch, record, *, joint_receipt=False, build_snapshot=None):
    from rushproof.operator_joint_receipt import SCHEMA_VERSION as JOINT_RECEIPT_SCHEMA
    from scripts.verify_joint_receipt import verify_expiry_only_pair
    from scripts.verify_recovery_receipt import verify_receipt

    queue = json.loads(fetch("api/order-queue"))
    html = fetch("recovery.html")
    record("editable receipt inputs and comparison are present",
           b'id="editable-receipt-form"' in html and b'id="editable-dispatch-impact"' in html
           and b'id="editable-ingredient-fit"' in html)
    for prefix, expected in (("50e1fd5c", (128, 11, 5, 5)), ("02a33955", (133, 20, 9, 8))):
        order_ids = [row["order_id"] for row in queue["orders"] if row["order_id"].startswith(prefix)]
        if len(order_ids) != 1:
            raise ValueError(f"Walkthrough prefix {prefix} must identify exactly one order")
        order_id = order_ids[0]
        deck = json.loads(fetch("api/inbound-recovery?" + urlencode({"order_id": order_id})))
        cutoff = date.fromisoformat(deck["expiry_cutoff_exclusive"])
        inputs = {
            "order_id": order_id, "quantity": 58, "arrival": deck["native_lead"]["eta"],
            "expiry": (cutoff + timedelta(days=1)).isoformat(),
        }
        receipt = json.loads(fetch("api/rehearse-receipt", inputs))
        scenario = receipt["scenario"]
        projection, simulation = scenario["dispatch_impact"], scenario["simulation"]
        alternative, fefo = projection["alternative_only"], projection["fefo_only"]
        earlier = sum(row["ship_by"] < alternative[0]["ship_by"] for row in fefo) if alternative else 0
        verified = verify_receipt(receipt)
        record(f"{prefix} editable hypothesis and dispatch dates",
               deck["editable_receipt_available"] is True and receipt["evidence_sha256"] == deck["evidence_sha256"]
               and verified["order_id"] == order_id and verified["scenario"] == "operator_receipt"
               and simulation["status"] == "recoverable" and simulation["after"]["target_complete"] is True
               and simulation["same_input_fefo"]["complete_orders"] == 122 and projection["protected_count"] == 96
               and (simulation["after"]["complete_orders"], len(alternative), len(fefo), earlier) == expected,
               earlier_fefo_only=earlier, protected=projection["protected_count"])
        proof = scenario["dispatch_constraint"]
        demand, through = (28, "2026-12-22") if prefix == "50e1fd5c" else (29, "2026-12-27")
        record(f"{prefix} eligible capacity for the editable hypothesis",
               proof == {"scenario_id": "operator_receipt", "sku": "PART004", "demand_units": demand,
                         "capacity_upper_bound": 26, "cohort_order_count": 17, "ship_by_through": through},
               eligible_capacity=proof["capacity_upper_bound"], demand=proof["demand_units"])
        fit = scenario["ingredient_fit"]
        first_units = 59 if prefix == "50e1fd5c" else 60
        record(f"{prefix} exact shortages for the same deadlines",
               fit == {
                   "scenario_id": "operator_receipt", "cohort_order_count": 27, "protected_count": 96,
                   "ingredients": [
                       {"sku": "PART001", "required_units": first_units, "assignable_units": 58,
                        "shortfall_units": first_units - 58, "first_short_date": through},
                       {"sku": "PART004", "required_units": demand, "assignable_units": 26,
                        "shortfall_units": demand - 26, "first_short_date": through},
                   ],
               },
               ingredients=fit["ingredients"])
        if joint_receipt:
            lead = receipt["joint_receipt_option"]
            joint_inputs = {
                "order_id": order_id, "reference_inputs": scenario["inputs"],
                "reference_simulation_sha256": simulation["simulation_sha256"],
                "primary_quantity": first_units,
                "secondary": {"quantity": demand - 26, "arrival": lead["eta"], "expiry": "2027-01-08"},
            }
            joint = json.loads(fetch("api/rehearse-joint-receipt", joint_inputs))
            if build_snapshot is not None:
                record(f"{prefix} live receipt protocol and build stock",
                       type(joint["schema_version"]) is int and joint["schema_version"] == JOINT_RECEIPT_SCHEMA
                       and joint["reference"]["scenario"]["simulation"]["snapshot_sha256"] == build_snapshot,
                       receipt_schema_version=joint["schema_version"])
            complete = joint["result"]
            record(f"{prefix} two receipts fit the same group with reserved orders kept",
                   joint["mode"] == "hypothetical" and lead["sku"] == "PART004" and lead["quantity"] == 120
                   and complete["status"] == "cohort_complete" and complete["shortages"] is None
                   and complete["protected_count"] == 96 and len(complete["cohort_order_ids"]) == 27
                   and {row["order_id"] for row in complete["allocation"]} == set(complete["cohort_order_ids"]))
            record(f"{prefix} each second-shipment date limit keeps its other date",
                   joint.get("schema_version") == JOINT_RECEIPT_SCHEMA
                   and complete.get("secondary_expiry_recovery") is None and complete.get("secondary_date_limits") == {
                       "latest_arrival_at_fixed_expiry": {"anchor_day": "2027-01-08", "limit_day": "2026-12-17"},
                       "earliest_expiry_at_fixed_arrival": {"anchor_day": "2026-12-13", "limit_day": "2027-01-08"},
                   })
            short_inputs = {**joint_inputs, "secondary": {**joint_inputs["secondary"], "expiry": "2027-01-07"}}
            short_receipt = json.loads(fetch("api/rehearse-joint-receipt", short_inputs))
            shortage = short_receipt["result"]
            if build_snapshot is not None:
                record(f"{prefix} hold receipt protocol and build stock",
                       type(short_receipt["schema_version"]) is int
                       and short_receipt["schema_version"] == JOINT_RECEIPT_SCHEMA
                       and short_receipt["reference"]["scenario"]["simulation"]["snapshot_sha256"] == build_snapshot,
                       receipt_schema_version=short_receipt["schema_version"])
            record(f"{prefix} one day less remains short in that same group",
                   shortage["status"] == "cohort_shortage" and shortage["allocation"] is None
                   and shortage["secondary_date_limits"] is None
                   and shortage["cohort_order_ids"] == complete["cohort_order_ids"]
                   and shortage["protected_plan_sha256"] == complete["protected_plan_sha256"]
                   and {row["sku"]: row["shortfall_units"] for row in shortage["shortages"]} == {"PART004": demand - 26})
            try:
                repair_day = verify_expiry_only_pair(short_receipt, joint)
            except ValueError:
                repair_day = None
            record(f"{prefix} only the second expiry changes and the same orders become feasible",
                   repair_day == "2027-01-08", completing_expiry=repair_day)
            low_units = {**short_inputs, "secondary": {**short_inputs["secondary"], "quantity": demand - 27}}
            low_receipt = json.loads(fetch("api/rehearse-joint-receipt", low_units))["result"]
            record(f"{prefix} expiry alone cannot make up missing second shipment units",
                   low_receipt["status"] == "cohort_shortage" and low_receipt.get("secondary_expiry_recovery") is None
                   and low_receipt["cohort_order_ids"] == complete["cohort_order_ids"]
                   and low_receipt["protected_plan_sha256"] == complete["protected_plan_sha256"])
            after_deadline = {**short_inputs, "secondary": {**short_inputs["secondary"], "arrival": "2026-12-28"}}
            after_deadline_result = json.loads(fetch("api/rehearse-joint-receipt", after_deadline))["result"]
            record(f"{prefix} expiry alone cannot fix an arrival after the group deadlines",
                   after_deadline_result["status"] == "cohort_shortage"
                   and after_deadline_result.get("secondary_expiry_recovery") is None
                   and after_deadline_result["cohort_order_ids"] == complete["cohort_order_ids"])
            if prefix == "02a33955":
                delayed = {**short_inputs, "secondary": {
                    **short_inputs["secondary"], "arrival": "2026-12-23", "expiry": "2027-01-17",
                }}
                delayed_short = json.loads(fetch("api/rehearse-joint-receipt", delayed))
                delayed_repair = {**delayed, "secondary": {**delayed["secondary"], "expiry": "2027-01-18"}}
                delayed_complete = json.loads(fetch("api/rehearse-joint-receipt", delayed_repair))
                try:
                    delayed_repair_day = verify_expiry_only_pair(delayed_short, delayed_complete)
                except ValueError:
                    delayed_repair_day = None
                record(f"{prefix} a different fixed arrival has a different exact cutoff",
                       delayed_repair_day == "2027-01-18"
                       and delayed_complete["result"]["cohort_order_ids"] == complete["cohort_order_ids"]
                       and delayed_complete["result"]["protected_plan_sha256"] == complete["protected_plan_sha256"],
                       completing_expiry=delayed_repair_day)
        controls = {**inputs, "quantity": deck["deficit_units"], "expiry": cutoff.isoformat()}
        blocked = json.loads(fetch("api/rehearse-receipt", controls))["scenario"]
        record(f"{prefix} expiry at cutoff keeps the plan on hold",
               blocked["simulation"]["status"] == "blocked"
               and blocked["simulation"]["after"] == blocked["simulation"]["before"]
               and "dispatch_impact" not in blocked and "dispatch_constraint" not in blocked
               and "ingredient_fit" not in blocked and "ingredient_fit_sha256" not in blocked)
        overflow = json.loads(fetch("api/rehearse-receipt", {
            **inputs, "quantity": deck["native_lead"]["quantity"] + 1,
        }, expected_status=400))
        record(f"{prefix} quantity above the native lead is refused", overflow["status"] == "invalid_receipt")


def check_reviewer_build(fetch, record, *, source_root, expected_snapshot=None):
    """Verify the startup manifest against a separate checkout and actual HTTP assets."""
    from rushproof.operator_joint_receipt import SCHEMA_VERSION as JOINT_RECEIPT_SCHEMA
    from rushproof.reviewer_build import BUILD_ROUTE, asset_identities, reviewer_manifest, snapshot_identity
    from scripts.serve_triage import ARRIVAL_SNAPSHOT, ASSETS, PINNED_EXAMPLES

    manifest = reviewer_manifest(source_root, ASSETS)
    assets = asset_identities(manifest, ASSETS)
    build = json.loads(fetch(BUILD_ROUTE.lstrip("/")))
    digest = build["snapshot_sha256"]
    if not isinstance(digest, str) or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
        raise ValueError("Reviewer build has an invalid stock fingerprint")
    record("startup source matches selected local source",
           type(build["schema_version"]) is int and build["schema_version"] == manifest["schema_version"]
           and build["scope"] == "startup_source" and build["source_sha256"] == manifest["sha256"],
           expected_sha256=manifest["sha256"], observed_sha256=build["source_sha256"])
    record("advertised asset map matches local source", build["assets"] == assets, assets=len(assets))
    mismatches = [route for route, expected in assets.items()
                  if sha256(fetch(route.lstrip("/"))).hexdigest() != expected]
    record("served asset bytes match local source", not mismatches, mismatches=mismatches, assets=len(assets))
    # Startup identity alone cannot detect a file replaced while the panel is running.
    for route, (stem, label, pinned) in PINNED_EXAMPLES.items():
        if digest != ARRIVAL_SNAPSHOT or f"/{stem}.js" not in assets:
            continue
        expected = next((item["sha256"] for item in manifest["files"]
                         if item["path"] == f"operator/{stem}.json"), None)
        try:
            observed = sha256(fetch(route.lstrip("/"))).hexdigest()
        except HTTPError as error:
            error.close()
            if error.code not in (404, 409):
                raise
            observed = None
        record(f"served {label.replace('_', ' ')} matches pinned source",
               observed == expected == pinned,
               expected_sha256=pinned, observed_sha256=observed)
    queue = json.loads(fetch("api/order-queue"))
    record("startup stock matches order queue", queue["snapshot"]["sha256"] == digest, snapshot_sha256=digest)
    if expected_snapshot is not None:
        record("startup stock matches supplied export", snapshot_identity(expected_snapshot) == digest,
               snapshot_sha256=digest)
    record("advertised joint receipt protocol",
           type(build["receipt_schema_version"]) is int and build["receipt_schema_version"] == JOINT_RECEIPT_SCHEMA,
           receipt_schema_version=build["receipt_schema_version"])
    return digest


# The card and the native issue uid both require this shape. The expected receipt
# identity and the received weather digest are not CLI inputs, so neither is pinned.
_HUMIDITY_PROOF_ID = re.compile(r"IS50-HUMIDITY-[0-9a-f]{22}")
_HUMIDITY_DIGEST = re.compile(r"[0-9a-f]{64}")
_HISTORICAL_WEATHER_SOURCE = "https://api.weather.gov/stations/KMDT"
_HUMIDITY_ISSUE = "historical external weather has a native location issue"
_HUMIDITY_KPI = "regional humidity Business KPI matches the verified warehouse issue"


def _close_humidity(record, reason):
    """Fail closed with a fixed label. The response body stays out of the report."""
    record(reason, False)
    record(_HUMIDITY_ISSUE, False)
    record(_HUMIDITY_KPI, False)


def check_humidity_advisory(fetch, record):
    html = fetch("humidity.html")
    record("regional humidity tool is discoverable",
           b'href="/humidity.html"' in fetch("") and b'id="humidity-advisory-slot"' in html)
    fetch("weather-advisory.js")
    fetch("humidity.js")
    try:
        weather = json.loads(fetch("api/humidity-advisory"))
    except (json.JSONDecodeError, UnicodeDecodeError, TypeError):
        _close_humidity(record, "humidity advisory response is JSON")
        return
    if not isinstance(weather, dict):
        _close_humidity(record, "humidity advisory response is an object")
        return
    receipt = weather.get("receipt")
    kpi = weather.get("kpi")
    issue_ok = False
    if not isinstance(receipt, dict):
        record("humidity receipt is an object", False)
    else:
        proof_id = receipt.get("proof_id")
        digest = weather.get("weather_sha256")
        issue_ok = (
            weather.get("state") == "verified" and weather.get("scope") == "regional_outdoor"
            and weather.get("station_id") == "KMDT" and weather.get("warehouse_uid") == "LOC-WARE-001"
            and weather.get("observed_at_utc") == "2026-11-29T08:56:00+00:00"
            and weather.get("weather_source") == _HISTORICAL_WEATHER_SOURCE
            and isinstance(digest, str) and _HUMIDITY_DIGEST.fullmatch(digest) is not None
            and weather.get("stock_action") == "none" and receipt.get("server_verified") is True
            and isinstance(proof_id, str) and _HUMIDITY_PROOF_ID.fullmatch(proof_id) is not None
        )
    record(_HUMIDITY_ISSUE, issue_ok)
    if not isinstance(kpi, dict):
        record("humidity KPI is an object", False)
        record(_HUMIDITY_KPI, False)
        return
    warehouse_count = kpi.get("warehouse_open_advisories")
    total_count = kpi.get("total_open_advisories")
    record(_HUMIDITY_KPI,
           issue_ok and kpi.get("server_verified") is True and kpi.get("name") == "RushProofOpenWeatherAdvisories"
           and kpi.get("cube") == "IS50HumidityIssues"
           and type(warehouse_count) is int and warehouse_count == 1
           and type(total_count) is int and total_count == 1)


def run(base, *, contextual=False, native_kpi=False, coverage_repair=False, editable_receipt=False,
        joint_receipt=False, build_identity=False, expected_snapshot=None, source_root=None, ca_file=None,
        require_no_store=False, guarded_capacity=False, additional_coverage=False, humidity_advisory=False):
    report = {"base": base, "checks": []}

    def record(name, ok, **observed):
        report["checks"].append({"check": name, "ok": bool(ok), **observed})

    def fetch(path, payload=None, *, expected_status=200):
        url = urljoin(base, path)
        if urlsplit(url).netloc != origin or not url.startswith(base):
            raise ValueError("in-page asset does not belong to demo origin")
        data = json.dumps(payload).encode() if payload is not None else None
        headers = {"Content-Type": "application/json"} if data is not None else {}
        request = Request(url, data=data, headers=headers)
        start = perf_counter()
        try:
            response = opener.open(request, timeout=18)
        except HTTPError as error:
            if error.code != expected_status:
                error.close()
                raise
            response = error
        with response:
            body = response.read(1_000_001)
            if response.status != expected_status or len(body) > 1_000_000:
                raise ValueError("demo responded with invalid status or body size")
            cache_control = ", ".join(response.headers.get_all("Cache-Control", [])) or None
            no_store = any(
                directive.strip().lower() == "no-store" for directive in (cache_control or "").split(",")
            )
            record(path, not require_no_store or response.status != 200 or no_store,
                   http_status=response.status, cache_control=cache_control,
                   elapsed_ms=round((perf_counter() - start) * 1000))
            return body

    try:
        if not valid_url(base):
            raise ValueError("Expected an HTTPS or loopback HTTP demo URL without credentials or query parameters")
        base = base.rstrip("/") + "/"
        report["base"] = base
        address = urlsplit(base)
        origin = address.netloc
        if ca_file is not None and address.scheme != "https":
            raise ValueError("A CA file is only applicable to an HTTPS URL")
        handlers = [NoRedirect()]
        if ca_file is not None:
            handlers.append(HTTPSHandler(context=ssl.create_default_context(cafile=ca_file)))
        opener = build_opener(*handlers)
        report["transport"] = {
            "scheme": address.scheme,
            "ca_source": ("file" if ca_file is not None else "system") if address.scheme == "https" else None,
        }
        build_snapshot = None
        if build_identity:
            build_snapshot = check_reviewer_build(
                fetch, record, source_root=source_root or Path(__file__).resolve().parents[1],
                expected_snapshot=expected_snapshot,
            )
            joint_receipt = True
        html = fetch("")
        page = Page()
        page.feed(html.decode())
        heading = " ".join(page.headings)
        record("decision, evidence and lot headings", ("basket" in heading or "decision" in heading)
               and ("evidence" in heading or "why" in heading) and "lot" in heading)
        record("style and script linked", any(x.endswith(".css") for x in page.assets)
               and any(x.endswith(".js") for x in page.assets))
        for asset in page.assets:
            fetch(asset)
        scenarios = {item["id"]: item for item in json.loads(fetch("api/scenarios"))["scenarios"]}
        expected = {
            "expiry": ("escalate_fresh_supply", "no_eligible_lot"),
            "allocated": ("review_allocation", "eligible"),
        }
        missing = [key for key in expected if key not in scenarios]
        record("both stock scenarios", not missing, **({"missing": missing} if missing else {}))
        for key, (action, outcome) in expected.items():
            scenario = scenarios.get(key)
            if scenario is None:
                continue
            query = scenario["lot_query"]
            triage = json.loads(fetch("api/triage/priority", {"id": key, "mode": "deterministic"}))
            record(f"{key} safe action", triage["mode"] == "deterministic" and triage["action_id"] == action)
            lot = json.loads(fetch("api/lot?" + urlencode(query)))
            cutoff = date.fromisoformat(lot["cutoff_exclusive"])
            effective = date.fromisoformat(query.get("ship_by", query["as_of"]))
            matching = all(lot[key] == value for key, value in query.items())
            if outcome == "eligible":
                valid = (isinstance(lot["lot_id"], str) and lot["lot_id"]
                         and type(lot["quantity"]) in (int, float) and lot["quantity"] > 0
                         and date.fromisoformat(lot["expires_on"]) > cutoff)
            else:
                valid = all(lot[key] is None for key in ("lot_id", "quantity", "expires_on"))
            record(f"{key} lot evidence", matching and lot["status"] == outcome and valid
                   and cutoff == effective + timedelta(days=21), result=lot["status"])
        if contextual or native_kpi or coverage_repair or guarded_capacity or editable_receipt or joint_receipt:
            check_contextual_walkthrough(fetch, record, native_kpi=native_kpi)
        if coverage_repair or guarded_capacity:
            check_coverage_repair(fetch, record, guarded_capacity=guarded_capacity)
        if humidity_advisory:
            check_humidity_advisory(fetch, record)
        if additional_coverage:
            check_additional_coverage(fetch, record, expected_snapshot=expected_snapshot)
        if editable_receipt or joint_receipt:
            check_editable_receipt(fetch, record, joint_receipt=joint_receipt, build_snapshot=build_snapshot)
    except (HTTPError, URLError, KeyError, TypeError, ValueError, OSError) as exc:
        record("reviewer path", False, error=type(exc).__name__, detail=str(exc))
    report["ok"] = all(check["ok"] for check in report["checks"])
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", help="HTTPS or loopback HTTP reviewer URL")
    parser.add_argument("--contextual", action="store_true", help="include the two pinned supplier recovery orders")
    parser.add_argument("--native-kpi", action="store_true", help="also require the verified SCO Business KPI")
    parser.add_argument("--coverage-repair", action="store_true", help="also verify the documented coverage gain")
    parser.add_argument("--guarded-capacity", action="store_true",
                        help="verify the separately pinned metrics of the opt-in guarded allocation rehearsal")
    parser.add_argument("--additional-coverage", action="store_true",
                        help="verify the two additional coverage alternatives in the walkthrough")
    parser.add_argument("--humidity-advisory", action="store_true",
                        help="require the external-weather location issue and reconciled SCO Business KPI")
    parser.add_argument("--editable-receipt", action="store_true", help="check the documented receipt and dispatch trade-off")
    parser.add_argument("--joint-receipt", action="store_true", help="check the joint receipt and its expiry boundary")
    parser.add_argument("--build-identity", action="store_true",
                        help="require the local source, served assets, stock, and actual joint protocol to agree")
    parser.add_argument("--source-root", type=Path,
                        help="compare a separate unpacked candidate instead of this checkout")
    parser.add_argument("--stock-snapshot", type=Path,
                        help="also compare a separately supplied normalized SCO stock export")
    parser.add_argument("--ca-file", type=Path,
                        help="trust this PEM CA for a private HTTPS rehearsal while checking the hostname")
    parser.add_argument("--require-no-store", action="store_true",
                        help="fail if a successful response does not carry Cache-Control: no-store")
    args = parser.parse_args()
    if not valid_url(args.url):
        parser.error("expected an HTTPS or loopback HTTP demo URL without credentials or query parameters")
    if args.ca_file and urlsplit(args.url).scheme != "https":
        parser.error("--ca-file requires an HTTPS URL")
    if (args.stock_snapshot or args.source_root) and not args.build_identity:
        parser.error("--stock-snapshot and --source-root require --build-identity")
    try:
        expected_snapshot = (json.loads(args.stock_snapshot.read_text(encoding="utf-8"))
                             if args.stock_snapshot else None)
        if args.stock_snapshot and not isinstance(expected_snapshot, dict):
            raise ValueError("expected a JSON object")
    except (OSError, ValueError) as exc:
        parser.error(f"could not read stock snapshot: {exc}")
    report = run(args.url, contextual=args.contextual, native_kpi=args.native_kpi,
                 coverage_repair=args.coverage_repair, editable_receipt=args.editable_receipt,
                 joint_receipt=args.joint_receipt, build_identity=args.build_identity,
                 expected_snapshot=expected_snapshot, source_root=args.source_root, ca_file=args.ca_file,
                 require_no_store=args.require_no_store, guarded_capacity=args.guarded_capacity,
                 additional_coverage=args.additional_coverage, humidity_advisory=args.humidity_advisory)
    print(json.dumps(report, indent=2))
    raise SystemExit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()
