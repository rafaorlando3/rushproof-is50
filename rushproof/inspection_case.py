"""Rebuild a single offline PART004 inspection from the original SCO export.

The ordered decisions were solved earlier. The small pinned file records their
exclusions and the digests of the audited allocation witnesses. This replay
checks membership and PART004 feasibility, not optimality or warehouse state.
"""
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.inspection_inputs import expand
from rushproof.inspection_receipt import build, verify
from rushproof.inspection_replay import replay
from rushproof.recovery import residual_snapshot
from rushproof.triage import json_sha256

SELECTION_SHA256 = "b6021709a3cdd170c3c8f108da4c15bb9e68fdbaba389666631120ebfadeaa5c"
INPUTS_SHA256 = "74a03df2b4dc8c15864c3850db18f685e09a56c3fb4de3ef6cb2f6492c4dfaa2"
ROOT = Path(__file__).resolve().parents[1]


def _pinned(read_json, path, expected):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Unexpected inspection input: {path.name}")
    value = read_json(path)
    if json_sha256(value) != expected:
        raise ValueError(f"Unexpected inspection input: {path.name}")
    return value


def _portfolio(snapshot, receipt, policy, portfolio, protected, paired):
    planning = dict(snapshot, min_shelf_life_days=21 if policy == "strict" else 20)
    fixed = [line for line in allocate(planning, priority_sku=PRIORITY_SKU)
             if line["order_id"] in protected]
    if {line["order_id"] for line in fixed} != protected:
        raise ValueError("Original commitments could not be rebuilt")
    remaining = {o["id"] for o in planning["orders"]} - protected
    stock = dict(planning, lots=[*planning["lots"], receipt["receipt"]])
    extra = allocate(residual_snapshot(stock, fixed, remaining), priority_sku=PRIORITY_SKU)
    fefo = protected | {line["order_id"] for line in extra}
    if portfolio == "FEFO":
        return fefo
    if policy == "strict":
        # The paired plan supersedes the standalone strict simulation.
        # Both contain 131 orders, but different identities.
        return {line["order_id"] for line in paired["alternative"]["allocations"]}
    sim = receipt["simulation"]
    return ((fefo - set(sim["covered_by_same_input_fefo_only"]))
            | set(sim["covered_by_candidate_only"]))


def reconstruct(snapshot, policy, portfolio, read_json, *, installed=False):
    """Return the verified study inputs and expected receipt digest for this cohort."""
    if policy not in ("strict", "inclusive") or portfolio not in ("FEFO", "RushProof"):
        raise ValueError("Unknown inspection scenario")
    selections = _pinned(read_json, ROOT / "rushproof/inspection_selection.json", SELECTION_SHA256)

    def demo(name):
        return _pinned(read_json, ROOT / "judge-demo" / name, selections["demo_sha256"][name])

    if installed:
        # The image includes the Python packages, but not the static website.
        # Never silently switch input sources when a checkout has missing files.
        inputs = _pinned(read_json, ROOT / "rushproof/inspection_inputs.json", INPUTS_SHA256)
        if inputs["sources"] != selections["demo_sha256"]:
            raise ValueError("Installed inputs are from a different study")
        case, receipt, paired = expand(inputs, policy)
    else:
        case = demo("case.json")
        receipt = demo(f"receipts/{policy}.json")
        paired = demo("receipts/paired-promises.json")

    # The official case builder excludes only installation-specific source metadata.
    source = {k: v for k, v in snapshot.items() if k != "source"}
    if json_sha256(source) != case["snapshot_sha256"]:
        raise ValueError("This example requires the matching original SCO snapshot")
    if (receipt["snapshot_sha256"] != case["snapshot_sha256"]
            or receipt["source_commit"] != case["source_commit"]
            or receipt["receipt"] != paired["receipt"]):
        raise ValueError("Inconsistent demo inputs")
    protected = set(receipt["protected_order_ids"])
    ids = _portfolio(source, receipt, policy, portfolio, protected, paired)
    if len(protected) != case["protected_count"] or not protected <= ids:
        raise ValueError("Original commitments differ from the study")
    plan = selections["plans"][f"{policy}-{portfolio}"]
    lot_id = selections["lot_id"]
    lot, = (item for item in source["lots"] if item["id"] == lot_id)
    x = dict(policy=policy, portfolio=portfolio, lot=lot, receipt=receipt["receipt"],
             protected=sorted(protected), source_hash=selections["study_sha256"])
    for name in ("protect", "volume"):
        excluded = set(plan[name]["excluded"])
        if not excluded <= ids:
            raise ValueError("Inspection selection refers to another portfolio")
        x[name] = sorted(ids - excluded)
        x[name + "_sha256"] = plan[name]["allocation_witness_sha256"]
    x["rows"] = replay(source, policy, ids, protected, set(x["protect"]), set(x["volume"]), lot_id)
    return x, plan["receipt_sha256"]


def checked_receipt(snapshot, policy, portfolio, read_json, *, submitted=None, installed=False):
    """Refuse any mismatch, including a self-consistent replacement of the order set."""
    source, expected = reconstruct(snapshot, policy, portfolio, read_json, installed=installed)
    generated = build(source)
    if json_sha256(generated) != expected:
        raise ValueError("Inspection replay differs from the audited receipt")
    if submitted is not None and not verify(source, submitted):
        raise ValueError("Receipt does not match this policy, portfolio and snapshot")
    return generated
