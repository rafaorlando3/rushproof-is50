"""Tests for rushproof.dock_identity. Real data only through environment variables, nothing private in the repo.

IS50_DOCK_PACKET    path of the pinned dock packet (packet.json)
IS50_DOCK_CASES     path of the cases file whose strict.plans.fefo gives the 126 FEFO ids (cases.json)
IS50_DOCK_DECISIONS optional path of the ruptura decisions.json, compared field by field when given
"""
import copy
import inspect
import json
import os
import unittest

from rushproof import dock_identity
from rushproof.dock_identity import FIELDS, FORMAT, IdentityRefused, _typed_equal, build_identity, verify_identity
from rushproof.triage import json_sha256

CASES_SHA256 = "519fa8d8ffa9d6e677f1f21843d975958e8e23662302a02d1ed7c92e5ae48703"
IDENTITY_SHA256 = "fe4018fe33f474c1c50a04e702c9ea14a85b8e15af77e66709a19f2e7819a9c4"
KEYS = sorted(f"{n}|{t}|{d}|10|9" for n in ("advance", "wait") for t in (21, 20) for d in (19, 20))


class Pure(unittest.TestCase):
    def test_typed_equal(self):
        self.assertTrue(_typed_equal({"a": [1, "x", False]}, {"a": [1, "x", False]}))
        for a, b in ([False, 0], [1, 1.0], [1, True], [[1], (1,)], [{"a": 1}, {"a": 1, "b": 2}]):
            self.assertFalse(_typed_equal(a, b), (a, b))

    def test_engine_reads_no_file_and_embeds_no_plan(self):
        src = inspect.getsource(dock_identity)
        for token in ("open(", "Path(", "os.environ", "json.load", "import os"):
            self.assertNotIn(token, src)

    def test_refuses_without_valid_packet(self):
        for packet in (None, [], {}, {"snapshot": {}}):
            with self.assertRaises(ValueError):
                build_identity(packet, set())


@unittest.skipUnless(os.environ.get("IS50_DOCK_PACKET") and os.environ.get("IS50_DOCK_CASES"),
                     "set IS50_DOCK_PACKET and IS50_DOCK_CASES")
class Real(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.environ["IS50_DOCK_PACKET"], "rb") as fh:
            cls.packet = json.loads(fh.read())
        with open(os.environ["IS50_DOCK_CASES"], "rb") as fh:
            cls.fefo = {l["order_id"] for l in json.loads(fh.read())["strict"]["plans"]["fefo"]}
        cls.packet_copy = copy.deepcopy(cls.packet)
        cls.out = build_identity(cls.packet, cls.fefo)

    def test_contract_and_pins(self):
        o = self.out
        self.assertEqual(o["format"], FORMAT)
        self.assertIs(o["simulation_only"], True)
        self.assertIs(o["release_allowed"], False)
        self.assertIs(o["physical_confirmation"], False)
        self.assertEqual(sorted(o["cases"]), KEYS)
        self.assertTrue(all(list(v) == list(FIELDS) for v in o["cases"].values()))
        self.assertEqual(json_sha256(o["cases"]), CASES_SHA256)
        self.assertEqual(json_sha256(o), IDENTITY_SHA256)
        self.assertEqual(self.packet, self.packet_copy, "packet mutated")
        self.assertTrue(_typed_equal(o, build_identity(self.packet, frozenset(self.fefo))))

    def test_same_total_different_orders(self):
        a, w = self.out["cases"]["advance|21|20|10|9"], self.out["cases"]["wait|21|20|10|9"]
        self.assertEqual((a["orders"], w["orders"]), (131, 131))
        self.assertEqual((a["reference_131"], w["reference_131"]), (129, 131))
        self.assertEqual(len(a["previous_131_missing"]), 2)
        self.assertEqual(w["previous_131_missing"], [])
        for k in ("advance|21|19|10|9", "wait|21|19|10|9", "advance|20|19|10|9", "wait|20|19|10|9"):
            c = self.out["cases"][k]
            self.assertEqual((c["orders"], c["changed_lot_orders"], c["new_plan"]), (137, [], c["source_plan"]))

    def test_matches_decisions_when_given(self):
        path = os.environ.get("IS50_DOCK_DECISIONS")
        if not path:
            self.skipTest("IS50_DOCK_DECISIONS not set")
        with open(path, "rb") as fh:
            dec = json.loads(fh.read())
        for k, v in self.out["cases"].items():
            self.assertTrue(_typed_equal(v, {f: dec[k][f] for f in FIELDS}), k)

    def test_verify_accepts_and_refuses_tampering(self):
        self.assertTrue(verify_identity(self.packet, self.fefo, copy.deepcopy(self.out)))
        k = "advance|21|20|10|9"
        edits = [("physical_confirmation", 0), ("release_allowed", True), ("simulation_only", 1), ("format", "x"),
                 ("packet_sha256", "0" * 64)]
        for field, value in edits:
            with self.assertRaises(IdentityRefused, msg=field):
                verify_identity(self.packet, self.fefo, {**self.out, field: value})
        for field, value in [("orders", 137), ("orders", 131.0), ("reference_131", 131), ("previous_131_missing", []),
                             ("changed_lot_orders", []), ("closed_sha", ""), ("new_plan", self.out["cases"][k]["source_plan"])]:
            bad = copy.deepcopy(self.out)
            bad["cases"][k][field] = value
            with self.assertRaises(IdentityRefused, msg=field):
                verify_identity(self.packet, self.fefo, bad)
        bad = copy.deepcopy(self.out)
        del bad["cases"][k]
        with self.assertRaises(IdentityRefused):
            verify_identity(self.packet, self.fefo, bad)

    def test_refuses_bad_inputs(self):
        packet = copy.deepcopy(self.packet)
        packet["paired"][0]["quantity"] += 1
        with self.assertRaises(IdentityRefused):
            build_identity(packet, self.fefo)
        for fefo in (sorted(self.fefo), set(list(self.fefo)[1:]), self.fefo | {"x"}, {1}):
            with self.assertRaises(IdentityRefused):
                build_identity(self.packet, fefo)


if __name__ == "__main__":
    unittest.main()
