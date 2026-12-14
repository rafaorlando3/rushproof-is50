"""Synthetic tests for rushproof.inspection_inputs. No external files, standard library only."""
import copy
import json
import random
import unittest
import uuid

from rushproof.inspection_inputs import SCHEMA, compact, digest, encode, expand

SNAP, COMMIT = "c" * 64, "9" * 40
RNG = random.Random(2114)


def uid():
    return str(uuid.UUID(int=RNG.getrandbits(128), version=4))


PROTECTED = sorted(uid() for _ in range(96))
EXTRA = [uid() for _ in range(35)]
FEFO_ONLY, CANDIDATE_ONLY = [uid() for _ in range(8)], [uid() for _ in range(8)]
LOT = {"id": "hypothetical:x:full_quantity", "sku": "PART001", "quantity": 117,
       "available_on": "2026-12-11", "expires_on": "2027-01-13"}


def documents():
    case = {"case_id": "case-1", "source_commit": COMMIT, "snapshot_sha256": SNAP, "as_of": "2026-12-11",
            "protected_count": 96, "notice": "Simulation only.", "policies": {"strict": {}, "inclusive": {}},
            "receipt": dict(LOT)}

    def receipt(policy):
        return {"kind": "x", "policy": {"id": policy, "minimum_days": 21}, "snapshot_sha256": SNAP, "source_commit": COMMIT,
                "receipt": dict(LOT), "protected_order_ids": list(PROTECTED), "totals": {"orders": 131},
                "notice": "/Users/someone/private/path", "planning_snapshot_sha256": "d" * 64,
                "simulation": {"covered_by_same_input_fefo_only": list(FEFO_ONLY),
                               "covered_by_candidate_only": list(CANDIDATE_ONLY),
                               "recovered_order_ids": [uid() for _ in range(40)], "status": "ok"}}

    lines = [{"order_id": i, "lot_id": uid(), "quantity": 1} for i in PROTECTED + EXTRA for _ in range(3)]
    RNG.shuffle(lines)
    paired = {"kind": "paired", "snapshot_sha256": SNAP, "source_commit": COMMIT, "receipt": dict(LOT),
              "protected_count": 96, "published_plan": {"allocations": lines[:50]},
              "alternative": {"orders": 131, "allocation_sha256": "e" * 64, "allocations": lines}}
    return case, receipt("strict"), receipt("inclusive"), paired


def reads(case, receipt, paired, policy):
    """Every field inspection_case.reconstruct and _portfolio read from the four documents."""
    out = {"case": (case["snapshot_sha256"], case["source_commit"], case["protected_count"]),
           "receipt": (receipt["snapshot_sha256"], receipt["source_commit"], receipt["receipt"],
                       set(receipt["protected_order_ids"]), len(receipt["protected_order_ids"])),
           "paired": (paired["receipt"], {l["order_id"] for l in paired["alternative"]["allocations"]})}
    if policy == "inclusive":
        sim = receipt["simulation"]
        out["simulation"] = (set(sim["covered_by_same_input_fefo_only"]), set(sim["covered_by_candidate_only"]))
    return out


class Compact(unittest.TestCase):
    def test_fields_and_size(self):
        data = compact(*documents())
        self.assertEqual(set(data), {"schema", "sources", "snapshot_sha256", "source_commit", "protected_count",
                                     "receipt", "protected_order_ids", "inclusive", "strict_alternative_order_ids"})
        self.assertEqual(data["schema"], SCHEMA)
        self.assertEqual(set(data["inclusive"]), {"covered_by_same_input_fefo_only", "covered_by_candidate_only"})
        self.assertEqual(len(data["strict_alternative_order_ids"]), 131)
        self.assertLessEqual(len(encode(data)), 16 * 1024)
        text = encode(data).decode("utf-8")
        for private in ("/Users", "planning_snapshot", "recovered_order_ids", "lot_id", "notice", "case_id"):
            self.assertNotIn(private, text)

    def test_sources_are_canonical_digests(self):
        docs = documents()
        data = compact(*docs)
        names = ["case.json", "receipts/strict.json", "receipts/inclusive.json", "receipts/paired-promises.json"]
        self.assertEqual(data["sources"], {n: digest(d) for n, d in zip(names, docs)})

    def test_deterministic_across_key_and_line_order(self):
        a = documents()
        b = copy.deepcopy(a)
        b = tuple(dict(reversed(list(d.items()))) for d in b)
        b[3]["alternative"]["allocations"].reverse()
        self.assertEqual(encode(compact(*a)), encode(compact(*a)))
        x, y = compact(*a), compact(*b)
        self.assertEqual(x["sources"]["receipts/strict.json"], y["sources"]["receipts/strict.json"])   # key order
        self.assertNotEqual(x["sources"]["receipts/paired-promises.json"],                              # new line order
                            y["sources"]["receipts/paired-promises.json"])
        y["sources"] = x["sources"]
        self.assertEqual(encode(x), encode(y))

    def test_pure(self):
        docs = documents()
        frozen = copy.deepcopy(docs)
        data = compact(*docs)
        data["receipt"]["quantity"] = 0
        self.assertEqual(docs, frozen)

    def test_refusals(self):
        def refuse(change):
            docs = list(documents())
            change(docs)
            with self.assertRaises(ValueError):
                compact(*docs)
        refuse(lambda d: d[1].update(policy={"id": "inclusive"}))               # swapped files
        refuse(lambda d: d[2].update(policy="strict"))
        refuse(lambda d: d[2].update(source_commit="8" * 40))
        refuse(lambda d: d[3].update(snapshot_sha256="a" * 64))
        refuse(lambda d: d[1]["receipt"].update(quantity=118))
        refuse(lambda d: d[0].update(protected_count="96"))
        refuse(lambda d: d[0].update(snapshot_sha256="C" * 64))
        refuse(lambda d: d[1]["protected_order_ids"].append(PROTECTED[0]))
        refuse(lambda d: d[2]["simulation"].pop("covered_by_candidate_only"))
        refuse(lambda d: d[3]["alternative"]["allocations"].append({"lot_id": "x"}))
        refuse(lambda d: d[3].pop("alternative"))


class Expand(unittest.TestCase):
    def test_equivalent_reads_both_policies(self):
        case, strict, inclusive, paired = documents()
        data = json.loads(encode(compact(case, strict, inclusive, paired)))
        for policy, original in (("strict", strict), ("inclusive", inclusive)):
            self.assertEqual(reads(*expand(data, policy), policy), reads(case, original, paired, policy))
            self.assertEqual(expand(data, policy)[1]["protected_order_ids"], original["protected_order_ids"])
        self.assertNotIn("simulation", expand(data, "strict")[1])

    def test_inclusive_protected_differences(self):
        for shuffle in (False, True):
            case, strict, inclusive, paired = documents()
            changed = PROTECTED[2:] + [uid(), uid()]
            if shuffle:
                RNG.shuffle(changed)
            else:
                changed.sort()
            inclusive["protected_order_ids"] = changed
            data = json.loads(encode(compact(case, strict, inclusive, paired)))
            self.assertEqual(data["protected_order_ids"], PROTECTED)
            self.assertEqual(len(data["inclusive"]["protected_added"]), 2)
            self.assertEqual(expand(data, "inclusive")[1]["protected_order_ids"], changed)
            self.assertEqual(expand(data, "strict")[1]["protected_order_ids"], PROTECTED)

    def test_outputs_are_independent(self):
        data = compact(*documents())
        frozen = copy.deepcopy(data)
        case, receipt, paired = expand(data, "inclusive")
        receipt["receipt"]["quantity"] = 1
        receipt["protected_order_ids"].clear()
        paired["alternative"]["allocations"].clear()
        self.assertEqual(data, frozen)
        self.assertEqual(expand(data, "inclusive"), expand(frozen, "inclusive"))

    def test_refusals(self):
        good = compact(*documents())

        def refuse(change, policy="strict"):
            data = copy.deepcopy(good)
            change(data)
            with self.assertRaises(ValueError):
                expand(data, policy)
        refuse(lambda d: d.update(extra=1))
        refuse(lambda d: d.update(schema="inspection-inputs-v0"))
        refuse(lambda d: d["sources"].pop("case.json"))
        refuse(lambda d: d["sources"].update({"case.json": "x"}))
        refuse(lambda d: d.update(source_commit="9" * 39))
        refuse(lambda d: d.update(protected_count=True))
        refuse(lambda d: d["protected_order_ids"].append(d["protected_order_ids"][0]))
        refuse(lambda d: d["strict_alternative_order_ids"].append(7))
        refuse(lambda d: d["inclusive"].pop("covered_by_same_input_fefo_only"), "inclusive")
        refuse(lambda d: None, "Strict")
        with self.assertRaises(ValueError):
            expand([good], "strict")


if __name__ == "__main__":
    unittest.main()
