"""Unit tests for rushproof.dock_summary (public synthetic + optional local packet verification)."""

from __future__ import annotations

import ast
import copy
import glob
import hashlib
import json
import os
import pathlib
import unittest

from rushproof import dock_summary
from rushproof.dock_summary import (
    FEFO_IDS_SHA256,
    SUMMARY_SHA256,
    _derive_summary_with_verifier,
    derive_summary,
)


def _synthetic_fixture():
    packet = {
        "snapshot": {
            "as_of": "2026-12-11",
            "min_shelf_life_days": 21,
            "risk_through": "2027-01-31",
            "lots": [],
            "orders": [
                {"id": "aaaa1111-0000", "ship_by": "2026-12-17", "demand": {"PART004": 2}},
                {"id": "bbbb2222-0000", "ship_by": "2026-12-18", "demand": {"PART004": 2}},
                {"id": "cccc3333-0000", "ship_by": "2026-12-19", "demand": {"PART004": 1}},
                {"id": "dddd4444-0000", "ship_by": "2026-12-18", "demand": {"PART004": 1}},
                {"id": "eeee5555-0000", "ship_by": "2026-12-19", "demand": {"PART004": 2}},
            ],
        },
        "protected": [],
        "paired": [
            {"order_id": "dddd4444-0000", "lot_id": "L-OLD", "quantity": 1},
            {"order_id": "eeee5555-0000", "lot_id": "L-OLD", "quantity": 2},
        ],
        "baskets": {"aaaa1111-0000": 2, "bbbb2222-0000": 2, "cccc3333-0000": 1, "dddd4444-0000": 1, "eeee5555-0000": 2},
        "primary": {
            "id": "L-PRIM", "sku": "PART001", "quantity": 10,
            "available_on": "2026-12-15", "expires_on": "2027-01-13",
        },
        "secondary": {
            "id": "L-SEC", "sku": "PART004", "quantity": 9, "expires_on": "2027-01-10",
        },
        "leads": {
            "prim0001": {"sku": "PART001", "eta": "2026-12-11", "committed": "2026-12-13"},
            "lead18a": {"sku": "PART004", "eta": "2026-12-16", "committed": "2026-12-16"},
            "lead19a": {"sku": "PART004", "eta": "2026-12-17", "committed": "2026-12-17"},
            "lead19b": {"sku": "PART004", "eta": "2026-12-17", "committed": "2026-12-17"},
        },
    }
    # FEFO had aaaa1111 (17/12), bbbb2222 (18/12), cccc3333 (19/12) + paired dddd4444
    fefo_ids = {"aaaa1111-0000", "bbbb2222-0000", "cccc3333-0000", "dddd4444-0000"}

    def make_export(lead_id, day, kept_ids, changed_ids, new_diff_on_kept=True):
        before = [
            {"order_id": "dddd4444-0000", "lot_id": "L-OLD", "quantity": 1},
            {"order_id": "eeee5555-0000", "lot_id": "L-SEC", "quantity": 2},
        ]
        after = [
            {"order_id": "dddd4444-0000", "lot_id": "L-OLD", "quantity": 1},
            {"order_id": "eeee5555-0000", "lot_id": "L-SEC" if "eeee5555-0000" in changed_ids else "L-OLD", "quantity": 2},
        ]
        for oid in kept_ids:
            before.append({"order_id": oid, "lot_id": "L-OLD", "quantity": 1})
            after.append({"order_id": oid, "lot_id": "L-SEC" if new_diff_on_kept else "L-OLD", "quantity": 1})
        rec = {
            "simulation_only": True,
            "release_allowed": False,
            "lead_id": lead_id,
            "available_on": day,
            "orders": 2 + len(kept_ids),
            "changed_before": 1,
            "changed_after": len(changed_ids),
            "changed_after_ids": list(changed_ids),
        }
        return {"receipt": rec, "before": before, "after": after}

    exports = [
        make_export("lead18a", "2026-12-18", ["bbbb2222-0000", "cccc3333-0000"], ["eeee5555-0000"]),
        make_export("lead19a", "2026-12-19", ["cccc3333-0000"], ["eeee5555-0000"]),
        make_export("lead19b", "2026-12-19", ["cccc3333-0000"], ["eeee5555-0000"]),
    ]
    return packet, fefo_ids, exports


class TestDockSummaryPublic(unittest.TestCase):
    def test_public_derive_summary_enforces_packet_and_fefo_pins(self):
        pkt, fefo_ids, exports = _synthetic_fixture()
        self.assertIn("FEFO_IDS_SHA256", dock_summary.__all__)
        self.assertNotIn("_derive_summary_with_verifier", dock_summary.__all__)
        self.assertEqual(len(FEFO_IDS_SHA256), 64)
        with self.assertRaises(ValueError):
            derive_summary(pkt, fefo_ids, exports)
        with self.assertRaises(ValueError):
            _derive_summary_with_verifier(
                pkt,
                fefo_ids,
                exports,
                lambda *a: True,
                check_packet_pin=False,
                check_fefo_pin=True,
            )

    def test_synthetic_derivation_and_deduplication(self):
        pkt, fefo_ids, exports = _synthetic_fixture()
        summary = _derive_summary_with_verifier(
            pkt,
            fefo_ids,
            exports,
            lambda *a: True,
            check_packet_pin=False,
            check_fefo_pin=False,
        )
        self.assertTrue(summary["simulation_only"])
        self.assertFalse(summary["release_allowed"])
        self.assertEqual(summary["original"], 2)
        self.assertEqual(summary["strict_days"], 21)
        self.assertEqual(len(summary["days"]), 2)
        d18, d19 = summary["days"]
        self.assertEqual(d18["day"], "2026-12-18")
        self.assertEqual(d18["kept"], ["bbbb2222", "cccc3333"])
        self.assertEqual(d18["late"], ["aaaa1111"])
        self.assertEqual(d18["changed"], ["eeee5555"])
        self.assertEqual(d18["new_diff"], 2)
        self.assertEqual(d19["day"], "2026-12-19")
        self.assertEqual(d19["kept"], ["cccc3333"])
        self.assertEqual(d19["late"], ["aaaa1111", "bbbb2222"])
        self.assertEqual(d19["new_diff"], 1)

    def test_rejects_omission_duplicate_swap_inconsistency_and_bad_late(self):
        pkt, fefo_ids, exports = _synthetic_fixture()
        always_ok = lambda *a: True

        # Omission
        with self.assertRaises(ValueError):
            _derive_summary_with_verifier(
                pkt, fefo_ids, exports[:-1], always_ok, check_packet_pin=False, check_fefo_pin=False
            )

        # Duplicate lead
        dup = copy.deepcopy(exports)
        dup[2]["receipt"]["lead_id"] = "lead19a"
        with self.assertRaises(ValueError):
            _derive_summary_with_verifier(
                pkt, fefo_ids, dup, always_ok, check_packet_pin=False, check_fefo_pin=False
            )

        # Primary / unknown lead
        prim = copy.deepcopy(exports)
        prim[0]["receipt"]["lead_id"] = "prim0001"
        with self.assertRaises(ValueError):
            _derive_summary_with_verifier(
                pkt, fefo_ids, prim, always_ok, check_packet_pin=False, check_fefo_pin=False
            )

        # Verifier refusal (lead swap / tampered receipt)
        with self.assertRaises(ValueError):
            _derive_summary_with_verifier(
                pkt, fefo_ids, exports, lambda *a: False, check_packet_pin=False, check_fefo_pin=False
            )

        # Tampered release_allowed
        bad_flag = copy.deepcopy(exports)
        bad_flag[0]["receipt"]["release_allowed"] = True
        with self.assertRaises(ValueError):
            _derive_summary_with_verifier(
                pkt, fefo_ids, bad_flag, always_ok, check_packet_pin=False, check_fefo_pin=False
            )

        # Inconsistent same-day exports (lead19a vs lead19b disagree)
        inc = copy.deepcopy(exports)
        inc[2]["receipt"]["orders"] = 99
        with self.assertRaises(ValueError):
            _derive_summary_with_verifier(
                pkt, fefo_ids, inc, always_ok, check_packet_pin=False, check_fefo_pin=False
            )

        # Late FEFO order whose ship_by >= available_on (cccc3333 is 19/12, dropped on 18/12)
        bad_late = copy.deepcopy(exports)
        bad_late[0]["after"] = [r for r in bad_late[0]["after"] if r["order_id"] != "cccc3333-0000"]
        with self.assertRaises(ValueError):
            _derive_summary_with_verifier(
                pkt, fefo_ids, bad_late, always_ok, check_packet_pin=False, check_fefo_pin=False
            )

        # Boolean disguised as int
        bad_bool = copy.deepcopy(exports)
        bad_bool[0]["receipt"]["orders"] = True
        with self.assertRaises(ValueError):
            _derive_summary_with_verifier(
                pkt, fefo_ids, bad_bool, always_ok, check_packet_pin=False, check_fefo_pin=False
            )

        # Invalid calendar date
        bad_date = copy.deepcopy(exports)
        bad_date[0]["receipt"]["available_on"] = "2026-02-30"
        with self.assertRaises(ValueError):
            _derive_summary_with_verifier(
                pkt, fefo_ids, bad_date, always_ok, check_packet_pin=False, check_fefo_pin=False
            )

    def test_no_forbidden_imports(self):
        tree = ast.parse(pathlib.Path(dock_summary.__file__).read_text(encoding="utf-8"))
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported.update(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.add(node.module)
        for forbidden in ("scripts", "pathlib", "os", "qa"):
            self.assertNotIn(forbidden, imported)


class TestDockSummaryLocalVerification(unittest.TestCase):
    @unittest.skipUnless(
        os.environ.get("IS50_DOCK_PACKET")
        and os.environ.get("IS50_DOCK_EXPORTS_DIR")
        and os.environ.get("IS50_DOCK_CASES"),
        "Set IS50_DOCK_PACKET, IS50_DOCK_EXPORTS_DIR, IS50_DOCK_CASES for local verification",
    )
    def test_matches_pinned_dock_example_json_exact(self):
        pkt = json.loads(pathlib.Path(os.environ["IS50_DOCK_PACKET"]).read_text(encoding="utf-8"))
        cases = json.loads(pathlib.Path(os.environ["IS50_DOCK_CASES"]).read_text(encoding="utf-8"))["strict"]
        fefo_ids = {r["order_id"] for r in cases["plans"]["fefo"]}
        export_paths = sorted(glob.glob(os.path.join(os.environ["IS50_DOCK_EXPORTS_DIR"], "*.receipt.json")))
        exports = [json.loads(pathlib.Path(p).read_text(encoding="utf-8")) for p in export_paths]

        summary = derive_summary(pkt, fefo_ids, exports)
        raw = (json.dumps(summary, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")
        self.assertEqual(hashlib.sha256(raw).hexdigest(), SUMMARY_SHA256)

        ref_path = pathlib.Path(__file__).resolve().parent.parent / "operator/dock-example.json"
        self.assertEqual(raw, ref_path.read_bytes())

        # Swapped lead_id in one export must be rejected by real verify_receipt
        swapped = copy.deepcopy(exports)
        swapped[0]["receipt"]["lead_id"], swapped[1]["receipt"]["lead_id"] = (
            swapped[1]["receipt"]["lead_id"],
            swapped[0]["receipt"]["lead_id"],
        )
        with self.assertRaises(ValueError):
            derive_summary(pkt, fefo_ids, swapped)

        # Forged 126-ID FEFO cohort (valid snapshot IDs, same cardinality, different identity) must be rejected
        all_snapshot_ids = {o["id"] for o in pkt["snapshot"]["orders"]}
        non_fefo_id = min(all_snapshot_ids - fefo_ids)
        forged_fefo = (fefo_ids - {min(fefo_ids)}) | {non_fefo_id}
        self.assertEqual(len(forged_fefo), len(fefo_ids))
        with self.assertRaises(ValueError):
            derive_summary(pkt, forged_fefo, exports)


if __name__ == "__main__":
    unittest.main()
