"""Unit and CLI contract tests for --compare-lots in tools.verify_judge_risk_alternative."""
from __future__ import annotations

import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from tools import verify_judge_risk_alternative as mod


class TestCompareSharedLots(unittest.TestCase):
    def test_partial_swap_counts_reassigned_units_once(self):
        paired = [
            {"order_id": "ord-b", "lot_id": "lot-1", "quantity": 3},
            {"order_id": "ord-b", "lot_id": "lot-2", "quantity": 1},
            {"order_id": "ord-a", "lot_id": "lot-1", "quantity": 2},
        ]
        alt = [
            {"order_id": "ord-b", "lot_id": "lot-1", "quantity": 1},
            {"order_id": "ord-b", "lot_id": "lot-2", "quantity": 1},
            {"order_id": "ord-b", "lot_id": "lot-3", "quantity": 2},
            {"order_id": "ord-a", "lot_id": "lot-1", "quantity": 2},
        ]
        res = mod.compare_shared_lots(paired, alt)
        self.assertEqual(
            res,
            {
                "shared_orders": 2,
                "unchanged_orders": 1,
                "changed_orders": 1,
                "reassigned_component_units": 2,
                "changed_order_ids": ["ord-b"],
                "physical_expiry_confirmed": False,
                "release_allowed": False,
            },
        )

    def test_incoming_and_outgoing_orders_are_excluded(self):
        paired = [
            {"order_id": "shared-1", "lot_id": "lot-1", "quantity": 4},
            {"order_id": "outgoing-only", "lot_id": "lot-9", "quantity": 5},
        ]
        alt = [
            {"order_id": "shared-1", "lot_id": "lot-1", "quantity": 4},
            {"order_id": "incoming-only", "lot_id": "lot-8", "quantity": 7},
        ]
        res = mod.compare_shared_lots(paired, alt)
        self.assertEqual(res["shared_orders"], 1)
        self.assertEqual(res["unchanged_orders"], 1)
        self.assertEqual(res["changed_orders"], 0)
        self.assertEqual(res["reassigned_component_units"], 0)
        self.assertEqual(res["changed_order_ids"], [])
        self.assertFalse(res["physical_expiry_confirmed"])
        self.assertFalse(res["release_allowed"])

    def test_line_order_and_split_lines_have_no_effect(self):
        paired = [
            {"order_id": "ord-2", "lot_id": "lot-b", "quantity": 2},
            {"order_id": "ord-1", "lot_id": "lot-a", "quantity": 3},
            {"order_id": "ord-2", "lot_id": "lot-a", "quantity": 1},
        ]
        alt = [
            {"order_id": "ord-2", "lot_id": "lot-a", "quantity": 1},
            {"order_id": "ord-1", "lot_id": "lot-a", "quantity": 1},
            {"order_id": "ord-2", "lot_id": "lot-b", "quantity": 2},
            {"order_id": "ord-1", "lot_id": "lot-a", "quantity": 2},
        ]
        res = mod.compare_shared_lots(paired, alt)
        self.assertEqual(res["shared_orders"], 2)
        self.assertEqual(res["unchanged_orders"], 2)
        self.assertEqual(res["changed_orders"], 0)
        self.assertEqual(res["reassigned_component_units"], 0)
        self.assertEqual(res["changed_order_ids"], [])

    def test_changed_order_ids_sorted_lexically(self):
        paired = [
            {"order_id": "ff-order", "lot_id": "L1", "quantity": 1},
            {"order_id": "00-order", "lot_id": "L1", "quantity": 2},
            {"order_id": "aa-order", "lot_id": "L1", "quantity": 3},
        ]
        alt = [
            {"order_id": "ff-order", "lot_id": "L2", "quantity": 1},
            {"order_id": "00-order", "lot_id": "L2", "quantity": 2},
            {"order_id": "aa-order", "lot_id": "L1", "quantity": 3},
        ]
        res = mod.compare_shared_lots(paired, alt)
        self.assertEqual(res["changed_order_ids"], ["00-order", "ff-order"])
        self.assertEqual(res["reassigned_component_units"], 3)

    def test_cli_flag_preserves_default_and_adds_lot_comparison_without_reread(self):
        paired_allocs = [
            {"order_id": "o1", "lot_id": "L1", "quantity": 2},
            {"order_id": "o2", "lot_id": "L1", "quantity": 3},
        ]
        alt_allocs = [
            {"order_id": "o1", "lot_id": "L2", "quantity": 2},
            {"order_id": "o2", "lot_id": "L1", "quantity": 3},
        ]
        fake_outcomes = {"complete_orders": 2, "delta_units_at_risk_vs_fefo": -1}
        fake_receipt = {
            "policy": {"id": "strict"},
            "receipt": {"id": "r1"},
            "allocations": alt_allocs,
            "outcomes": fake_outcomes,
        }
        fake_paired = {
            "policy": {"id": "strict"},
            "receipt": {"id": "r1"},
            "alternative": {"allocations": paired_allocs},
        }
        fake_snapshot = {"lots": [], "orders": []}

        with (
            patch.object(mod, "load_risk_receipt", return_value=fake_receipt) as m_risk,
            patch.object(mod, "load_references", return_value=({}, fake_paired)) as m_ref,
            patch.object(mod, "_read", return_value=fake_snapshot) as m_read,
            patch.object(mod, "verify_export", return_value={"orders": 2, "kept_fefo": 2}),
            patch.object(mod, "_verify_plan", return_value=fake_outcomes),
        ):
            buf_plain = io.StringIO()
            with patch("sys.stdout", buf_plain):
                mod.main(["--snapshot", str(Path("snap.json"))])
            self.assertEqual(buf_plain.getvalue(), json.dumps(fake_outcomes, indent=2) + "\n")
            self.assertEqual(m_risk.call_count, 1)
            self.assertEqual(m_ref.call_count, 1)
            self.assertEqual(m_read.call_count, 1)

            buf_flag = io.StringIO()
            with patch("sys.stdout", buf_flag):
                mod.main(["--snapshot", str(Path("snap.json")), "--compare-lots"])
            parsed = json.loads(buf_flag.getvalue())
            self.assertEqual(parsed["complete_orders"], 2)
            self.assertEqual(
                parsed["lot_comparison"],
                {
                    "shared_orders": 2,
                    "unchanged_orders": 1,
                    "changed_orders": 1,
                    "reassigned_component_units": 2,
                    "changed_order_ids": ["o1"],
                    "physical_expiry_confirmed": False,
                    "release_allowed": False,
                },
            )
            # Exactly one extra call per CLI invocation (no second read inside a single run).
            self.assertEqual(m_risk.call_count, 2)
            self.assertEqual(m_ref.call_count, 2)
            self.assertEqual(m_read.call_count, 2)

    def test_cli_with_flag_refuses_cleanly_when_verification_fails(self):
        fake_receipt = {"policy": {"id": "strict"}, "receipt": {"id": "r1"}, "allocations": [], "outcomes": {}}
        fake_paired = {"policy": {"id": "strict"}, "receipt": {"id": "r1"}, "alternative": {"allocations": []}}
        with (
            patch.object(mod, "load_risk_receipt", return_value=fake_receipt),
            patch.object(mod, "load_references", return_value=({}, fake_paired)),
            patch.object(mod, "_read", return_value={"lots": [], "orders": []}),
            patch.object(mod, "verify_export", return_value={"orders": 0, "kept_fefo": 0}),
            patch.object(mod, "_verify_plan", side_effect=ValueError("Allocation digest mismatch.")),
        ):
            out = io.StringIO()
            err = io.StringIO()
            with patch("sys.stdout", out), patch("sys.stderr", err):
                with self.assertRaises(SystemExit) as cm:
                    mod.main(["--snapshot", str(Path("snap.json")), "--compare-lots"])
            self.assertEqual(cm.exception.code, 2)
            self.assertEqual(out.getvalue(), "")
            self.assertIn("error:", err.getvalue())


if __name__ == "__main__":
    unittest.main()
