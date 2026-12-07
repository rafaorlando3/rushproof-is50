"""Reconcile the public simulation envelope. Grok draft reviewed by Codex."""

from datetime import date

from rushproof.triage import json_sha256


CONDITIONS = ("eligible_arrival", "expiry_boundary", "arrives_late")
METRICS = ("fefo", "rushproof", "exact_ceiling")


def require_count(value, minimum=0):
    if type(value) is not int or value < minimum:
        raise ValueError("Expected an integer count")
    return value


def read_case_identity(row, seen):
    if not isinstance(row, dict):
        raise ValueError("Each public case must be an object")
    identity = tuple(row.get(key) for key in ("id", "date", "outlet"))
    if any(not isinstance(value, str) or not value.strip() or value.strip() != value for value in identity):
        raise ValueError("Case ID, date and outlet are required")
    case_id, day, outlet = identity
    pair = (day, outlet)
    if date.fromisoformat(day).isoformat() != day or case_id == "all" or case_id in seen or pair in seen:
        raise ValueError("Repeated case or store-day")
    seen.update((case_id, pair))
    return outlet, require_count(row.get("baskets"), minimum=1)


def audit_public_cases(envelope):
    if (not isinstance(envelope, dict) or type(envelope.get("schema_version")) is not int
            or envelope["schema_version"] != 1 or envelope.get("kind") != "public_inputs_simulation"):
        raise ValueError("Expected a public-input simulation")
    body = {key: value for key, value in envelope.items() if key != "evidence_sha256"}
    if envelope.get("evidence_sha256") != json_sha256(body):
        raise ValueError("Evidence digest differs")

    cases, excluded = body.get("cases"), body.get("excluded", [])
    if not isinstance(cases, list) or not cases or not isinstance(excluded, list):
        raise ValueError("Expected simulated cases and excluded days")
    totals = {condition: dict.fromkeys(METRICS, 0) for condition in CONDITIONS}
    seen, outlets = set(), set()
    baskets = 0
    for row in cases:
        outlet, count = read_case_identity(row, seen)
        outlets.add(outlet)
        baskets += count
        results = row.get("results")
        if not isinstance(results, dict) or results.keys() != set(CONDITIONS):
            raise ValueError("A store-day must have all three receipt conditions")
        for condition in CONDITIONS:
            result = results[condition]
            if not isinstance(result, dict) or result.keys() != set(METRICS):
                raise ValueError("Incomplete method comparison")
            fefo, rushproof, ceiling = (require_count(result[key]) for key in METRICS)
            if max(fefo, rushproof) > ceiling or ceiling > count:
                raise ValueError("Coverage exceeds the mathematical ceiling or demand")
            for key in METRICS:
                totals[condition][key] += result[key]
        if results["expiry_boundary"] != results["arrives_late"]:
            raise ValueError("The two ineligible-receipt controls must agree")
    for row in excluded:
        read_case_identity(row, seen)

    expected_sample = {"baskets": baskets, "days": len(cases), "outlets": len(outlets), "excluded_days": len(excluded)}
    sample = body.get("sample")
    if (not isinstance(sample, dict) or sample != expected_sample
            or any(type(value) is not int for value in sample.values())):
        raise ValueError("Sample totals differ from the observed scope")
    if body.get("totals") != totals or any(
            type(value) is not int for result in body["totals"].values() for value in result.values()):
        raise ValueError("Method totals differ from the daily results")
    return totals


def main():
    import argparse
    import json
    from pathlib import Path

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("comparison", type=Path, help="downloaded public-case comparison JSON")
    args = parser.parse_args()
    try:
        envelope = json.loads(args.comparison.read_text(encoding="utf-8"))
        totals = audit_public_cases(envelope)
    except (OSError, ValueError) as error:
        parser.exit(1, f"The comparison could not be verified. {error}\n")
    print(json.dumps({"kind": envelope["kind"], "sample": envelope["sample"], "totals": totals,
                      "evidence_sha256": envelope["evidence_sha256"]}, indent=2))


if __name__ == "__main__":
    main()
