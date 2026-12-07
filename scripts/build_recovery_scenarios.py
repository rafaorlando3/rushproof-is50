"""Print staged dispatch rehearsals against the official CrunchCo snapshot."""
import argparse
import json
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.recovery import simulate

TARGET = "02a33955-8781-483d-83d5-e79a3517c07c"
STRUCTURAL_TARGET = "012b9bb0-3da9-41ad-9d37-2f3bd466a73e"


def build(snapshot):
    reference = allocate(snapshot, priority_sku="PART001")
    # Five dispatch allocations are fixed by the rehearsal, not stamped as
    # warehouse locks observed in the source data.
    protected = sorted({line["order_id"] for line in reference})[:5]
    proposals = [
        ("fresh-receipt", "Four eligible units arrive", TARGET, _receipt(4, "2027-01-18")),
        ("too-small", "Two units arrive and other orders compete", TARGET, _receipt(2, "2027-01-18")),
        ("expiry-boundary", "The replenishment expires on the cutoff", TARGET, _receipt(4, "2027-01-17")),
        ("no-receipt", "Several ingredients are still missing", STRUCTURAL_TARGET, {"kind": "reallocate"}),
    ]
    return {
        "scenarios": [{
            "id": case_id,
            "title": title,
            "origin": "SCO inventory snapshot with a hypothetical receipt" if "lot" in proposal
            else "SCO inventory snapshot with no additional stock",
            "simulation": simulate(
                snapshot, order_id=order_id, proposal=proposal,
                priority_sku="PART001", protected_order_ids=protected,
            ),
        } for case_id, title, order_id, proposal in proposals],
    }


def _receipt(quantity, expires):
    return {
        "kind": "confirmed_receipt",
        "evidence_ref": f"hypothetical-review-case-{quantity}-{expires}",
        "lot": {
            "id": f"simulated-lot-{quantity}-{expires}", "sku": "PART001",
            "quantity": quantity, "available_on": "2026-12-27", "expires_on": expires,
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    snapshot = json.loads(args.snapshot.read_text(encoding="utf-8"))
    args.output.write_text(json.dumps(build(snapshot), indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
