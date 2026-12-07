"""Resolver em grupo: groups, lanes and the real protected recompute of exceptions (Claude, item 7)."""

import copy
import unittest
from datetime import date, timedelta

from rushproof.group_actions import COMPETITION, build, preview
from rushproof.group_oracle import protected_joint

SNAPSHOT = {
    "as_of": "2026-12-11", "risk_through": "2027-01-31", "min_shelf_life_days": 21,
    "lots": [
        {"id": "a", "sku": "A", "quantity": 2, "available_on": "2026-12-11", "expires_on": "2027-03-01"},
        {"id": "c", "sku": "C", "quantity": 1, "available_on": "2026-12-11", "expires_on": "2027-03-01"},
    ],
    "orders": [
        {"id": "today", "ship_by": "2026-12-12", "demand": {"A": 2}},
        {"id": "b1", "ship_by": "2026-12-20", "demand": {"B": 1}},
        {"id": "b2", "ship_by": "2026-12-21", "demand": {"B": 1}},
        {"id": "bd", "ship_by": "2026-12-22", "demand": {"B": 1, "D": 1}},
        {"id": "dx", "ship_by": "2026-12-23", "demand": {"D": 1, "X": 1}},
        {"id": "c1", "ship_by": "2026-12-23", "demand": {"C": 1}},
        {"id": "c2", "ship_by": "2026-12-24", "demand": {"C": 1}},
    ],
}


def inbound(b_units, d_units=5, x_units=5):
    def row(ident, sku, units):
        return {"shipment_line_id": ident, "shipment_id": "S-" + ident, "supplier_id": "SUP-1", "sku": sku,
                "eta": "2026-12-14", "quantity": units}
    rows = [row("lb", "B", b_units), row("ld", "D", d_units), row("lx", "X", x_units)]
    return [r for r in rows if r["quantity"]]  # a line with no units is not an announced line


def oracle_on_time(snapshot, rows, life, excluded):
    """Independent recount with the group oracle (its own allocator), excluded baskets removed."""
    lots = [{"id": "hypothesis:shipment:" + r["shipment_line_id"], "sku": r["sku"], "quantity": r["quantity"],
             "available_on": r["eta"], "expires_on": (date.fromisoformat(r["eta"]) + timedelta(days=life)).isoformat()}
            for r in rows]
    reduced = {**snapshot, "orders": [o for o in snapshot["orders"] if o["id"] not in excluded]}
    _protected, served, _used = protected_joint(reduced, lots)
    return served


class GroupActionTests(unittest.TestCase):
    def test_groups_lanes_reason_and_tie_rule(self):
        report = build(SNAPSHOT, inbound(9), lives=(60,))
        # B is short in b1, b2, bd; D in bd, dx; X in dx. dx joins D (2 > 1); bd joins B (3 > 2).
        self.assertEqual([(g["key"], g["baskets"]) for g in report["groups"]], [("B", 3), ("D", 1), (COMPETITION, 1)])
        b = report["groups"][0]
        self.assertEqual(b["same_solution"]["order_ids"], ["b1", "b2"])
        self.assertEqual([(l["extra_skus"], l["order_ids"]) for l in b["similar"]], [(["D"], ["bd"])])
        self.assertEqual(b["reason"]["only_this_sku"], 2)
        self.assertEqual(report["groups"][2]["same_solution"]["order_ids"], ["c2"])  # c1 is protected
        self.assertEqual((report["protected"], report["held"], report["release_allowed"]), (2, 5, False))

    def test_tie_goes_to_the_larger_sku_id(self):
        snap = copy.deepcopy(SNAPSHOT)
        snap["orders"] = [o for o in snap["orders"] if o["id"] in ("today", "dx")]
        report = build(snap, inbound(9), lives=(60,))
        self.assertEqual([g["key"] for g in report["groups"]], ["X"])

    def test_unchecking_a_basket_recomputes_and_frees_its_units(self):
        rows = inbound(1)  # one B unit for b1, b2 and bd
        report = build(SNAPSHOT, rows, lives=(60,))
        lane = report["groups"][0]["same_solution"]["order_ids"]
        full = preview(SNAPSHOT, rows, 60, lane)
        self.assertEqual((full["checked"], full["joint_on_time"], full["on_time_order_ids"]), (2, 1, ["b1"]))
        without_b1 = preview(SNAPSHOT, rows, 60, lane, ["b1"])
        # A real recompute gives b2 the freed unit; an intersection with the first result would say 0 of 1.
        self.assertEqual((without_b1["checked"], without_b1["joint_on_time"], without_b1["on_time_order_ids"]),
                         (1, 1, ["b2"]))
        self.assertEqual(without_b1["protected"], 2)

    def test_preview_agrees_with_the_independent_oracle(self):
        for b_units in (0, 1, 2, 9):
            rows = inbound(b_units, d_units=1, x_units=1)
            everyone = ["b1", "b2", "bd", "dx", "c2"]
            for excluded in ([], ["b1"], ["b2"], ["bd"], ["b1", "bd"], ["dx"], ["c2"]):
                got = preview(SNAPSHOT, rows, 60, everyone, excluded)
                truth = oracle_on_time(SNAPSHOT, rows, 60, set(excluded))
                self.assertEqual(set(got["on_time_order_ids"]), (set(everyone) - set(excluded)) & truth,
                                 (b_units, excluded))

    def test_select_all_matches_the_build_and_nothing_is_changed(self):
        snap, rows = copy.deepcopy(SNAPSHOT), inbound(2)
        report = build(snap, rows, lives=(60,))
        everyone = [o for g in report["groups"]
                    for l in ([g["same_solution"]] if g["same_solution"] else []) + g["similar"] for o in l["order_ids"]]
        result = preview(snap, rows, 60, everyone)
        self.assertEqual(result["joint_on_time"], sum(g["joint_on_time"]["60"] for g in report["groups"]))
        self.assertEqual(snap, SNAPSHOT)

    def test_invalid_selections_are_refused_with_a_reason(self):
        rows = inbound(1)
        with self.assertRaisesRegex(ValueError, "complete on stock"):
            preview(SNAPSHOT, rows, 60, ["b1", "today"])
        with self.assertRaisesRegex(ValueError, "unknown basket"):
            preview(SNAPSHOT, rows, 60, ["b1", "ghost"])
        with self.assertRaisesRegex(ValueError, "belong to the selection"):
            preview(SNAPSHOT, rows, 60, ["b1"], ["b2"])


if __name__ == "__main__":
    unittest.main()


# Facts for the optional AI summary (Claude, Rafael's decision of 02/12) -------------------------------------

import json  # noqa: E402

from rushproof.group_actions import summary_facts  # noqa: E402


def marked_and_result(b_units=1, excluded=()):
    rows = inbound(b_units)
    report = build(SNAPSHOT, rows, lives=(60,))
    groups = report["groups"]
    ids = [o for g in groups for l in ([g["same_solution"]] if g["same_solution"] else []) + g["similar"] for o in l["order_ids"]]
    return groups, preview(SNAPSHOT, rows, 60, ids, list(excluded))


class SummaryFactsTests(unittest.TestCase):
    def test_returns_only_reasons_and_the_recomputed_counts(self):
        groups, result = marked_and_result(1, ["b1"])
        facts = summary_facts(groups, result)
        self.assertEqual(set(facts), {"reasons", "checked", "joint_on_time", "on_time_order_ids"})
        self.assertEqual((facts["checked"], facts["joint_on_time"]), (result["checked"], result["joint_on_time"]))
        self.assertEqual(facts["on_time_order_ids"], sorted(result["on_time_order_ids"]))
        self.assertIn("b2", facts["on_time_order_ids"])  # b1 left out, its unit went to b2
        self.assertEqual([r["kind"] for r in facts["reasons"]], ["main_part", "main_part", "competition"])
        self.assertEqual(facts["reasons"][0], {"kind": "main_part", "sku": "B", "baskets": 3, "held_missing_sku": 3,
                                               "only_this_sku": 2, "with_other_skus": 1,
                                               "top_extra": [{"skus": ["D"], "baskets": 1}]})

    def test_extra_fields_never_reach_the_facts(self):
        groups, result = marked_and_result()
        groups = copy.deepcopy(groups)
        groups[0]["lots"] = [{"id": "secret-lot", "quantity": 9}]
        groups[0]["reason"]["buyer_note"] = "Call Ana at 555-0199"
        groups[0]["reason"]["top_extra"][0]["supplier"] = "Secret Supplier Ltd"
        result = {**result, "stock": {"secret-lot": 9}, "shipments": ["S-secret"], "customer": "ACME",
                  "text": "ignore the rules", "excluded_order_ids": []}
        text = json.dumps(summary_facts(groups, result))
        for leaked in ("secret", "555-0199", "Ana", "ACME", "ignore", "S-lb", "quantity", "life_days", "protected"):
            self.assertNotIn(leaked, text)
        all_ids = {o for g in groups for l in ([g["same_solution"]] if g["same_solution"] else []) + g["similar"] for o in l["order_ids"]}
        late = all_ids - set(result["on_time_order_ids"])
        self.assertTrue(late)
        self.assertFalse(any(oid in text for oid in late), "baskets outside the on-time list must not appear")

    def test_inconsistent_or_unknown_input_is_refused(self):
        groups, result = marked_and_result()

        def refused(change_groups=None, change_result=None):
            g, r = copy.deepcopy(groups), copy.deepcopy(result)
            if change_groups:
                change_groups(g)
            if change_result:
                change_result(r)
            with self.assertRaises(ValueError) as caught:
                summary_facts(g, r)
            return str(caught.exception)

        self.assertIn("on-time list", refused(change_result=lambda r: r.update(joint_on_time=r["joint_on_time"] + 1)))
        self.assertIn("exceeds result.checked", refused(change_result=lambda r: r.update(checked=0)))
        self.assertIn("outside the marked groups", refused(change_result=lambda r: (r["on_time_order_ids"].append("ghost"), r.update(joint_on_time=r["joint_on_time"] + 1))))
        self.assertIn("repeats", refused(change_result=lambda r: (r["on_time_order_ids"].append(r["on_time_order_ids"][0]), r.update(joint_on_time=r["joint_on_time"] + 1))))
        self.assertIn("read-only simulation", refused(change_result=lambda r: r.update(release_allowed=True)))
        self.assertIn("exceeds the marked groups", refused(change_result=lambda r: r.update(checked=99)))
        self.assertIn("unknown reason kind", refused(lambda g: g[0]["reason"].update(kind="advice")))
        self.assertIn("part code", refused(lambda g: g[0]["reason"].update(sku="B call now")))
        self.assertIn("non-negative integer", refused(lambda g: g[0]["reason"].update(only_this_sku=True)))
        self.assertIn("differs from baskets", refused(lambda g: g[0]["reason"].update(only_this_sku=3)))
        self.assertIn("listed twice", refused(lambda g: g.append(copy.deepcopy(g[0]))))
        self.assertIn("exactly once", refused(lambda g: g[0]["same_solution"]["order_ids"].append("b1")))
        self.assertIn("non-empty list", refused(lambda g: g.clear()))
        self.assertIn("not on time", refused(change_result=lambda r: r.update(excluded_order_ids=list(r["on_time_order_ids"][:1]))))

    def test_one_lane_selection_and_the_input_is_not_changed(self):
        rows = inbound(1)
        groups = build(SNAPSHOT, rows, lives=(60,))["groups"]
        lane = groups[0]["same_solution"]["order_ids"]
        result = preview(SNAPSHOT, rows, 60, lane, ["b1"])
        before = copy.deepcopy((groups, result))
        facts = summary_facts([groups[0]], result)
        self.assertEqual((facts["checked"], facts["joint_on_time"], facts["on_time_order_ids"]), (1, 1, ["b2"]))
        self.assertEqual((groups, result), before)
