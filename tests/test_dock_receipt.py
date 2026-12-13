"""dock_receipt: synthetic packet with injected pins, plus the real packet when IS50_DOCK_PACKET names it."""
import copy
import json
import os
import unittest

from rushproof import dock_receipt as dr
from rushproof.dock_receipt import DockReceiptRefused, build_receipt, verify_receipt


def L(o, l, q):
    return {"order_id": o, "lot_id": l, "quantity": q}


# Two SKUs. Lot OLD (A) is fully reserved, NEW is the secondary (A), K covers SKU B.
PACKET = {
    "snapshot": {"as_of": "2026-12-11", "min_shelf_life_days": 3, "risk_through": "2027-01-31",
                 "orders": [{"id": "p1", "ship_by": "2026-12-12", "demand": {"A": 1, "B": 1}},
                            {"id": "d1", "ship_by": "2026-12-16", "demand": {"A": 2}},
                            {"id": "d2", "ship_by": "2026-12-16", "demand": {"A": 1}},
                            {"id": "x1", "ship_by": "2026-12-17", "demand": {"A": 1, "B": 1}},
                            {"id": "early", "ship_by": "2026-12-13", "demand": {"A": 1}}],
                 "lots": [{"id": "OLD", "sku": "A", "quantity": 4, "available_on": "2026-12-11", "expires_on": "2027-02-01"},
                          {"id": "K", "sku": "B", "quantity": 5, "available_on": "2026-12-11", "expires_on": "2027-02-01"}]},
    "protected": ["p1"],
    "paired": [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "OLD", 2), L("d2", "OLD", 1)],
    "baskets": {"p1": 1, "d1": 2, "d2": 1, "x1": 3, "early": 1},
    "primary": {"id": "PRI", "sku": "B", "quantity": 2, "available_on": "2026-12-14", "expires_on": "2027-01-20"},
    "secondary": {"id": "NEW", "sku": "A", "quantity": 3, "expires_on": "2026-12-20"},
    "leads": {"s1": {"sku": "A", "eta": "2026-12-13", "committed": "2026-12-12", "shipment_id": "s1-full"},
              "s2": {"sku": "A", "eta": "2026-12-15", "committed": "2026-12-15", "shipment_id": "s2-full"},
              "pr": {"sku": "B", "eta": "2026-12-11", "committed": "2026-12-12", "shipment_id": "pr-full"},
              "a91f55ee": {"sku": "B", "quantity": 2, "eta": "2026-12-11", "committed": "2026-12-13", "shipment_id": "a91-full"}},
}
# s1: available 15/12. NEW (expires 20/12) serves days with 20/12 - ship > 3, i.e. ship <= 16/12: d1 and d2, not x1.
BEFORE = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "NEW", 1), L("x1", "OLD", 1), L("x1", "K", 1)]
AFTER = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "OLD", 1), L("x1", "NEW", 1), L("x1", "K", 1)]


def pins(packet=PACKET, before=BEFORE, day="2026-12-15"):
    return dr._json_sha256(packet), {day: dr._lines_sha256(before)}


def build(packet=PACKET, lead="s1", before=BEFORE, after=AFTER, pin=None, ref=None):
    p, r = pins()
    return dr._build(packet, lead, before, after, pin or p, ref or r)


class Positive(unittest.TestCase):
    def test_ineligible_after_is_refused(self):
        # With the packet as written NEW expires 20/12: x1 (17/12) has 3 days, not more than 3.
        with self.assertRaises(DockReceiptRefused) as ctx:
            build()
        self.assertIn("strict shelf", str(ctx.exception))

    def test_valid_swap_saves_one(self):
        after = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "OLD", 2), L("d2", "NEW", 1), L("x1", "NEW", 1), L("x1", "K", 1)]
        before = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "OLD", 1), L("x1", "OLD", 1), L("x1", "K", 1)]
        packet = copy.deepcopy(PACKET)
        packet["secondary"]["expires_on"] = "2026-12-25"
        pin, ref = dr._json_sha256(packet), {"2026-12-15": dr._lines_sha256(before)}
        r = dr._build(packet, "s1", before, after, pin, ref)
        self.assertEqual((r["simulation_only"], r["release_allowed"], r["available_on"]), (True, False, "2026-12-15"))
        self.assertEqual((r["orders"], r["baskets"], r["new_orders"], r["prefix_orders"]), (4, 7, ["x1"], 1))
        self.assertEqual((r["changed_before"], r["changed_after"], r["saved"], r["gain"]), (1, 1, 0, False))
        self.assertEqual(r["changed_before_ids"], ["d1"])
        # A tie is not a gain. Now a real saving: before touches d1 and d2, after only d1.
        before2 = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "NEW", 1), L("x1", "OLD", 1), L("x1", "K", 1)]
        after2 = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "OLD", 1), L("x1", "NEW", 1), L("x1", "K", 1)]
        r2 = dr._build(packet, "s1", before2, after2, pin, {"2026-12-15": dr._lines_sha256(before2)})
        self.assertEqual((r2["changed_before"], r2["changed_after"], r2["saved"], r2["gain"]), (2, 1, 1, True))
        self.assertEqual((r2["secondary_units"], r2["primary_units"]), (3, 0))
        self.assertTrue(dr._json_sha256({k: v for k, v in r2.items() if k != "receipt_sha256"}) == r2["receipt_sha256"])


class Negative(unittest.TestCase):
    def setUp(self):
        self.packet = copy.deepcopy(PACKET)
        self.packet["secondary"]["expires_on"] = "2026-12-25"
        self.before = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "NEW", 1), L("x1", "OLD", 1), L("x1", "K", 1)]
        self.after = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "OLD", 1), L("x1", "NEW", 1), L("x1", "K", 1)]
        self.pin = dr._json_sha256(self.packet)
        self.ref = {"2026-12-15": dr._lines_sha256(self.before)}

    def run_build(self, packet=None, lead="s1", before=None, after=None, pin=None, ref=None):
        return dr._build(packet or self.packet, lead, self.before if before is None else before,
                         self.after if after is None else after, pin or self.pin, ref or self.ref)

    def refused(self, word, **kw):
        out = None
        with self.assertRaises(DockReceiptRefused) as ctx:
            out = self.run_build(**kw)
        self.assertIsNone(out)
        self.assertIn(word, str(ctx.exception))

    def test_control_is_valid(self):
        self.assertTrue(self.run_build()["gain"])

    def test_forged_packet_even_rehashed(self):
        forged = copy.deepcopy(self.packet)
        forged["baskets"]["x1"] = 30
        self.refused("pinned", packet=forged)                      # recalculated hash is not the pin
        forged["secondary"]["quantity"] = 30
        self.refused("pinned", packet=forged)

    def test_reference_anchor(self):
        self.refused("anchored FEFO reference", before=self.after, after=self.after)
        self.refused("no anchored reference", lead="s2")

    def test_scope_and_rules(self):
        cases = {
            "differs from paired": [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "OLD", 1), L("x1", "NEW", 1), L("x1", "K", 1), L("early", "OLD", 1)],
            "same orders": [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "OLD", 1)],
            "outside A": [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "OLD", 1), L("x1", "NEW", 1), L("x1", "PRI", 1)],
            "consumption": [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "OLD", 2), L("d2", "NEW", 1), L("x1", "NEW", 1), L("x1", "K", 1)],
            "not served exactly": [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 1), L("d2", "OLD", 1), L("x1", "NEW", 1), L("x1", "K", 1)],
            "overdrawn": [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "NEW", 1), L("x1", "NEW", 1), L("x1", "K", 1)],
        }
        for word, after in cases.items():
            with self.subTest(word=word):
                self.refused(word, after=after)

    def test_protected_order_cannot_move(self):
        packet = copy.deepcopy(self.packet)
        packet["protected"] = ["p1", "d1"]
        self.refused("protected", packet=packet, pin=dr._json_sha256(packet))

    def test_window_and_strict_expiry(self):
        packet = copy.deepcopy(self.packet)
        packet["secondary"]["expires_on"] = "2026-12-20"          # x1 ships 17/12: 3 days, not more than 3
        pin = dr._json_sha256(packet)
        self.refused("strict shelf", packet=packet, pin=pin)
        packet = copy.deepcopy(self.packet)
        packet["leads"]["s1"]["committed"] = "2026-12-15"         # available 17/12: d1 (16/12) cannot use NEW
        pin = dr._json_sha256(packet)
        self.refused("no anchored reference", packet=packet, pin=pin)
        self.refused("not available", packet=packet, pin=pin, ref={"2026-12-17": dr._lines_sha256(self.before)})

    def test_types_and_leads(self):
        bad = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "OLD", True), L("x1", "NEW", 1), L("x1", "K", 1)]
        self.refused("positive int", after=bad)
        bad[3] = L("d2", "OLD", 1.0)
        self.refused("positive int", after=bad)
        bad[3] = dict(L("d2", "OLD", 1), note="x")
        self.refused("exactly", after=bad)
        self.refused("repeats", after=self.after + [L("d2", "OLD", 1)])
        self.refused("not a A receipt", lead="pr")
        self.refused("unknown lead", lead="zz")
        self.refused("unknown lot", after=[dict(x, lot_id="ZZZ") if x["order_id"] == "x1" and x["lot_id"] == "NEW" else x for x in self.after])

    def test_verify_rejects_tampering(self):
        pin, ref = self.pin, self.ref
        good = self.run_build()
        orig_pin, orig_ref = dr.PACKET_SHA256, dr.REFERENCE_SHA256
        dr.PACKET_SHA256, dr.REFERENCE_SHA256 = pin, ref
        try:
            self.assertIs(verify_receipt(self.packet, "s1", self.before, self.after, good), True)
            for key, value in (("saved", 2), ("gain", 1), ("orders", 4.0), ("release_allowed", 0),
                               ("simulation_only", 1), ("changed_after", "1")):
                forged = dict(good, **{key: value})
                with self.subTest(key=key):
                    self.assertIs(verify_receipt(self.packet, "s1", self.before, self.after, forged), False)
            forged = dict(good, extra=True)
            self.assertIs(verify_receipt(self.packet, "s1", self.before, self.after, forged), False)
            forged = {k: v for k, v in good.items() if k != "gain"}
            self.assertIs(verify_receipt(self.packet, "s1", self.before, self.after, forged), False)
            forged = dict(good, saved=2)
            forged["receipt_sha256"] = dr._json_sha256({k: v for k, v in forged.items() if k != "receipt_sha256"})
            self.assertIs(verify_receipt(self.packet, "s1", self.before, self.after, forged), False)
            self.assertIs(verify_receipt(self.packet, "s1", self.before, self.after, "not a dict"), False)
            self.assertIs(verify_receipt(self.packet, "s1", self.before, [None], good), False)
            self.assertIs(verify_receipt({"snapshot": []}, "s1", self.before, self.after, good), False)
        finally:
            dr.PACKET_SHA256, dr.REFERENCE_SHA256 = orig_pin, orig_ref

    def test_public_build_uses_fixed_pin(self):
        with self.assertRaises(DockReceiptRefused) as ctx:
            build_receipt(self.packet, "s1", self.before, self.after)
        self.assertIn("pinned", str(ctx.exception))
        with self.assertRaises(DockReceiptRefused):
            build_receipt([], "s1", [], [])

    def test_hash_matches_triage(self):
        try:
            from rushproof.triage import json_sha256
        except Exception:                                      # triage optional in an isolated copy
            self.skipTest("rushproof.triage not importable here")
        self.assertEqual(json_sha256(self.packet), dr._json_sha256(self.packet))


class ReviewFixes(unittest.TestCase):
    def setUp(self):
        self.packet = copy.deepcopy(PACKET)
        self.packet["secondary"]["expires_on"] = "2026-12-25"
        self.before = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "NEW", 1), L("x1", "OLD", 1), L("x1", "K", 1)]
        self.after = [L("p1", "OLD", 1), L("p1", "K", 1), L("d1", "NEW", 2), L("d2", "OLD", 1), L("x1", "NEW", 1), L("x1", "K", 1)]
        self.ref = {"2026-12-15": dr._lines_sha256(self.before)}

    def build(self, packet=None):
        packet = packet or self.packet
        return dr._build(packet, "s1", self.before, self.after, dr._json_sha256(packet), self.ref)

    def test_assumptions_edit_is_refused_and_does_not_leak(self):
        self.assertIsInstance(dr.ASSUMPTIONS, tuple)
        orig_pin, orig_ref = dr.PACKET_SHA256, dr.REFERENCE_SHA256
        dr.PACKET_SHA256, dr.REFERENCE_SHA256 = dr._json_sha256(self.packet), self.ref
        try:
            r = build_receipt(self.packet, "s1", self.before, self.after)
            r["assumptions"].append("changed")
            r["receipt_sha256"] = dr._json_sha256({k: v for k, v in r.items() if k != "receipt_sha256"})
            self.assertIs(verify_receipt(self.packet, "s1", self.before, self.after, r), False)
            fresh = build_receipt(self.packet, "s1", self.before, self.after)
            self.assertEqual(fresh["assumptions"], list(dr.ASSUMPTIONS))
            self.assertEqual(len(dr.ASSUMPTIONS), 3)
            self.assertIs(verify_receipt(self.packet, "s1", self.before, self.after, fresh), True)
            fresh["primary"]["expires_on"] = "2027-02-01"
            self.assertIs(verify_receipt(self.packet, "s1", self.before, self.after, fresh), False)
            self.assertEqual(build_receipt(self.packet, "s1", self.before, self.after)["primary"]["expires_on"], "2027-01-20")
        finally:
            dr.PACKET_SHA256, dr.REFERENCE_SHA256 = orig_pin, orig_ref

    def test_both_hypotheses_and_primary_link_in_receipt(self):
        r = self.build()
        self.assertEqual(r["primary"], {"lead_id": "a91f55ee", "shipment_id": "a91-full", "lot_id": "PRI", "sku": "B",
                                        "quantity": 2, "available_on": "2026-12-14", "expires_on": "2027-01-20",
                                        "hypothesis": True})
        self.assertEqual(r["secondary"], {"lead_id": "s1", "shipment_id": "s1-full", "lot_id": "NEW", "sku": "A",
                                          "quantity": 3, "available_on": "2026-12-15", "expires_on": "2026-12-25",
                                          "hypothesis": True})

    def test_structure_refused_even_when_repinned(self):
        mutations = []
        p = copy.deepcopy(self.packet)
        del p["leads"]["a91f55ee"]
        mutations.append((p, "primary lead"))
        p = copy.deepcopy(self.packet)
        p["leads"]["a91f55ee"]["quantity"] = 3
        mutations.append((p, "does not match"))
        p = copy.deepcopy(self.packet)
        del p["primary"]
        mutations.append((p, "seven evidence keys"))
        p = copy.deepcopy(self.packet)
        del p["primary"]["expires_on"]
        mutations.append((p, "primary hypothesis"))
        p = copy.deepcopy(self.packet)
        p["secondary"]["available_on"] = "2026-12-12"
        mutations.append((p, "no available_on"))
        p = copy.deepcopy(self.packet)
        p["secondary"]["quantity"] = True
        mutations.append((p, "positive int"))
        p = copy.deepcopy(self.packet)
        p["extra"] = 1
        mutations.append((p, "seven evidence keys"))
        for packet, word in mutations:
            with self.subTest(word=word):
                out = None
                with self.assertRaises(DockReceiptRefused) as ctx:
                    out = self.build(packet)
                self.assertIsNone(out)
                self.assertIn(word, str(ctx.exception))


@unittest.skipUnless(os.environ.get("IS50_DOCK_PACKET"), "set IS50_DOCK_PACKET to the real packet path")
class RealPacket(unittest.TestCase):
    def setUp(self):
        with open(os.environ["IS50_DOCK_PACKET"], encoding="utf-8") as fh:
            self.packet = json.load(fh)

    def test_pin_and_no_gain_leads(self):
        self.assertEqual(dr._json_sha256(self.packet), dr.PACKET_SHA256)
        paired = self.packet["paired"]
        for lead in ("10596417", "99571a54"):                  # available 20/12 and 22/12: reference is paired
            r = build_receipt(self.packet, lead, paired, paired)
            self.assertEqual((r["orders"], r["baskets"], r["saved"], r["gain"]), (131, 261, 0, False))
            self.assertIs(verify_receipt(self.packet, lead, paired, paired, r), True)

    def test_reference_blocks_invented_gain(self):
        paired = self.packet["paired"]
        with self.assertRaises(DockReceiptRefused):
            build_receipt(self.packet, "deb80f67", paired, paired)   # 18/12 reference is not the paired plan
        with self.assertRaises(DockReceiptRefused):
            build_receipt(self.packet, "a91f55ee", paired, paired)   # primary is not a secondary lead


if __name__ == "__main__":
    unittest.main()
