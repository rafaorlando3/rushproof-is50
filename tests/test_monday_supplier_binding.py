"""Integration regression test for monday_detail.supplier_check binding (IS50-LEITOR-2231-N).

Replays the production reader (read_monday_inputs with supplier names) over CsvReplayClient,
builds the real Monday payload (build_monday), and validates binding + build + supplier_check
along with positive display-name invariance and negative boundary rejections.
"""

from __future__ import annotations

import copy
import json
import os
import unittest
from pathlib import Path

from rushproof.monday import build_monday
from rushproof.monday_detail import binding, build, supplier_check
from rushproof.reviewer_build import snapshot_identity
from scripts.build_supplier_coverage import read_monday_inputs, read_supplier_names

if __package__:
    from .test_monday_full_list import CSV_FILES, CsvReplayClient, WAREHOUSE
else:
    from test_monday_full_list import CSV_FILES, CsvReplayClient, WAREHOUSE

SNAPSHOT = os.environ.get("IS50_NATIVE_SNAPSHOT", "")
DATASET = os.environ.get("IS50_DATASET", "")
CANONICAL_SNAPSHOT_SHA = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734"
EXPECTED_SUPPLIER_CHECK = {
    "mode": "simulation",
    "release_allowed": False,
    "expiry_verified": False,
    "proof_sha256": "a99a687c6ff75a364bc8973ee38133453df666d57bf8dfac3b257959a94d3820",
    "snapshot_sha256": CANONICAL_SNAPSHOT_SHA,
    "supplier": "SUP-0003",
    "expiry_min": "2027-02-12",
    "lines": [
        {
            "sku": "PART001",
            "line_id": "b4983ee8-64a8-4888-93c9-6b1ad13c527f-10",
            "line_quantity": 151,
            "eta": "2026-12-13",
        },
        {
            "sku": "PART012",
            "line_id": "be9cb7cb-6875-4cc7-b13c-61eb7257cbc2-30",
            "line_quantity": 150,
            "eta": "2026-12-12",
        },
    ],
    "total": 62,
    "strict": {"before": 60, "after": 62, "orders": 366},
    "inclusive": {"before": 58, "after": 60, "orders": 371},
}


def _skip_reason() -> str:
    if not SNAPSHOT or not DATASET:
        return "set IS50_NATIVE_SNAPSHOT and IS50_DATASET to run supplier_check integration replay"
    snap_path = Path(SNAPSHOT)
    if not snap_path.is_file():
        return f"IS50_NATIVE_SNAPSHOT is not a file: {SNAPSHOT}"
    required = (*CSV_FILES, "suppliers.csv")
    absent = [name for name in required if not (Path(DATASET) / name).is_file()]
    if absent:
        return f"IS50_DATASET lacks {', '.join(absent)}"
    return ""


_SKIP = _skip_reason()


@unittest.skipIf(bool(_SKIP), _SKIP)
class MondaySupplierBindingIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.snapshot = json.loads(Path(SNAPSHOT).read_text(encoding="utf-8"))
        if snapshot_identity(cls.snapshot) != CANONICAL_SNAPSHOT_SHA:
            raise unittest.SkipTest("supplier check binds only to the canonical snapshot")
        cls.supplier_names = read_supplier_names(Path(DATASET) / "suppliers.csv")
        cls.client = CsvReplayClient(DATASET)
        cls.inputs = read_monday_inputs(
            cls.client,
            WAREHOUSE,
            cls.snapshot["as_of"],
            supplier_names=cls.supplier_names,
        )
        cls.inbound = cls.inputs["inbound"]
        cls.forecast = build_monday(cls.snapshot, **cls.inputs)
        cls.digest = binding(cls.forecast, cls.inbound)
        cls.detail = build(cls.snapshot, cls.forecast, cls.inbound, cls.digest)

    def _rebuild_with_inbound(self, inbound_override):
        inputs = {**self.inputs, "inbound": inbound_override}
        forecast = build_monday(self.snapshot, **inputs)
        digest = binding(forecast, inbound_override)
        return forecast, build(self.snapshot, forecast, inbound_override, digest)

    def test_replayed_binding_emits_exact_supplier_check(self):
        self.assertEqual(len(self.inbound), 93)
        self.assertIn("SUP-0003", self.supplier_names)
        self.assertTrue(all(row["supplier_name"] == self.supplier_names["SUP-0003"]
                            for row in self.inbound if row["supplier_id"] == "SUP-0003"))
        self.assertIn("supplier_check", self.detail)
        self.assertEqual(self.detail["supplier_check"], EXPECTED_SUPPLIER_CHECK)
        self.assertEqual(
            supplier_check(self.snapshot, self.forecast, self.inbound),
            EXPECTED_SUPPLIER_CHECK,
        )

    def test_display_supplier_name_change_preserves_supplier_check(self):
        renamed = copy.deepcopy(self.inbound)
        renamed[0]["supplier_name"] = "Display Alias Only"
        renamed[1].pop("supplier_name", None)
        forecast, detail = self._rebuild_with_inbound(renamed)
        self.assertEqual(detail.get("supplier_check"), EXPECTED_SUPPLIER_CHECK)
        self.assertEqual(
            supplier_check(self.snapshot, forecast, renamed),
            EXPECTED_SUPPLIER_CHECK,
        )

    def test_eta_variation_omits_supplier_check(self):
        mutated = copy.deepcopy(self.inbound)
        line = next(row for row in mutated
                    if row["shipment_line_id"] == EXPECTED_SUPPLIER_CHECK["lines"][0]["line_id"])
        self.assertEqual(line["eta"], "2026-12-13")
        line["eta"] = "2026-12-14"
        forecast, detail = self._rebuild_with_inbound(mutated)
        # An unchanged aggregate is not evidence that the same counterfactual still applies.
        self.assertEqual(forecast["waterfall"]["net_on_time"], 366)
        self.assertIsNone(supplier_check(self.snapshot, forecast, mutated))
        self.assertNotIn("supplier_check", detail)

    def test_line_id_variation_omits_supplier_check(self):
        mutated = copy.deepcopy(self.inbound)
        mutated[0]["shipment_line_id"] = mutated[0]["shipment_line_id"] + "-alt"
        forecast, detail = self._rebuild_with_inbound(mutated)
        self.assertIsNone(supplier_check(self.snapshot, forecast, mutated))
        self.assertNotIn("supplier_check", detail)

    def test_quantity_variation_omits_supplier_check(self):
        mutated = copy.deepcopy(self.inbound)
        mutated[0]["quantity"] = int(mutated[0]["quantity"]) + 1
        forecast, detail = self._rebuild_with_inbound(mutated)
        self.assertIsNone(supplier_check(self.snapshot, forecast, mutated))
        self.assertNotIn("supplier_check", detail)

    def test_invalid_status_and_warehouse_omit_supplier_check(self):
        bad_status = copy.deepcopy(self.inbound)
        bad_status[0]["status"] = "Delivered"
        forecast_s, detail_s = self._rebuild_with_inbound(bad_status)
        self.assertIsNone(supplier_check(self.snapshot, forecast_s, bad_status))
        self.assertNotIn("supplier_check", detail_s)

        bad_wh = copy.deepcopy(self.inbound)
        bad_wh[0]["warehouse_id"] = "LOC-WARE-999"
        forecast_w, detail_w = self._rebuild_with_inbound(bad_wh)
        self.assertIsNone(supplier_check(self.snapshot, forecast_w, bad_wh))
        self.assertNotIn("supplier_check", detail_w)

    def test_extra_field_and_wrong_binding_are_rejected(self):
        extra = copy.deepcopy(self.inbound)
        extra[0]["unexpected_field"] = "x"
        self.assertIsNone(supplier_check(self.snapshot, self.forecast, extra))

        with self.assertRaises(ValueError):
            build(self.snapshot, self.forecast, self.inbound, "0" * 64)


if __name__ == "__main__":
    unittest.main()
