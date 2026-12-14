"""Black-box contract tests for tools.purchase_followup (IS50-MISTAS-1034).

Pure Python stdlib unittest. Covers:
- Official dataset tests when IS50_DATASET is set (2026-12-11, 2026-12-25, mixed PO 00d6f170, CLI).
- Independent synthetic unit tests (always run) via mocked build_reference_rows.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


DATASET_ENV = os.environ.get("IS50_DATASET", "").strip()
HAS_DATASET = bool(DATASET_ENV) and Path(DATASET_ENV).is_dir()

PARTITION_REQUIRED_KEYS = {
    "po",
    "line",
    "sku",
    "ordered",
    "received",
    "trace",
    "watch",
    "unassigned",
    "open_legs",
}


def _import_module():
    from tools import purchase_followup

    return purchase_followup


def _assert_contract_shape(tc: unittest.TestCase, report: dict, expected_as_of: str, expected_projection: bool):
    tc.assertIsInstance(report, dict)
    tc.assertEqual(report["snapshot_date"], "2026-12-11")
    tc.assertEqual(report["as_of"], expected_as_of)
    tc.assertIs(report["projection"], expected_projection)
    orders = report["orders"]
    tc.assertIsInstance(orders, list)

    po_ids = [o["po"] for o in orders]
    tc.assertEqual(po_ids, sorted(po_ids), "orders must be sorted by po")
    tc.assertEqual(len(po_ids), len(set(po_ids)), "orders must have unique po IDs")

    for entry in orders:
        tc.assertIsInstance(entry["po"], str)
        tc.assertIsInstance(entry["mixed"], bool)
        lines = entry["lines"]
        tc.assertIsInstance(lines, list)
        tc.assertGreater(len(lines), 0, "Only incomplete POs may appear")

        line_ids = [ln["line"] for ln in lines]
        tc.assertEqual(line_ids, sorted(line_ids), "lines must be sorted by line")
        for ln in lines:
            tc.assertTrue(PARTITION_REQUIRED_KEYS <= set(ln.keys()), f"Missing keys in {ln}")
            tc.assertEqual(ln["po"], entry["po"])
            tc.assertGreater(
                ln["unassigned"] + ln["trace"] + ln["watch"],
                0,
                "Complete line must not appear in incomplete PO lines",
            )

        has_unassigned = any(ln["unassigned"] > 0 for ln in lines)
        has_linked = any((ln["trace"] + ln["watch"]) > 0 for ln in lines)
        tc.assertEqual(entry["mixed"], has_unassigned and has_linked)


class SyntheticPurchaseFollowupContractTests(unittest.TestCase):
    def _synthetic_rows(self):
        orders = [
            ("PO-COMP-10", "PO-COMP", "SUP-1", "LOC-WARE-001", "2026-12-10 00:00:00", 10, "PART001", 50),
            ("PO-LINKED-10", "PO-LINKED", "SUP-1", "LOC-WARE-001", "2026-12-20 00:00:00", 10, "PART002", 40),
            ("PO-UNASS-10", "PO-UNASS", "SUP-2", "LOC-WARE-001", "2026-12-20 00:00:00", 10, "PART003", 30),
            ("PO-MIX-30", "PO-MIX", "SUP-2", "LOC-WARE-001", "2026-12-20 00:00:00", 30, "PART004", 20),
            ("PO-MIX-10", "PO-MIX", "SUP-2", "LOC-WARE-001", "2026-12-20 00:00:00", 10, "PART005", 100),
            ("PO-MIX-20", "PO-MIX", "SUP-2", "LOC-WARE-001", "2026-12-20 00:00:00", 20, "PART006", 60),
        ]
        legs = [
            ("L1", "S1", "PO-COMP", "PO-COMP-10", "PART001", 50, "SUP-1", "Delivered", "LOC-WARE-001", "2026-12-10 00:00:00", "2026-12-10 00:00:00"),
            ("L2", "S2", "PO-LINKED", "PO-LINKED-10", "PART002", 40, "SUP-1", "Shipped", "LOC-WARE-001", "2026-12-26 00:00:00", None),
            ("L3", "S3", "PO-MIX", "PO-MIX-10", "PART005", 100, "SUP-2", "Delivered", "LOC-WARE-001", "2026-12-10 00:00:00", "2026-12-10 00:00:00"),
            ("L4", "S4", "PO-MIX", "PO-MIX-20", "PART006", 60, "SUP-2", "Shipped", "LOC-WARE-001", "2026-12-25 00:00:00", None),
        ]
        return {"orders": orders, "legs": legs}

    def test_synthetic_grouping_sorting_mixed_flag_and_order_filter(self):
        mod = _import_module()
        rows = self._synthetic_rows()
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch("scripts.dispatch_reference.build_reference_rows", return_value=rows):
                rep = mod.build_report(Path(tmp), "2026-12-25")
                _assert_contract_shape(self, rep, "2026-12-25", True)

                self.assertEqual([o["po"] for o in rep["orders"]], ["PO-LINKED", "PO-MIX", "PO-UNASS"])
                by_po = {o["po"]: o for o in rep["orders"]}
                self.assertIs(by_po["PO-LINKED"]["mixed"], False)
                self.assertIs(by_po["PO-UNASS"]["mixed"], False)
                self.assertIs(by_po["PO-MIX"]["mixed"], True)
                # Completed line PO-MIX-10 must be omitted; remaining lines sorted by line id.
                self.assertEqual([l["line"] for l in by_po["PO-MIX"]["lines"]], ["PO-MIX-20", "PO-MIX-30"])
                self.assertEqual(by_po["PO-MIX"]["lines"][0]["watch"], 60)
                self.assertEqual(by_po["PO-MIX"]["lines"][1]["unassigned"], 20)

                # Exact --order filter returns only that PO.
                single = mod.build_report(Path(tmp), "2026-12-25", order="PO-MIX")
                _assert_contract_shape(self, single, "2026-12-25", True)
                self.assertEqual([o["po"] for o in single["orders"]], ["PO-MIX"])

                # Prefix, unknown, or complete PO must raise ValueError.
                for bad_order in ("PO-MI", "PO-UNKNOWN", "PO-COMP", ""):
                    with self.subTest(bad_order=bad_order):
                        with self.assertRaises(ValueError):
                            mod.build_report(Path(tmp), "2026-12-25", order=bad_order)

    def test_one_line_can_need_both_actions_after_partial_receipt(self):
        rows = self._synthetic_rows()
        rows["legs"].append((
            "L5", "S5", "PO-LINKED", "PO-LINKED-10", "PART002", 7, "SUP-1",
            "Delivered", "LOC-WARE-001", "2026-12-09 00:00:00", "2026-12-10 00:00:00",
        ))
        # 40 ordered. Seven received and 19 in transit leave only 14 to reconcile.
        leg = list(rows["legs"][1])
        self.assertEqual(leg[0], "L2")
        leg[5] = 19
        rows["legs"][1] = tuple(leg)
        with mock.patch("scripts.dispatch_reference.build_reference_rows", return_value=rows):
            report = _import_module().build_report(".", "2026-12-25", order="PO-LINKED")
        self.assertEqual(report["summary"], {
            "incomplete_orders": 1, "linked_only": 0, "unassigned_only": 0, "mixed": 1,
        })
        purchase, = report["orders"]
        self.assertTrue(purchase["mixed"])
        self.assertEqual(purchase["supplier_id"], "SUP-1")
        self.assertEqual(purchase["requested_delivery_date"], "2026-12-20")
        row, = purchase["lines"]
        self.assertEqual((row["received"], row["trace"], row["watch"], row["unassigned"]), (7, 0, 19, 14))

    def test_synthetic_rejects_unsupported_as_of_dates(self):
        mod = _import_module()
        rows = self._synthetic_rows()
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch("scripts.dispatch_reference.build_reference_rows", return_value=rows):
                for bad_date in ("2026-12-10", "2026-12-12", "2026-12-24", "2026-12-26", "not-a-date", ""):
                    with self.subTest(as_of=bad_date):
                        with self.assertRaises(ValueError):
                            mod.build_report(Path(tmp), bad_date)


@unittest.skipUnless(HAS_DATASET, "IS50_DATASET directory not set")
class OfficialDatasetPurchaseFollowupTests(unittest.TestCase):
    def test_official_2026_12_11_counts(self):
        mod = _import_module()
        rep = mod.build_report(Path(DATASET_ENV), "2026-12-11")
        _assert_contract_shape(self, rep, "2026-12-11", False)
        self.assertEqual(len(rep["orders"]), 32)
        unassigned_only = sum(
            1 for o in rep["orders"]
            if not o["mixed"] and any(l["unassigned"] > 0 for l in o["lines"])
        )
        mixed = sum(1 for o in rep["orders"] if o["mixed"])
        self.assertEqual(unassigned_only, 1)
        self.assertEqual(mixed, 0)
        self.assertEqual(sum(len(o["lines"]) for o in rep["orders"]), 63)

    def test_official_2026_12_25_counts_and_mixed_example(self):
        mod = _import_module()
        rep = mod.build_report(Path(DATASET_ENV), "2026-12-25")
        _assert_contract_shape(self, rep, "2026-12-25", True)
        self.assertEqual(len(rep["orders"]), 138)
        linked_only = sum(
            1 for o in rep["orders"]
            if not o["mixed"] and any((l["trace"] + l["watch"]) > 0 for l in o["lines"])
        )
        unassigned_only = sum(
            1 for o in rep["orders"]
            if not o["mixed"] and any(l["unassigned"] > 0 for l in o["lines"])
        )
        mixed = sum(1 for o in rep["orders"] if o["mixed"])
        self.assertEqual((linked_only, unassigned_only, mixed), (60, 28, 50))
        self.assertEqual(sum(len(o["lines"]) for o in rep["orders"]), 275)

        target_po = "00d6f170-6db0-4b43-a50e-ccde38843d12"
        one = mod.build_report(Path(DATASET_ENV), "2026-12-25", order=target_po)
        _assert_contract_shape(self, one, "2026-12-25", True)
        self.assertEqual(len(one["orders"]), 1)
        entry = one["orders"][0]
        self.assertEqual(entry["po"], target_po)
        self.assertIs(entry["mixed"], True)
        self.assertEqual(len(entry["lines"]), 2)
        l10, l20 = entry["lines"]
        self.assertEqual((l10["sku"], l10["unassigned"], l10["trace"], l10["watch"]), ("PART015", 380, 0, 0))
        self.assertEqual((l20["sku"], l20["unassigned"], l20["trace"], l20["watch"]), ("PART006", 0, 340, 0))
        self.assertEqual(len(l20["open_legs"]), 1)

        # Prefix ID must be rejected.
        with self.assertRaises(ValueError):
            mod.build_report(Path(DATASET_ENV), "2026-12-25", order="00d6f170")

    def test_projection_splits_one_sku_without_doubling_the_purchase(self):
        report = _import_module().build_report(DATASET_ENV, "2026-12-25")
        split = [(o, line) for o in report["orders"] for line in o["lines"]
                 if line["unassigned"] and (line["trace"] or line["watch"])]
        self.assertEqual(len(split), 18)
        self.assertTrue(all(o["mixed"] for o, _ in split))
        (po, row), = [(o, line) for o, line in split if o["po"] == "02f10989-fe6a-4834-9bd4-5f27ebf747d4"]
        self.assertEqual((po["supplier_id"], po["requested_delivery_date"]), ("SUP-0005", "2026-12-15"))
        self.assertEqual((row["sku"], row["ordered"], row["trace"], row["unassigned"]), ("PART003", 300, 186, 114))

    def test_official_cli_success_and_clean_failure(self):
        target_po = "00d6f170-6db0-4b43-a50e-ccde38843d12"
        ok = subprocess.run(
            [
                sys.executable, "-m", "tools.purchase_followup",
                "--dataset", DATASET_ENV,
                "--as-of", "2026-12-25",
                "--order", target_po,
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(ok.returncode, 0, ok.stderr)
        parsed = json.loads(ok.stdout)
        _assert_contract_shape(self, parsed, "2026-12-25", True)
        self.assertEqual(parsed["orders"][0]["po"], target_po)

        bad = subprocess.run(
            [
                sys.executable, "-m", "tools.purchase_followup",
                "--dataset", DATASET_ENV,
                "--as-of", "2026-12-20",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertNotEqual(bad.returncode, 0)
        self.assertEqual(bad.stdout.strip(), "", "CLI failure must not emit partial stdout")
        self.assertTrue(bad.stderr.strip(), "CLI failure must emit readable error message")


if __name__ == "__main__":
    unittest.main()
