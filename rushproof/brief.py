"""Generate an operator brief from verified findings, with optional AI prioritization."""

import argparse
import json
from pathlib import Path
import shlex
import subprocess


FOCUS = {
    "dispatch": "Prioritize promises gained or displaced and the next pick check.",
    "stock": "Prioritize expiry risk and how to verify the lots.",
    "review": "Prioritize evidence scope and independent verification.",
}


def findings(report):
    before, after = report["baseline"], report["candidate"]
    gained = set(after["accepted_order_ids"]) - set(before["accepted_order_ids"])
    displaced = set(before["accepted_order_ids"]) - set(after["accepted_order_ids"])
    cards = {
        "fulfilment": {
            "label": "Complete orders",
            "text": (
                f"Candidate {after['complete_orders']}; FEFO {before['complete_orders']}. "
                f"{len(gained)} newly covered and {len(displaced)} displaced."
            ),
            "next_check": "Open the candidate and baseline allocations before changing the pick wave.",
        },
        "expiry": {
            "label": "Units remaining at risk",
            "text": f"Candidate {after['remaining_at_risk']}; FEFO {before['remaining_at_risk']}.",
            "next_check": "Verify the physical lots and expiry before picking. Remaining units are a proxy for waste.",
        },
        "scope": {
            "label": "Scope",
            "text": (
                f"{len(after['accepted_order_ids']) + len(after['rejected_order_ids'])} orders evaluated "
                "with fixed ship dates and the same lot constraints for both plans."
            ),
            "next_check": "Check incoming supply and orders outside the selected window before wider changes.",
        },
    }
    if report.get("oracle") is not None:
        verified = report["oracle"]["candidate_matches"]
        cards["verification"] = {
            "label": "Independent verification",
            "text": "Candidate matches the bounded oracle." if verified else "Candidate differs from the bounded oracle.",
            "next_check": (
                "Verify the picked lot IDs against inventory before dispatch." if verified
                else "Reconcile the candidate and oracle before relying on this result."
            ),
        }
    return cards


def _prioritize(cards, focus, command):
    request = (
        "You rank a warehouse decision brief. Select exactly two distinct IDs from the "
        "provided verified findings. Return only JSON of the form "
        '{"priorities":["first_id","second_id"]}. Do not generate prose.\n'
        f"Operator focus: {FOCUS[focus]}\n"
        f"Findings: {json.dumps(cards, ensure_ascii=True)}\n"
    )
    run = subprocess.run(
        command, input=request, capture_output=True, text=True, timeout=45, check=True,
    )
    try:
        answer = json.loads(run.stdout)
        if isinstance(answer, dict) and set(answer) == {"priorities"}:
            ids = answer["priorities"]
            if (
                isinstance(ids, list)
                and len(ids) == 2
                and all(isinstance(key, str) and key in cards for key in ids)
                and ids[0] != ids[1]
            ):
                return ids
    except json.JSONDecodeError:
        pass
    raise ValueError("Provider did not return two known finding IDs")


def build_brief(report, focus="dispatch", command=None):
    cards = findings(report)
    preferred = {
        "dispatch": ["fulfilment", "expiry"],
        "stock": ["expiry", "fulfilment"],
        "review": ["scope", "verification" if "verification" in cards else "fulfilment"],
    }
    priorities = preferred[focus]
    mode = "deterministic"
    if command:
        try:
            priorities = _prioritize(cards, focus, command)
            mode = "ai-verified"
        except (OSError, subprocess.SubprocessError, ValueError):
            mode = "deterministic-fallback"
    return {
        "mode": mode,
        "focus": focus,
        "findings": [{"id": key, **cards[key]} for key in priorities],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--focus", choices=FOCUS, default="dispatch")
    parser.add_argument("--model-command", help="Optional local command accepting a prompt on stdin")
    args = parser.parse_args()
    report = json.loads(args.report.read_text(encoding="utf-8"))
    command = shlex.split(args.model_command) if args.model_command else None
    report["brief"] = build_brief(report, args.focus, command)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
