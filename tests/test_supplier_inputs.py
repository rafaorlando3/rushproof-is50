"""Isolated tests for scripts.supplier_inputs.load_inputs (IS50-PORTATIL-2246-N)."""

from __future__ import annotations

import csv
import os
from pathlib import Path
import shutil
import tempfile
import unittest

from rushproof.monday import build_monday
from rushproof.monday_detail import binding, build
from rushproof.reviewer_build import snapshot_identity
from scripts.supplier_inputs import (
    EXPECTED_INBOUND_LINES,
    EXPECTED_SNAPSHOT_SHA256,
    load_inputs,
)

DATASET = os.environ.get("IS50_DATASET", "")


@unittest.skipUnless(DATASET, "set IS50_DATASET to test the official CSVs")
class SupplierInputsTests(unittest.TestCase):
    def test_load_inputs_matches_canonical_snapshot_93_lines_and_supplier_check(self):
        snapshot, inbound = load_inputs(Path(DATASET))
        self.assertEqual(snapshot_identity(snapshot), EXPECTED_SNAPSHOT_SHA256)
        self.assertEqual(len(snapshot["orders"]), 389)
        self.assertEqual(len(snapshot["lots"]), 119)
        self.assertEqual(len(inbound), EXPECTED_INBOUND_LINES)
        self.assertEqual(len({row["shipment_id"] for row in inbound}), 62)
        self.assertTrue(all(row.get("supplier_name") for row in inbound))

        # Cross-check compatibility with build_monday + monday_detail.build
        forecast = build_monday(snapshot, inbound=inbound, history=[])
        digest = binding(forecast, inbound)
        detail = build(snapshot, forecast, inbound, digest)
        self.assertIn("supplier_check", detail)
        self.assertEqual(detail["supplier_check"]["supplier"], "SUP-0003")
        self.assertEqual(detail["supplier_check"]["snapshot_sha256"], EXPECTED_SNAPSHOT_SHA256)

    def test_reject_case_quantity_when_sku_and_count_match(self):
        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "dataset"
            shutil.copytree(Path(DATASET), dst)
            path = dst / "supplyShipmentLines.csv"
            with path.open(encoding="utf-8-sig", newline="") as source:
                reader = csv.DictReader(source)
                rows = list(reader)
                fields = reader.fieldnames
            line, = [row for row in rows if row["ID"] == "b4983ee8-64a8-4888-93c9-6b1ad13c527f-10"]
            self.assertEqual(line["UoM"], "Each")
            line["UoM"] = "Case"
            with path.open("w", encoding="utf-8", newline="") as output:
                writer = csv.DictWriter(output, fieldnames=fields)
                writer.writeheader()
                writer.writerows(rows)
            with self.assertRaisesRegex(ValueError, "Expected EACH in supplyShipmentLines"):
                load_inputs(dst)

    def test_load_inputs_rejects_mutated_snapshot_hash_and_line_count(self):
        snapshot, inbound = load_inputs(Path(DATASET))
        target_order_id = snapshot["orders"][0]["id"]
        target_line_id = inbound[0]["shipment_line_id"]

        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "dataset_bad_order"
            shutil.copytree(Path(DATASET), dst)
            so_path = dst / "salesOrders.csv"
            lines = so_path.read_text(encoding="utf-8-sig").splitlines()
            filtered = [line for line in lines if target_order_id not in line]
            self.assertEqual(len(filtered), len(lines) - 1)
            so_path.write_text("\n".join(filtered) + "\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Snapshot identity mismatch"):
                load_inputs(dst)

            dst2 = Path(tmp) / "dataset_bad_inbound"
            shutil.copytree(Path(DATASET), dst2)
            ssl_path = dst2 / "supplyShipmentLines.csv"
            ssl_lines = ssl_path.read_text(encoding="utf-8-sig").splitlines()
            ssl_filtered = [line for line in ssl_lines if target_line_id not in line]
            self.assertEqual(len(ssl_filtered), len(ssl_lines) - 1)
            ssl_path.write_text("\n".join(ssl_filtered) + "\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Expected 93 inbound lines"):
                load_inputs(dst2)


if __name__ == "__main__":
    unittest.main()
