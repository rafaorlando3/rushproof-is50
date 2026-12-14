"""Small installed copy of the judge-demo inputs that the PART004 inspection needs.

The installed image does not ship judge-demo. inspection_case.reconstruct and _portfolio read only a few fields of
four pinned documents (case.json, receipts/strict.json, receipts/inclusive.json, receipts/paired-promises.json).
compact() keeps exactly those fields, expand() gives them back under the same key names.

  compact(case, strict, inclusive, paired) -> dict    JSON-ready, deterministic, public fields only
  expand(data, policy) -> (case, receipt, paired)     minimal documents for one policy
  encode(data) -> bytes                               canonical UTF-8 bytes for the installed file

Kept, and why:
  case       snapshot_sha256, source_commit (consistency checks), protected_count
  receipt    snapshot_sha256, source_commit, receipt (the hypothetical PART001 receipt), protected_order_ids,
             and for inclusive only simulation.covered_by_same_input_fefo_only and covered_by_candidate_only
  paired     receipt, alternative.allocations reduced to one {"order_id"} entry per distinct order
             (only the order IDs are read, to rebuild the strict RushProof portfolio)
The 96 original commitments are stored once when both policies agree, otherwise inclusive keeps only the
differences. Source digests of the four documents travel with the data so the origin can be checked.
Anything the reduction would hide (different snapshot, commit or receipt between documents, a swapped
policy file) is refused with ValueError. Simulation only: the PART001 expiry stays unconfirmed and nothing is
released. Standard library only, no side effects on import.
"""
import copy
import json

from rushproof.triage import json_sha256

__all__ = ["SCHEMA", "compact", "expand", "encode", "digest"]

SCHEMA = "inspection-inputs-v1"
_NAMES = ("case.json", "receipts/strict.json", "receipts/inclusive.json", "receipts/paired-promises.json")
_SIMULATION = ("covered_by_same_input_fefo_only", "covered_by_candidate_only")
_KEYS = {"schema", "sources", "snapshot_sha256", "source_commit", "protected_count", "receipt",
         "protected_order_ids", "inclusive", "strict_alternative_order_ids"}


digest = json_sha256


def encode(data):
    return (json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
            + "\n").encode("utf-8")


def _field(doc, key, what):
    if type(doc) is not dict or key not in doc:
        raise ValueError(f"{what}: missing {key}")
    return doc[key]


def _ids(value, what):
    if type(value) is not list or any(type(i) is not str or not i for i in value):
        raise ValueError(f"{what}: expected a list of order IDs")
    if len(set(value)) != len(value):
        raise ValueError(f"{what}: repeated order ID")
    return list(value)


def _hex(value, what, size):
    if type(value) is not str or len(value) != size or any(c not in "0123456789abcdef" for c in value):
        raise ValueError(f"{what}: expected {size} lowercase hex characters")
    return value


def compact(case, strict, inclusive, paired):
    docs = dict(zip(_NAMES, (case, strict, inclusive, paired)))
    snap = _hex(_field(case, "snapshot_sha256", "case.json"), "case.json snapshot_sha256", 64)
    commit = _hex(_field(case, "source_commit", "case.json"), "case.json source_commit", 40)
    count = _field(case, "protected_count", "case.json")
    if type(count) is not int or count < 0:
        raise ValueError("case.json: protected_count must be a non-negative integer")
    lot = _field(paired, "receipt", "paired-promises.json")
    if type(lot) is not dict:
        raise ValueError("paired-promises.json: receipt must be an object")
    for name, doc, policy in ((_NAMES[1], strict, "strict"), (_NAMES[2], inclusive, "inclusive")):
        found = _field(doc, "policy", name)
        found = found.get("id") if type(found) is dict else found        # receipts store {"id": ..., rule fields}
        if found != policy:
            raise ValueError(f"{name}: policy is {found!r}, expected {policy!r}")
    for name in _NAMES[1:]:
        doc = docs[name]
        if _field(doc, "snapshot_sha256", name) != snap or _field(doc, "source_commit", name) != commit:
            raise ValueError(f"{name}: snapshot or source commit differs from case.json")
    for name in _NAMES[1:3]:
        if _field(docs[name], "receipt", name) != lot:
            raise ValueError(f"{name}: receipt differs from paired-promises.json")

    common = _ids(_field(strict, "protected_order_ids", _NAMES[1]), "strict protected_order_ids")
    other = _ids(_field(inclusive, "protected_order_ids", _NAMES[2]), "inclusive protected_order_ids")
    sim = _field(inclusive, "simulation", _NAMES[2])
    section = {key: _ids(_field(sim, key, "inclusive simulation"), f"inclusive {key}") for key in _SIMULATION}
    if other != common:
        section["protected_added"] = [i for i in other if i not in set(common)]
        section["protected_removed"] = [i for i in common if i not in set(other)]
        section["protected_order"] = other if sorted(other) != other else None

    lines = _field(_field(paired, "alternative", _NAMES[3]), "allocations", "paired alternative")
    if type(lines) is not list or any(type(l) is not dict or type(l.get("order_id")) is not str for l in lines):
        raise ValueError("paired alternative.allocations: expected lines with an order_id")

    return {
        "schema": SCHEMA,
        "sources": {name: digest(doc) for name, doc in docs.items()},
        "snapshot_sha256": snap, "source_commit": commit, "protected_count": count,
        "receipt": copy.deepcopy(lot),
        "protected_order_ids": common,
        "inclusive": section,
        "strict_alternative_order_ids": sorted({l["order_id"] for l in lines}),
    }


def _protected(data, policy):
    common = _ids(data["protected_order_ids"], "protected_order_ids")
    section = data["inclusive"]
    if policy == "strict" or "protected_added" not in section:
        return common
    added = _ids(section["protected_added"], "protected_added")
    removed = set(_ids(section["protected_removed"], "protected_removed"))
    merged = [i for i in common if i not in removed] + [i for i in added if i not in common]
    order = section.get("protected_order")
    if order is None:
        return sorted(merged)
    if sorted(_ids(order, "protected_order")) != sorted(merged):
        raise ValueError("inclusive protected_order does not match the stored differences")
    return list(order)


def expand(data, policy):
    if policy not in ("strict", "inclusive"):
        raise ValueError(f"policy must be 'strict' or 'inclusive', got {policy!r}")
    if type(data) is not dict or set(data) != _KEYS or data["schema"] != SCHEMA:
        raise ValueError(f"inputs: expected exactly the {SCHEMA} fields")
    if type(data["sources"]) is not dict or set(data["sources"]) != set(_NAMES):
        raise ValueError("inputs: sources must name the four judge-demo documents")
    for name, value in data["sources"].items():
        _hex(value, f"sources {name}", 64)
    snap = _hex(data["snapshot_sha256"], "snapshot_sha256", 64)
    commit = _hex(data["source_commit"], "source_commit", 40)
    if type(data["protected_count"]) is not int or data["protected_count"] < 0:
        raise ValueError("protected_count must be a non-negative integer")
    if type(data["receipt"]) is not dict or type(data["inclusive"]) is not dict:
        raise ValueError("receipt and inclusive must be objects")
    if not set(_SIMULATION) <= set(data["inclusive"]):
        raise ValueError("inclusive: missing simulation differences")

    case = {"snapshot_sha256": snap, "source_commit": commit, "protected_count": data["protected_count"]}
    receipt = {"snapshot_sha256": snap, "source_commit": commit,
               "receipt": copy.deepcopy(data["receipt"]), "protected_order_ids": _protected(data, policy)}
    if policy == "inclusive":
        receipt["simulation"] = {key: _ids(data["inclusive"][key], f"inclusive {key}") for key in _SIMULATION}
    alternative = _ids(data["strict_alternative_order_ids"], "strict_alternative_order_ids")
    paired = {"snapshot_sha256": snap, "source_commit": commit, "receipt": copy.deepcopy(data["receipt"]),
              "alternative": {"allocations": [{"order_id": i} for i in alternative]}}
    return case, receipt, paired
