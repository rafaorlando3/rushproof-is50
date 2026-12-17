"""Rebuild the five read-only receipt scenarios from the same native SCO snapshot.

Optional code audit with local Python 3.10+, from the root of this checkout, after the
Docker start shows the LOCAL context and the panel is ready (POSIX shell or cmd.exe):

    docker compose exec -T rushproof cat /proof/runtime/snapshot.json | python3 -m tools.replay_shipment_stress - --summary

On cmd.exe use "py -3" in place of "python3". "-" reads the snapshot from stdin and
writes nothing. With an existing local copy: python3 -m tools.replay_shipment_stress snapshot.json --summary
Without --summary the full JSON is printed, unchanged. Success is printed only when the
snapshot digest, both pinned receipts and judge-demo/stress.json all agree; otherwise the
command prints one error line and exits non-zero. Simulation only: PART001 receipt with an
unconfirmed expiry, strict rule, all original strict reservations retained.
"""
import argparse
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
# json_sha256 of the two complete receipts fixed by this benchmark. Pinned on the parsed
# objects, so reformatting the files is accepted and any change of content is not. The
# mutable verify-manifest.json is deliberately not used.
RECEIPT_PINS = {
    "strict.json": "31094346f5c4750bb99d908805fc65953147a5ca283a9cab6cafa9e0ea193980",
    "paired-promises.json": "593bb7708a8d5b6491ae9be5c02e9a60098df38474b307f17c3be7ad290da514",
}


def identities(lines):
    return {r["order_id"] for r in lines}


def _unique_keys(pairs):
    data = {}
    for key, value in pairs:
        if key in data:
            raise ValueError("Repeated JSON key.")  # never echo key names
        data[key] = value
    return data


def _reject_constant(name):
    raise ValueError("Non-JSON constant (NaN or Infinity).")


def load_receipt(name):
    """Read one pinned receipt strictly: UTF-8, plain JSON, no repeated keys, exact content."""
    try:
        text = (ROOT / "receipts" / name).read_bytes().decode("utf-8")
        data = json.loads(text, object_pairs_hook=_unique_keys, parse_constant=_reject_constant)
    except (OSError, ValueError) as exc:  # also bad UTF-8, broken JSON, repeated keys, NaN
        raise ValueError(f"Receipt {name} is missing, unreadable or not plain JSON: {exc}") from exc
    if not isinstance(data, dict) or json_sha256(data) != RECEIPT_PINS[name]:
        raise ValueError(f"Receipt {name} is not the receipt pinned by this benchmark.")
    return data


def _dated(rows, label):
    if not isinstance(rows, list):
        raise ValueError(f"{label} is not a list.")
    dated = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not isinstance(row.get("ship_by"), str):
            raise ValueError(f"{label} has a malformed entry.")
        if row["id"] in dated:
            raise ValueError(f"{label} repeats {row['id']}.")
        dated[row["id"]] = row["ship_by"]
    return dated


def check_identity(strict, published, protected, reference, plan, due):
    """Both receipts must describe the FEFO reference rebuilt here from the snapshot.

    Full order IDs and ship dates, never names fixed in code: FEFO outside the published
    plan is fefo_only, FEFO outside the paired plan is fefo_only minus restored_fefo, and
    every stated count must equal the size of the set it names.
    """
    try:
        sim, alt, before = strict["simulation"], published["alternative"], published["published_plan"]
        policy = strict["policy"]
        if (strict["case_id"] != published["case_id"] or sim["order_id"] != strict["case_id"]
                or strict["receipt"] != published["receipt"] or policy != published["policy"]
                or policy.get("id") != "strict" or policy.get("accept_day_21") is not False
                or policy.get("minimum_days") != 21 or strict["source_commit"] != published["source_commit"]):
            raise ValueError("The two receipts do not describe the same strict case.")
        fefo, paired = identities(reference), identities(plan)
        original = set(sim["protected_order_ids"]) | set(sim["recovered_order_ids"])
        outside = _dated(strict["fefo_only"], "fefo_only")
        restored = _dated(alt["restored_fefo"], "restored_fefo")
        replaced = _dated(alt["replaced_from_published"], "replaced_from_published")
        only_plan = _dated(strict["rushproof_only"], "rushproof_only")
        for label, rows in (("fefo_only", outside), ("restored_fefo", restored),
                            ("replaced_from_published", replaced), ("rushproof_only", only_plan)):
            for order, day in rows.items():
                if order not in due or due[order].isoformat() != day:
                    raise ValueError(f"{label} date of {order} differs from the snapshot.")
        # Swaps in both directions and the published plan's own gain, as full IDs.
        if set(replaced) != original - paired:
            raise ValueError("replaced_from_published is not the published plan outside the paired plan.")
        if set(restored) != paired - original:
            raise ValueError("restored_fefo is not the paired plan outside the published plan.")
        if set(only_plan) != original - fefo:
            raise ValueError("rushproof_only is not the published plan outside the rebuilt FEFO reference.")
        if fefo - original != set(outside):
            raise ValueError("fefo_only is not the rebuilt FEFO reference outside the published plan.")
        if not set(restored) <= set(outside) or fefo - paired != set(outside) - set(restored):
            raise ValueError("FEFO promises outside the paired plan differ from fefo_only minus restored_fefo.")
        lost = Counter(due[order].isoformat() for order in fefo - paired)
        if dict(lost) != {day: n for day, n in alt["lost_fefo_by_date"].items() if n}:
            raise ValueError("lost_fefo_by_date differs from the rebuilt FEFO reference.")
        counts = (
            ("totals.fefo", strict["totals"]["fefo"], len(fefo)),
            ("fefo_orders", published["fefo_orders"], len(fefo)),
            ("totals.earlier_fefo_only", strict["totals"]["earlier_fefo_only"], len(outside)),
            ("totals.rushproof", strict["totals"]["rushproof"], len(original)),
            ("published_plan.orders", before["orders"], len(original)),
            ("published_plan.kept_fefo", before["kept_fefo"], len(fefo & original)),
            ("alternative.orders", alt["orders"], len(paired)),
            ("alternative.kept_fefo", alt["kept_fefo"], len(fefo & paired)),
            ("protected_count", published["protected_count"], len(protected)),
        )
    except (KeyError, TypeError, AttributeError) as exc:
        raise ValueError(f"A receipt field is missing or malformed: {exc!r}") from exc
    for label, stated, actual in counts:
        if stated != actual:
            raise ValueError(f"{label} states {stated!r} but the rebuilt sets give {actual}.")


def rebuild(snapshot):
    strict = load_receipt("strict.json")
    published = load_receipt("paired-promises.json")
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
    base = (receipt.get("quantity"), receipt.get("expires_on"))
    if base != (SCENARIOS[0][0], date(2027, 1, SCENARIOS[0][1]).isoformat()):
        raise ValueError("The first scenario is not the published hypothetical receipt.")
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
        if (quantity, day) == SCENARIOS[0]:
            check_identity(strict, published, protected, reference, plan, due)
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


MAX_INPUT_BYTES = 2 * 1024 * 1024


def _input_keys(pairs):
    data = {}
    for key, value in pairs:
        if key in data:
            raise ValueError("the snapshot repeats a JSON key")
        data[key] = value
    return data


def _finite(text):
    value = float(text)
    if value != value or value in (float("inf"), float("-inf")):
        raise ValueError("the snapshot has a non-finite number")
    return value


def read_snapshot(source):
    """Read the snapshot from a path or "-" (stdin): UTF-8 JSON object, at most 2 MiB."""
    try:
        if source == "-":
            raw = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
        else:
            with open(source, "rb") as handle:
                raw = handle.read(MAX_INPUT_BYTES + 1)
    except OSError as exc:
        raise ValueError(f"cannot read the snapshot file {source}: {exc.strerror or 'unreadable'}") from None
    if len(raw) > MAX_INPUT_BYTES:
        raise ValueError("the snapshot is larger than 2 MiB")
    if not raw.strip():
        raise ValueError("nothing was received on stdin" if source == "-" else "the snapshot file is empty")
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_input_keys,
                          parse_constant=_reject_constant, parse_float=_finite)
    except UnicodeDecodeError:
        raise ValueError("the snapshot is not UTF-8 text") from None
    except json.JSONDecodeError as exc:
        raise ValueError(f"the snapshot is not valid JSON (line {exc.lineno}, column {exc.colno}: {exc.msg})") from None
    except RecursionError:
        raise ValueError("the snapshot JSON is nested too deeply") from None
    except ValueError as exc:
        message = str(exc)
        if not message.startswith(("the snapshot", "Non-JSON constant")):
            message = "the snapshot is not plain JSON"
        raise ValueError(message) from None
    if not isinstance(data, dict):
        raise ValueError("the snapshot must be a JSON object")
    return data


def summary(snapshot, data):
    """A short fixed report: context lines up to 80 columns, then one aligned row per scenario."""
    strict, published = load_receipt("strict.json"), load_receipt("paired-promises.json")
    alt = published["alternative"]
    receipt = published["receipt"]
    row = "{:>8}  {:<10}  {:>7}  {:>11}  {:>4}  {:>7}"
    lines = [
        "RushProof shipment stress replay. Simulation only. No dispatch promise.",
        f"{receipt['sku']} | Strict > 21 days at dispatch | All expiry dates unconfirmed.",
        "Checked snapshot and pinned receipts. Rebuilt rows match judge-demo/stress.json.",
        f"Orders {len(snapshot['orders'])}, protected {len(strict['protected_order_ids'])}.",
        f"Base only: {receipt['quantity']} units, assumed expiry {receipt['expires_on']}.",
        f"Paired {alt['orders']} vs FEFO {published['fefo_orders']}: "
        f"{alt['kept_fefo']} in both, {published['fefo_orders'] - alt['kept_fefo']} FEFO orders left out.",
        "",
        "Covered: orders still covered by the paired plan before reassignment.",
        "Conditional: total if other items are available for reassignment.",
        "FEFO replans around the protected orders for each shipment and expiry.",
        "vs FEFO: Covered minus FEFO before any conditional recovery.",
    ]
    if any(case["kept"] <= case["fefo"] for case in data["cases"]):
        lines.append("The paired plan does not always beat FEFO.")
    lines.extend(["", row.format("Quantity", "Expiry", "Covered", "Conditional", "FEFO", "vs FEFO")])
    for case in data["cases"]:
        delta = case["kept"] - case["fefo"]
        lines.append(row.format(case["quantity"], case["expiry"], case["kept"],
                                case["conditional"], case["fefo"], f"{delta:+d}" if delta else "0"))
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="python3 -m tools.replay_shipment_stress",
        description="Rebuild the five strict shipment stress scenarios from the SCO planning snapshot "
                    "and check them against the pinned receipts and judge-demo/stress.json.")
    parser.add_argument("snapshot", help='snapshot JSON path, or "-" to read it from stdin')
    parser.add_argument("--summary", action="store_true", help="print a short readable report instead of the JSON")
    args = parser.parse_args(argv)
    try:
        snapshot = read_snapshot(args.snapshot)
        data = rebuild(snapshot)
        try:
            expected = json.loads((ROOT / "stress.json").read_bytes().decode("utf-8"),
                                  object_pairs_hook=_unique_keys, parse_constant=_reject_constant)
        except (OSError, ValueError):
            raise ValueError("judge-demo/stress.json is missing or unreadable") from None
        # Canonical JSON, so true is not 1 and 117 is not 117.0.
        if json_sha256(data) != json_sha256(expected):
            raise ValueError("the rebuilt scenarios differ from judge-demo/stress.json")
        report = summary(snapshot, data) if args.summary else json.dumps(data, indent=2)
    except ValueError as exc:
        print(f"replay_shipment_stress: error: {exc}", file=sys.stderr)
        return 1
    except (KeyError, TypeError, AttributeError, IndexError, RecursionError):
        print("replay_shipment_stress: error: the input is not the verified snapshot for this build", file=sys.stderr)
        return 1
    print(report)
    return 0


if __name__ == "__main__":
    sys.exit(main())
