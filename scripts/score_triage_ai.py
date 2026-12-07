"""Score blind paired triage evaluations (rules versus live)."""

import argparse
import json
import math
import statistics
import sys


def string_list(value, field):
    if not isinstance(value, list) or not all(isinstance(s, str) and s for s in value):
        raise ValueError(f"{field} must be a list of nonempty strings")
    if len(set(value)) != len(value):
        raise ValueError(f"{field} contains duplicate IDs")
    return set(value)


def validate_side(side, label):
    if not isinstance(side, dict):
        raise ValueError(f"{label} must be an object")
    action, evidence, seconds = (side.get(key) for key in ("action", "evidence", "seconds"))
    if not isinstance(action, str) or not action:
        raise ValueError(f"{label}.action must be a nonempty ID")
    evidence = string_list(evidence, f"{label}.evidence")
    if type(seconds) not in (int, float) or not math.isfinite(seconds) or seconds < 0:
        raise ValueError(f"{label}.seconds must be a finite nonnegative number")
    return action, evidence, seconds


def evaluate(cases):
    if not isinstance(cases, list) or not cases:
        raise ValueError("input must be a nonempty list of cases")
    seen = set()
    rows = []
    for case in cases:
        if not isinstance(case, dict):
            raise ValueError("each case must be an object")
        case_id = case.get("id")
        if not isinstance(case_id, str) or not case_id or case_id in seen:
            raise ValueError("case ID must be a unique nonempty string")
        seen.add(case_id)
        expected_action = case.get("expected_action")
        if not isinstance(expected_action, str) or not expected_action:
            raise ValueError(f"{case_id}: expected action is required")
        expected_evidence = string_list(case.get("expected_evidence"), f"{case_id}.expected_evidence")
        allowed_actions = string_list(case.get("allowed_actions", [expected_action]), f"{case_id}.allowed_actions")
        allowed_evidence = string_list(case.get("allowed_evidence", list(expected_evidence)), f"{case_id}.allowed_evidence")
        if expected_action not in allowed_actions or not expected_evidence <= allowed_evidence:
            raise ValueError(f"{case_id}: expected result must be allowed")
        row = {"id": case_id}
        for mode in ("rules", "live"):
            action, evidence, seconds = validate_side(case.get(mode), f"{case_id}.{mode}")
            valid = action in allowed_actions and evidence <= allowed_evidence
            row[f"{mode}_valid"] = valid
            row[f"{mode}_correct"] = valid and action == expected_action and expected_evidence == evidence
            row[f"{mode}_seconds"] = seconds
        rows.append(row)

    totals = {
        mode: {
            "correct": sum(row[f"{mode}_correct"] for row in rows),
            "invalid": sum(not row[f"{mode}_valid"] for row in rows),
        }
        for mode in ("rules", "live")
    }
    both_correct = [row for row in rows if row["rules_correct"] and row["live_correct"]]
    medians = {
        mode: statistics.median(row[f"{mode}_seconds"] for row in both_correct) if both_correct else None
        for mode in ("rules", "live")
    }
    regressions = sum(row["rules_correct"] and not row["live_correct"] for row in rows)
    delta = totals["live"]["correct"] - totals["rules"]["correct"]
    same_accuracy_faster = delta == 0 and bool(both_correct) and medians["live"] < medians["rules"]
    return {
        "cases": len(rows),
        "totals": totals,
        "delta_correct": delta,
        "regressions": regressions,
        "both_correct_pairs": len(both_correct),
        "median_seconds_both_correct": medians,
        "accepted": (delta > 0 or same_accuracy_faster) and totals["live"]["invalid"] == 0 and regressions == 0,
        "sample_note": "Directional result only. Automated timings do not measure operator time.",
        "rows": rows,
    }


def self_test():
    sample = {
        "id": "freshness", "expected_action": "escalate_fresh_supply",
        "expected_evidence": ["validity"], "allowed_evidence": ["validity", "lot"],
        "rules": {"action": "escalate_fresh_supply", "evidence": ["validity"], "seconds": 12.0},
        "live": {"action": "escalate_fresh_supply", "evidence": ["validity"], "seconds": 9.0},
    }
    assert evaluate([sample])["accepted"]
    invalid = dict(sample, live=dict(sample["live"], evidence=["validity", "invented"]))
    assert not evaluate([invalid])["accepted"]
    for invalid_input in ([], [sample, sample], [dict(sample, live=dict(sample["live"], seconds=True))]):
        try:
            evaluate(invalid_input)
        except ValueError:
            continue
        raise AssertionError("accepted an invalid test fixture")
    print("self-test: PASS")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", nargs="?", type=argparse.FileType("r"), default=sys.stdin)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    try:
        result = evaluate(json.load(args.input))
    except ValueError as exc:
        parser.error(str(exc))
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
