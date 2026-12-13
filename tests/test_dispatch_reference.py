"""Tests for scripts.dispatch_reference (Contrato v1, IS50-ORIGEM-0148)."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from scripts import dispatch_reference as dr

OFFICIAL_DATASET = Path(os.environ["IS50_DATASET"]) if os.environ.get("IS50_DATASET") else None


class DispatchReferenceTests(unittest.TestCase):
    @unittest.skipUnless(OFFICIAL_DATASET, "set IS50_DATASET to the official CSV directory")
    def test_official_dataset_digests_and_counts(self) -> None:
        self.assertTrue(OFFICIAL_DATASET.is_dir(), f"Missing dataset dir: {OFFICIAL_DATASET}")
        rows = dr.build_reference_rows(OFFICIAL_DATASET, verify_hashes=True)
        self.assertEqual(len(rows["names"]), 6)
        self.assertGreater(len(rows["orders"]), 0)
        self.assertGreater(len(rows["legs"]), 0)

        # Every order row has 8 fields, ISO midnight timestamp, int line_number & quantity
        for row in rows["orders"]:
            self.assertEqual(len(row), 8)
            self.assertEqual(row[3], "LOC-WARE-001")
            self.assertRegex(row[4], r"^\d{4}-\d{2}-\d{2} 00:00:00$")
            self.assertLessEqual(row[4][:10], "2026-12-11")
            self.assertIs(type(row[5]), int)
            self.assertIs(type(row[7]), int)

        # Every leg row has 11 fields, int quantity, optional dates None or YYYY-MM-DD HH:MM:SS
        for row in rows["legs"]:
            self.assertEqual(len(row), 11)
            self.assertIs(type(row[5]), int)
            for opt_date in (row[9], row[10]):
                if opt_date is not None:
                    self.assertRegex(opt_date, r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$")

        digests = dr.reference(OFFICIAL_DATASET)
        self.assertEqual(set(digests.keys()), {"orders", "legs", "names"})
        for k, v in digests.items():
            self.assertRegex(v, r"^[0-9a-f]{64}$", f"Invalid SHA-256 for {k}")

        # Deterministic on repeat
        self.assertEqual(digests, dr.reference(OFFICIAL_DATASET))

    @unittest.skipUnless(OFFICIAL_DATASET, "set IS50_DATASET to the official CSV directory")
    def test_cli_module_outputs_matching_json(self) -> None:
        repo_root = Path(__file__).resolve().parent.parent
        proc = subprocess.run(
            [sys.executable, "-B", "-m", "scripts.dispatch_reference", str(OFFICIAL_DATASET)],
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        parsed = json.loads(proc.stdout)
        self.assertEqual(parsed, dr.reference(OFFICIAL_DATASET))

    @unittest.skipUnless(OFFICIAL_DATASET, "set IS50_DATASET to the official CSV directory")
    def test_rejects_tampered_csv_hash(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            for fn in dr.EXPECTED_CSV_SHA256:
                shutil.copy2(OFFICIAL_DATASET / fn, tdir / fn)
            # Append 1 newline to suppliers.csv -> SHA-256 mismatch
            with (tdir / "suppliers.csv").open("ab") as fh:
                fh.write(b"\n")
            with self.assertRaises(ValueError) as ctx:
                dr.reference(tdir)
            self.assertIn("SHA-256 mismatch", str(ctx.exception))

    def test_rejects_missing_csv_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError) as ctx:
                dr.reference(tmp)
            self.assertIn("Missing required CSV", str(ctx.exception))

    def test_synthetic_normalization_and_sorting(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            (tdir / "suppliers.csv").write_text(
                "ID,Name,Type,Status,PrimaryLocation\n"
                "SUP-2,Beta,t,Active,SUP-2\n"
                "SUP-1,Alpha,t,Active,SUP-1\n",
                encoding="utf-8",
            )
            (tdir / "purchaseOrders.csv").write_text(
                "ID,SupplierId,Status,PlacedDate,ShipTo,OrderValue,ValueCurrency,RequestShipDate,RequestedDeliveryDate\n"
                "PO-A,SUP-1,Open,2026-12-01,LOC-WARE-001,10,USD,2026-12-05,2026-12-11\n"
                "PO-LATE,SUP-1,Open,2026-12-01,LOC-WARE-001,10,USD,2026-12-05,2026-12-12\n"
                "PO-OTHER,SUP-1,Open,2026-12-01,LOC-OTHER,10,USD,2026-12-05,2026-12-10\n",
                encoding="utf-8",
            )
            (tdir / "purchaseOrderLines.csv").write_text(
                "ID,OrderId,lineNumber,ProductId,Quantity,UoM,Status,Value,Currency\n"
                "PO-A-20,PO-A,20,PART002,5,Each,Active,5,USD\n"
                "PO-A-10,PO-A,10,PART001,10,Each,Active,5,USD\n"
                "PO-LATE-10,PO-LATE,10,PART001,1,Each,Active,1,USD\n",
                encoding="utf-8",
            )
            (tdir / "supplyShipments.csv").write_text(
                "ID,SupplierId,Status,CarrierID,OriginId,DestinationId,ShipDate,ETA,DeliveryDate,RequestedDeliveryDate,CommittedDeliveryDate,TransportMode,LatestCoordinate\n"
                "SHP-1,SUP-1,Shipped,CAR1,SUP-1,LOC-WARE-001,2026-12-09 08:00:00,2026-12-10,,2026-12-11,2026-12-11,,\n",
                encoding="utf-8",
            )
            (tdir / "supplyShipmentLines.csv").write_text(
                "ID,ShipmentId,lineNumber,OrderLineId,OrderId,OrderLineNumber,ProductId,Quantity,UoM\n"
                "SHPL-1,SHP-1,10,PO-A-10,PO-A,10,PART001,10,Each\n",
                encoding="utf-8",
            )
            rows = dr.build_reference_rows(tdir, verify_hashes=False)
            self.assertEqual(len(rows["orders"]), 2)
            self.assertEqual(len(rows["legs"]), 1)
            # Check lexicographical sorting & exact JSON encoding
            expected_names = hashlib.sha256(
                json.dumps([["SUP-1", "Alpha"], ["SUP-2", "Beta"]], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            ).hexdigest()
            self.assertEqual(dr._digest_rows(rows["names"]), expected_names)
            # Optional blank DeliveryDate -> None, date-only ETA -> midnight
            self.assertEqual(rows["legs"][0][9], "2026-12-10 00:00:00")
            self.assertIsNone(rows["legs"][0][10])


if __name__ == "__main__":
    unittest.main(verbosity=2)
