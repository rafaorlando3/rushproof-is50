"""Build two reviewer scenarios from the report produced by rushproof.triage."""

import argparse
import json
from pathlib import Path

from rushproof.rescue_certificate import certify_report
from rushproof.triage import json_sha256


WAREHOUSE = "LOC-WARE-001"
CASES = (
    ("expiry", "012b9bb0-3da9-41ad-9d37-2f3bd466a73e", "PART002", "Stock fails the date rule"),
    ("allocated", "02a33955-8781-483d-83d5-e79a3517c07c", "PART001", "Stock already assigned"),
)


def component(rows, sku):
    return next(row for row in rows if row["sku"] == sku)


def build(report):
    orders = {row["order_id"]: row for row in report["unfilled"]}
    verified = certify_report(report)
    certificates = {row["order_id"]: row for row in verified["certificates"]}
    scenarios = []
    for case_id, order_id, sku, title in CASES:
        order = orders[order_id]
        item = component(order["components"], sku)
        certificate = certificates[order_id]
        ship_by = order["ship_by"]
        cutoff = order["expiry_cutoff_exclusive"]
        evidence = [
            {
                "id": "demand",
                "label": "Basket requirements",
                "detail": f"Order {order_id} needs {item['required']} units of {sku} for dispatch on {ship_by}.",
            },
            {
                "id": "validity",
                "label": "Shelf-life boundary",
                "detail": f"An eligible lot must expire after {cutoff}. {item['validity_excluded']:,} on-hand units of {sku} were excluded.",
            },
            {
                "id": "allocation",
                "label": "Before and after the pick plan",
                "detail": f"{item['original_eligible']:,} eligible units of {sku} before the plan and {item['remaining_eligible']:,} left after it.",
            },
        ]
        shortage_line = ", ".join(
            f"{count} × {short_sku}" for short_sku, count in certificate["minimum_shortfall_by_sku"].items()
        )
        evidence.append({
            "id": "release_certificate",
            "label": "Minimum eligible stock shortfall",
            "detail": (
                f"Missing eligible units by component: {shortage_line}. "
                f"Every replacement lot must expire after {cutoff}. "
                "Any change must keep the entire basket feasible and preserve locked allocations."
            ),
        })
        if item["original_eligible"] < item["required"]:
            next_action = {
                "id": "escalate_fresh_supply", "label": "Request fresh stock that meets the cutoff. Keep the basket on hold until it is verified.",
                "evidence_ids": ["demand", "validity", "allocation"], "priority": 1,
            }
        elif item["remaining_eligible"] < item["required"]:
            next_action = {
                "id": "review_allocation", "label": "Check which orders have the stock before moving it",
                "evidence_ids": ["demand", "allocation"], "priority": 1,
            }
        else:
            raise ValueError(f"Source order {order_id} no longer demonstrates the expected shortage")
        alternate = {
            "id": "hold_for_manual_review", "label": "Keep the basket on hold for manual review",
            "evidence_ids": ["demand", "allocation"], "priority": 2,
        }
        lookup_sku = sku
        if case_id == "allocated":
            lookup_sku = "PART003"
            witness = component(order["components"], lookup_sku)["next_eligible_lot"]
            evidence.append({
                "id": "lot_witness",
                "label": "The basket can still fail when a component has a good lot",
                "detail": f"{lookup_sku} has eligible residual lot {witness['id']} expiring on {witness['expires_on']}. The lookup is a component witness.",
            })
        scenario = {
            "id": case_id, "title": title, "focus": "Choose the most actionable safe next step for dispatch.",
            "description": f"An open CrunchCo basket is blocked for {ship_by}. Trace the blocker to the lot and the pick plan.",
            "candidates": [next_action, alternate], "evidence": evidence,
            "certificate": certificate,
            "plain_reason": (
                "Peppermint Bark is on hand, but no lot stays fresh long enough for this order."
                if case_id == "expiry" else
                "All eligible Candy Canes were assigned to other orders in this plan."
            ),
            "lot_query": {"sku": lookup_sku, "warehouse": WAREHOUSE, "as_of": ship_by},
        }
        scenario["sha256"] = json_sha256(scenario)
        scenarios.append(scenario)
    return {"snapshot": report.get("snapshot"), "scenarios": scenarios}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    report = json.loads(args.report.read_text(encoding="utf-8"))
    args.output.write_text(json.dumps(build(report), indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
