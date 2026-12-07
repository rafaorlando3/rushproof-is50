"""Run the comparison from a reproducible JSON snapshot."""

import argparse
import json
from pathlib import Path

from rushproof.report import compare, validate_snapshot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--skip-oracle", action="store_true", help="Use for larger snapshots")
    parser.add_argument("--max-displaced", type=int, help="Limit orders moved out of the FEFO plan")
    args = parser.parse_args()
    try:
        snapshot = json.loads(args.snapshot.read_text(encoding="utf-8"))
        validate_snapshot(snapshot)
        from rushproof import baseline, decision, oracle

        baseline_plan = baseline.allocate(snapshot)
        candidate_plan = decision.allocate(snapshot, max_displaced=args.max_displaced)
        reference_ids = {row["order_id"] for row in baseline_plan}
        min_reference = 0 if args.max_displaced is None else max(0, len(reference_ids) - args.max_displaced)
        optimum = None if args.skip_oracle else oracle.optimal_score(
            snapshot, reference_ids=reference_ids, min_reference=min_reference,
        )
        report = compare(
            snapshot, baseline_plan, candidate_plan, optimum,
            snapshot.get("source", {"kind": "provided-json", "name": args.snapshot.name}),
        )
        if args.max_displaced is not None:
            report["comparison"]["max_displaced"] = args.max_displaced
        encoded = json.dumps(report, indent=2) + "\n"
        if args.output:
            args.output.write_text(encoded, encoding="utf-8")
        else:
            print(encoded, end="")
    except (ValueError, KeyError, TypeError, OverflowError, OSError) as exc:
        parser.exit(2, f"Invalid proof input: {exc}\n")


if __name__ == "__main__":
    main()
