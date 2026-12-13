"""Unit tests for rushproof.dock_replay (synthetic + optional IS50_DOCK_PACKET)."""

from __future__ import annotations

import ast
import collections
import copy
import json
import os
import pathlib
import unittest

from rushproof import dock_replay
from rushproof.dock_replay import (
    PACKET_SHA256,
    PRIMARY_LEAD,
    _build_full_snapshot,
    _compute_after,
    _replay_unchecked,
    lead_available_on,
    packet_sha256,
    replay,
)


def _by_order(lines):
    out = collections.defaultdict(list)
    for row in lines:
        out[row["order_id"]].append((row["lot_id"], row["quantity"]))
    return {k: sorted(v) for k, v in out.items()}


def _lot_totals(lines):
    totals = collections.Counter()
    for row in lines:
        totals[row["lot_id"]] += row["quantity"]
    return dict(sorted(totals.items()))


def _synthetic_packet(eta="2026-12-16", committed="2026-12-16"):
    """Small deterministic synthetic packet with no real dataset records."""
    return {
        "snapshot": {
            "as_of": "2026-12-11",
            "min_shelf_life_days": 21,
            "risk_through": "2027-01-31",
            "lots": [
                {"id": "L-OLD-A", "sku": "SKU_A", "quantity": 50, "available_on": "2026-12-11", "expires_on": "2027-02-15"},
                {"id": "L-OLD-B", "sku": "SKU_B", "quantity": 9, "available_on": "2026-12-11", "expires_on": "2027-01-27"},
            ],
            "orders": [
                {"id": "P-PROT", "ship_by": "2026-12-12", "demand": {"SKU_A": 1, "SKU_B": 1}},
                {"id": "P-PRE", "ship_by": "2026-12-17", "demand": {"SKU_A": 1, "SKU_B": 1}},
                {"id": "P-D1", "ship_by": "2026-12-18", "demand": {"SKU_A": 1, "SKU_B": 1}},
                {"id": "P-D2", "ship_by": "2026-12-18", "demand": {"SKU_A": 1, "SKU_B": 1}},
                {"id": "P-D3", "ship_by": "2026-12-19", "demand": {"SKU_A": 1, "SKU_B": 2}},
                {"id": "P-D4", "ship_by": "2026-12-19", "demand": {"SKU_A": 1, "SKU_B": 1}},
                {"id": "P-LATE", "ship_by": "2026-12-20", "demand": {"SKU_A": 1, "SKU_B": 2}},
                {"id": "E-DIR", "ship_by": "2026-12-18", "demand": {"SKU_A": 1, "SKU_B": 2}},
                {"id": "E-POST1", "ship_by": "2026-12-20", "demand": {"SKU_A": 1, "SKU_B": 1}},
                {"id": "E-POST2", "ship_by": "2026-12-20", "demand": {"SKU_A": 1, "SKU_B": 2}},
            ],
        },
        "protected": ["P-PROT"],
        "paired": [
            {"order_id": "P-PROT", "lot_id": "L-OLD-A", "quantity": 1},
            {"order_id": "P-PROT", "lot_id": "L-OLD-B", "quantity": 1},
            {"order_id": "P-PRE", "lot_id": "L-OLD-A", "quantity": 1},
            {"order_id": "P-PRE", "lot_id": "L-OLD-B", "quantity": 1},
            {"order_id": "P-D1", "lot_id": "L-OLD-A", "quantity": 1},
            {"order_id": "P-D1", "lot_id": "L-OLD-B", "quantity": 1},
            {"order_id": "P-D2", "lot_id": "L-OLD-A", "quantity": 1},
            {"order_id": "P-D2", "lot_id": "L-OLD-B", "quantity": 1},
            {"order_id": "P-D3", "lot_id": "L-OLD-A", "quantity": 1},
            {"order_id": "P-D3", "lot_id": "L-OLD-B", "quantity": 2},
            {"order_id": "P-D4", "lot_id": "L-OLD-A", "quantity": 1},
            {"order_id": "P-D4", "lot_id": "L-OLD-B", "quantity": 1},
            {"order_id": "P-LATE", "lot_id": "L-OLD-A", "quantity": 1},
            {"order_id": "P-LATE", "lot_id": "L-OLD-B", "quantity": 2},
        ],
        "baskets": {
            "P-PROT": 1, "P-PRE": 1, "P-D1": 1, "P-D2": 1, "P-D3": 2,
            "P-D4": 1, "P-LATE": 2, "E-DIR": 2, "E-POST1": 1, "E-POST2": 2,
        },
        "primary": {
            "id": "L-PRIM-A", "sku": "SKU_A", "quantity": 10,
            "available_on": "2026-12-15", "expires_on": "2027-01-13",
        },
        "secondary": {
            "id": "L-SEC-B", "sku": "SKU_B", "quantity": 5, "expires_on": "2027-01-10",
        },
        "leads": {
            "LEAD_PRIM": {"sku": "SKU_A", "eta": "2026-12-11", "committed": "2026-12-13"},
            "LEAD_SEC": {"sku": "SKU_B", "eta": eta, "committed": committed},
        },
    }


class TestDockReplaySynthetic(unittest.TestCase):
    def test_public_replay_enforces_immutable_pin_and_no_override(self):
        pkt = _synthetic_packet()
        with self.assertRaises(ValueError):
            replay(pkt, "LEAD_SEC")
        with self.assertRaises(TypeError):
            replay(pkt, "LEAD_SEC", expected_sha256=packet_sha256(pkt))  # type: ignore[call-arg]
        no_primary = copy.deepcopy(pkt)
        del no_primary["primary"]
        with self.assertRaises(ValueError):
            replay(no_primary, "LEAD_SEC")

    def test_synthetic_reduces_changed_orders_with_exact_lot_parity(self):
        pkt = _synthetic_packet(eta="2026-12-16", committed="2026-12-16")
        snap_copy = copy.deepcopy(pkt)
        self.assertEqual(lead_available_on(pkt, "LEAD_SEC"), "2026-12-18")

        before, after = _replay_unchecked(pkt, "LEAD_SEC")
        self.assertEqual(pkt, snap_copy, "replay must not mutate packet")
        self.assertEqual((before, after), _replay_unchecked(pkt, "LEAD_SEC"))

        pm = _by_order(pkt["paired"])
        bm = _by_order(before)
        am = _by_order(after)
        paired_ids = set(pm)

        self.assertEqual(set(bm), set(am))
        self.assertTrue(paired_ids.issubset(set(am)))
        self.assertEqual(set(am) - paired_ids, {"E-DIR", "E-POST1", "E-POST2"})
        self.assertEqual(am["P-PROT"], pm["P-PROT"])
        self.assertEqual(am["P-PRE"], pm["P-PRE"])
        self.assertEqual(_lot_totals(before), _lot_totals(after))
        self.assertEqual(_lot_totals(after)["L-SEC-B"], 5)

        ch_before = [oid for oid in paired_ids if bm[oid] != pm[oid]]
        ch_after = [oid for oid in paired_ids if am[oid] != pm[oid]]
        self.assertEqual(len(ch_before), 4)
        self.assertEqual(len(ch_after), 2)
        self.assertIn("P-D3", ch_after)

    def test_synthetic_after_window_returns_legitimate_tie(self):
        pkt = _synthetic_packet(eta="2026-12-18", committed="2026-12-18")
        self.assertEqual(lead_available_on(pkt, "LEAD_SEC"), "2026-12-20")
        before, after = _replay_unchecked(pkt, "LEAD_SEC")
        self.assertEqual(before, after)
        pm = _by_order(pkt["paired"])
        am = _by_order(after)
        self.assertEqual(set(am), set(pm))
        self.assertEqual([oid for oid in pm if am[oid] != pm[oid]], [])

    def test_negative_inputs_and_explicit_errors_in_compute_after(self):
        pkt = _synthetic_packet()
        with self.assertRaises(ValueError):
            _replay_unchecked(pkt, "NO_SUCH_LEAD")
        with self.assertRaises(ValueError):
            _replay_unchecked(pkt, "LEAD_PRIM")
        bad = copy.deepcopy(pkt)
        del bad["paired"]
        with self.assertRaises(ValueError):
            _replay_unchecked(bad, "LEAD_SEC")

        # Impossible states in _compute_after must raise ValueError, never silently return before
        avail = lead_available_on(pkt, "LEAD_SEC")
        full_snap = _build_full_snapshot(pkt, avail)
        orders_by_id = {o["id"]: o for o in full_snap["orders"]}
        due = {o["id"]: o["ship_by"] for o in full_snap["orders"]}
        paired = pkt["paired"]
        paired_ids = {r["order_id"] for r in paired}
        locked_ids = {"P-PROT", "P-PRE"}
        before, _ = _replay_unchecked(pkt, "LEAD_SEC")

        # 1. Infeasible donor witness (before claims impossible L-SEC-B usage exceeding donor capacity)
        impossible_before = list(before) + [{"order_id": "P-D1", "lot_id": "L-SEC-B", "quantity": 99}]
        with self.assertRaises(ValueError):
            _compute_after(
                full_snap, paired, impossible_before, locked_ids, paired_ids,
                due, orders_by_id, avail, "L-SEC-B", "SKU_B", "2027-01-10",
            )

        # 2. Incomplete extra allocation / negative lot budget (L-OLD-B reduced below required demand)
        short_before = [
            dict(r, quantity=1) if r["order_id"] == "E-POST2" and r["lot_id"] == "L-OLD-B" else dict(r)
            for r in before
        ]
        with self.assertRaises(ValueError):
            _compute_after(
                full_snap, paired, short_before, locked_ids, paired_ids,
                due, orders_by_id, avail, "L-SEC-B", "SKU_B", "2027-01-10",
            )

    def test_no_forbidden_imports(self):
        tree = ast.parse(pathlib.Path(dock_replay.__file__).read_text(encoding="utf-8"))
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported.update(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.add(node.module)
        for forbidden in ("rushproof.dock_receipt", "dock_receipt", "qa", "pathlib", "os"):
            self.assertNotIn(forbidden, imported)


class TestDockReplayOfficialPacket(unittest.TestCase):
    @unittest.skipUnless(os.environ.get("IS50_DOCK_PACKET"), "Set IS50_DOCK_PACKET to run official packet check")
    def test_official_packet_all_six_leads_and_tamper_rejection(self):
        pkt_path = pathlib.Path(os.environ["IS50_DOCK_PACKET"])
        pkt = json.loads(pkt_path.read_text(encoding="utf-8"))
        self.assertEqual(packet_sha256(pkt), PACKET_SHA256)

        # Tampered packet must fail immutable pin check on public replay(packet, lead_id)
        tampered = copy.deepcopy(pkt)
        tampered["secondary"]["quantity"] = 10
        with self.assertRaises(ValueError):
            replay(tampered, "deb80f67")

        # Packet missing primary lead must fail
        no_prim_lead = copy.deepcopy(pkt)
        del no_prim_lead["leads"][PRIMARY_LEAD]
        with self.assertRaises(ValueError):
            replay(no_prim_lead, "deb80f67")

        # Primary lead as lead_id must be rejected
        with self.assertRaises(ValueError):
            replay(pkt, PRIMARY_LEAD)

        pm = _by_order(pkt["paired"])
        paired_ids = set(pm)
        prot_ids = set(pkt["protected"])
        due = {o["id"]: o["ship_by"] for o in pkt["snapshot"]["orders"]}
        sec_sku = pkt["secondary"]["sku"]
        lot_sku = {l["id"]: l["sku"] for l in pkt["snapshot"]["lots"]}
        lot_sku[pkt["primary"]["id"]] = pkt["primary"]["sku"]
        lot_sku[pkt["secondary"]["id"]] = sec_sku

        expected = {
            "deb80f67": ("2026-12-18", 136, 273, 7, 2),
            "30228a6f": ("2026-12-19", 137, 274, 6, 5),
            "83cec37e": ("2026-12-19", 137, 274, 6, 5),
            "e9fc26e0": ("2026-12-19", 137, 274, 6, 5),
            "10596417": ("2026-12-20", 131, 261, 0, 0),
            "99571a54": ("2026-12-22", 131, 261, 0, 0),
        }

        for lid, (exp_day, exp_orders, exp_baskets, exp_ch_b, exp_ch_a) in expected.items():
            self.assertEqual(lead_available_on(pkt, lid), exp_day)
            before, after = replay(pkt, lid)
            bm, am = _by_order(before), _by_order(after)
            self.assertEqual(set(bm), set(am))
            self.assertEqual(len(am), exp_orders)
            self.assertEqual(sum(pkt["baskets"][oid] for oid in am), exp_baskets)
            self.assertEqual(_lot_totals(before), _lot_totals(after))

            for oid in paired_ids:
                if oid in prot_ids or due[oid] < exp_day:
                    self.assertEqual(bm[oid], pm[oid])
                    self.assertEqual(am[oid], pm[oid])

            non_sec_b = sorted(
                (r["order_id"], r["lot_id"], r["quantity"])
                for r in before
                if lot_sku[r["lot_id"]] != sec_sku
            )
            non_sec_a = sorted(
                (r["order_id"], r["lot_id"], r["quantity"])
                for r in after
                if lot_sku[r["lot_id"]] != sec_sku
            )
            self.assertEqual(non_sec_b, non_sec_a)

            ch_b = [oid for oid in paired_ids if bm[oid] != pm[oid]]
            ch_a = [oid for oid in paired_ids if am[oid] != pm[oid]]
            self.assertEqual(len(ch_b), exp_ch_b)
            self.assertEqual(len(ch_a), exp_ch_a)


if __name__ == "__main__":
    unittest.main()
