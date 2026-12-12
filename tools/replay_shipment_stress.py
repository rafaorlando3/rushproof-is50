"""Rebuild the five read-only receipt scenarios from the same native SCO snapshot.

Run python3 -m tools.replay_shipment_stress /proof/runtime/snapshot.json
from the project root. All simulations retain the original strict reservations.
"""
import json
import sys
from collections import Counter
from datetime import date
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.oracle import score_plan
from rushproof.recovery import residual_snapshot
from rushproof.recovery_verify import verify
from rushproof.triage import json_sha256

ROOT = Path(__file__).resolve().parents[1] / "judge-demo"
SCENARIOS = ((117, 13), (75, 13), (74, 13), (117, 12), (117, 11))


def identities(lines):
    return {r["order_id"] for r in lines}


def rebuild(snapshot):
    strict = json.loads((ROOT / "receipts/strict.json").read_text())
    published = json.loads((ROOT / "receipts/paired-promises.json").read_text())
    plan = published["alternative"]["allocations"]
    digest = json_sha256({k:v for k,v in snapshot.items() if k != "source"})
    if (digest != published["snapshot_sha256"] or digest != strict["snapshot_sha256"]
            or published["physical_expiry_confirmed"] is not False
            or published["policy"]["accept_day_21"] is not False
            or json_sha256(plan) != published["alternative"]["allocation_sha256"]):
        raise ValueError("The snapshot or plan is incompatible with this strict simulation.")
    due = {o["id"]:date.fromisoformat(o["ship_by"]) for o in snapshot["orders"]}
    receipt = published["receipt"]
    target = published["case_id"]
    protected = set(strict["protected_order_ids"])
    initial = allocate(snapshot, priority_sku=PRIORITY_SKU)
    fixed = [line for line in initial if line["order_id"] in protected]
    if len(protected) != 96 or json_sha256(fixed) != strict["protected_lot_lines_sha256"]:
        raise ValueError("The original reservations do not match.")
    demand = Counter()
    for line in plan:
        if line["lot_id"] == receipt["id"]:
            demand[line["order_id"]] += line["quantity"]
    if sum(demand.values()) != 75 or len(demand) != 35 or set(demand) & protected:
        raise ValueError("The planned receipt no longer matches these five scenarios.")
    if len({i[:8] for i in due}) != len(due):
        raise ValueError("Ambiguous short order identifiers.")

    def dated_ids(orders):
        return sorted([due[i].isoformat(), i[:8]] for i in orders)

    rows, changes = [], []
    for quantity, day in SCENARIOS:
        expiry = date(2027, 1, day)
        lot = dict(receipt, quantity=quantity, expires_on=expiry.isoformat())
        stock = dict(snapshot, lots=snapshot["lots"] + [lot])

        def fill(held):
            remaining = residual_snapshot(stock, held, due.keys() - identities(held))
            return held + allocate(remaining, priority_sku=PRIORITY_SKU)

        reference = fill(fixed)
        fefo = identities(reference)
        dropped = {i for i in demand if (expiry - due[i]).days <= 21}
        shortage = sum(n for i,n in demand.items() if i not in dropped) - quantity
        if shortage > 0:
            # Only the one-unit stress case needs a tie-break. Keep the target and
            # FEFO promises. Drop the latest whole basket, then minimize excess.
            choices = set(demand) - dropped - fefo - {target}
            if shortage != 1 or not choices:
                raise ValueError("This case needs a new allocation analysis.")
            dropped.add(min(choices, key=lambda i: (-due[i].toordinal(), demand[i], i)))
        retained = [line for line in plan if line["order_id"] not in dropped]
        # Conditional only. Do not use this plan until other components are free.
        conditional = fill(retained)
        for lines in (reference, retained, conditional):
            if verify(stock, initial, lines, protected):
                raise ValueError("Plan violates protected pick lines or basket feasibility.")
            score_plan(stock, lines)
        surviving, recovered = identities(retained), identities(conditional)
        if not surviving <= recovered or verify(stock, retained, conditional, surviving):
            raise ValueError("A surviving basket or its lots changed.")
        rows.append(dict(quantity=quantity, expiry=expiry.isoformat(), kept=len(surviving),
                         target=target in surviving, removed=sorted(i[:8] for i in dropped),
                         conditional=len(recovered), fefo=len(fefo), fefoKept=len(fefo & recovered),
                         missedDates=sorted(due[i].isoformat() for i in fefo - recovered)))
        changes.append(dict(quantity=quantity, expiry=expiry.isoformat(),
                            before=dated_ids(fefo - surviving),
                            after=dated_ids(fefo - recovered)))
    return {"cases": rows, "identities": changes}


if __name__ == "__main__":
    data = rebuild(json.loads(Path(sys.argv[1]).read_text()))
    if data != json.loads((ROOT / "stress.json").read_text()):
        raise SystemExit("Receipt simulation mismatch.")
    print(json.dumps(data, indent=2))
