"""Portable unittest contract suite for carrier priority in build_workqueue and serve_triage (IS50-CAMINHO-1759).

Designed to be installed in tests/test_carrier_coverage.py. Standard library only.
No hardcoded local paths, no open ports, no network, no mutation of inputs.

Covers:
  - scripts.build_workqueue.carrier_rows(client, as_of, names, supplier_names_path):
      * delegates to dispatch_carriers.checked_carriers(..., supplier_names_path.parent)
      * returns None when supplier_names_path is None or on ValueError/OSError/RuntimeError/SubprocessError
      * no caching across calls; build() signature unchanged
  - scripts.serve_triage.with_carrier_priority(view, workqueue):
      * always returns a shallow copy without mutating view and strips any pre-existing carrier_priority on failure
      * omits carrier_priority on legacy workqueue, wrong as_of, wrong snapshot sha256, wrong carrier_rows digest,
        release_allowed not False, or unmatched SKU; no caching across calls
      * positive verification via optional IS50_CARRIERS env var pointing to verified carriers.json
        (sha256 19925f8b2f973ecc28352f85989a2fca2f1f4bd4c1d294c10a86ff149cf51acc).
"""
from __future__ import annotations

import copy
import inspect
import json
import os
import subprocess
import unittest
from pathlib import Path
from unittest import mock

from rushproof.triage import json_sha256
from scripts import build_workqueue as BW
from scripts import serve_triage as ST

EXPECTED_AS_OF = "2026-12-11"
EXPECTED_SNAPSHOT_SHA = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734"
EXPECTED_CARRIERS_SHA = "19925f8b2f973ecc28352f85989a2fca2f1f4bd4c1d294c10a86ff149cf51acc"
EXPECTED_SCOPE = "overdue_eta_and_purchase_due"
EXPECTED_PRIORITY_KEYS = frozenset({"scope", "as_of", "sku", "rows"})


def _make_view(sku: str = "PART003", *, as_of: str = EXPECTED_AS_OF, release_allowed: object = False, stale: bool = False) -> dict:
    view: dict = {
        "as_of": as_of,
        "case": {
            "order_id": "test-order-1",
            "sku": sku,
            "release_allowed": release_allowed,
        },
        "existing_field": "keep",
    }
    if stale:
        view["carrier_priority"] = {"scope": "stale", "sku": sku, "rows": []}
    return view


def _make_workqueue(carrier_rows: object, *, as_of: str = EXPECTED_AS_OF, snap_sha: str = EXPECTED_SNAPSHOT_SHA) -> dict:
    wq: dict = {
        "queue": {
            "snapshot": {
                "as_of": as_of,
                "sha256": snap_sha,
            }
        }
    }
    if carrier_rows is not None:
        wq["carrier_rows"] = carrier_rows
    return wq


class TestBuildWorkqueueCarrierRows(unittest.TestCase):
    """Contract tests for scripts.build_workqueue.carrier_rows."""

    def test_build_signature_unchanged(self) -> None:
        self.assertEqual(
            list(inspect.signature(BW.build).parameters),
            ["report", "client", "supplier_names", "snapshot", "guarded_capacity"],
        )

    def test_delegates_to_checked_carriers_with_parent_dir_and_no_cache(self) -> None:
        client = object()
        names = {"SUP-1": "Supplier One"}
        sup_path = Path("dataset_dir") / "suppliers.csv"
        first = [{"sku": "PART004", "carrier_id": "CAR002", "carrier_name": "FedEx", "units": 390, "shipments": ["S1"], "source": "official_csv"}]
        second = [{"sku": "PART003", "carrier_id": "CAR003", "carrier_name": "DHL", "units": 840, "shipments": ["S2"], "source": "official_csv"}]

        with mock.patch.object(BW.dispatch_carriers, "checked_carriers", side_effect=[first, second]) as mock_cc:
            r1 = BW.carrier_rows(client, EXPECTED_AS_OF, names, sup_path)
            r2 = BW.carrier_rows(client, EXPECTED_AS_OF, names, sup_path)

        self.assertEqual(r1, first)
        self.assertEqual(r2, second)
        self.assertEqual(mock_cc.call_count, 2)
        mock_cc.assert_called_with(client, BW.WAREHOUSE, EXPECTED_AS_OF, names, sup_path.parent)

    def test_returns_none_without_path_without_calling_checked_carriers(self) -> None:
        with mock.patch.object(BW.dispatch_carriers, "checked_carriers") as mock_cc:
            self.assertIsNone(BW.carrier_rows(object(), EXPECTED_AS_OF, {}, None))
        mock_cc.assert_not_called()

    def test_returns_none_on_allowed_errors(self) -> None:
        sup_path = Path("dataset_dir") / "suppliers.csv"
        errors = (
            ValueError("bad digest"),
            OSError("missing file"),
            RuntimeError("query error"),
            subprocess.CalledProcessError(1, ["iris"]),
        )
        for err in errors:
            with self.subTest(error=type(err).__name__):
                with mock.patch.object(BW.dispatch_carriers, "checked_carriers", side_effect=err):
                    self.assertIsNone(BW.carrier_rows(object(), EXPECTED_AS_OF, {}, sup_path))


class TestServeTriageWithCarrierPriority(unittest.TestCase):
    """Contract tests for scripts.serve_triage.with_carrier_priority."""

    def test_omits_on_legacy_or_mismatched_inputs_strips_stale_and_never_mutates(self) -> None:
        fake_rows = [{"sku": "PART003", "carrier_id": "CAR003", "carrier_name": "DHL", "units": 840, "shipments": ["S1"], "source": "official_csv"}]
        cases = [
            ("none_workqueue", _make_view(stale=True), None),
            ("legacy_no_carrier_rows", _make_view(stale=True), _make_workqueue(None)),
            ("tampered_carrier_rows_digest", _make_view(stale=True), _make_workqueue(fake_rows)),
            ("wrong_view_as_of", _make_view(as_of="2026-12-10", stale=True), _make_workqueue(fake_rows)),
            ("wrong_queue_as_of", _make_view(stale=True), _make_workqueue(fake_rows, as_of="2026-12-10")),
            ("wrong_snapshot_sha", _make_view(stale=True), _make_workqueue(fake_rows, snap_sha="0" * 64)),
            ("release_allowed_true", _make_view(release_allowed=True, stale=True), _make_workqueue(fake_rows)),
            ("release_allowed_none", _make_view(release_allowed=None, stale=True), _make_workqueue(fake_rows)),
        ]
        for label, view, wq in cases:
            with self.subTest(case=label):
                view_before = copy.deepcopy(view)
                wq_before = copy.deepcopy(wq)
                out = ST.with_carrier_priority(view, wq)
                self.assertIsNot(out, view)
                self.assertEqual(view, view_before, "view must not be mutated")
                self.assertEqual(wq, wq_before, "workqueue must not be mutated")
                self.assertNotIn("carrier_priority", out)
                self.assertEqual(out["existing_field"], "keep")

    def test_each_guard_with_otherwise_valid_rows(self) -> None:
        # Use a test-only pin so a digest mismatch cannot mask a broken scope check.
        rows = [{"sku": "PART003", "units": 1, "carrier_name": "Example"}]
        valid = _make_workqueue(rows)
        with mock.patch.object(ST, "CARRIER_ROWS_SHA256", json_sha256(rows)):
            good = ST.with_carrier_priority(_make_view(stale=True), valid)
            self.assertEqual(good["carrier_priority"]["rows"], rows)
            controls = [
                (_make_view(as_of="2026-12-12"), valid),
                (_make_view(), _make_workqueue(rows, as_of="2026-12-12")),
                (_make_view(), _make_workqueue(rows, snap_sha="0" * 64)),
                (_make_view(release_allowed=True), valid),
                (_make_view(release_allowed=0), valid),
                (_make_view("PART999"), valid),
                (_make_view(), _make_workqueue([dict(rows[0], units=2)])),
            ]
            for view, queue in controls:
                with self.subTest(view=view, queue=queue):
                    self.assertEqual(ST.with_carrier_priority(dict(view, carrier_priority=good["carrier_priority"]), queue), view)

    @unittest.skipUnless(os.environ.get("IS50_CARRIERS"), "set IS50_CARRIERS to verified carriers.json path")
    def test_positive_with_verified_carriers_json_and_no_cache(self) -> None:
        rows = json.loads(Path(os.environ["IS50_CARRIERS"]).read_text(encoding="utf-8"))
        self.assertEqual(json_sha256(rows), EXPECTED_CARRIERS_SHA)
        wq = _make_workqueue(rows)

        expected_by_sku = {
            "PART003": [("DHL", 840), ("FedEx", 500)],
            "PART004": [("FedEx", 390)],
            "PART016": [("DHL", 490), ("FedEx", 300)],
        }
        for sku, expected_pairs in expected_by_sku.items():
            with self.subTest(sku=sku):
                view = _make_view(sku=sku, stale=True)
                view_before = copy.deepcopy(view)
                out = ST.with_carrier_priority(view, wq)

                self.assertIsNot(out, view)
                self.assertEqual(view, view_before)
                self.assertIn("carrier_priority", out)
                cp = out["carrier_priority"]
                self.assertEqual(set(cp.keys()), EXPECTED_PRIORITY_KEYS)
                self.assertEqual(cp["scope"], EXPECTED_SCOPE)
                self.assertEqual(cp["as_of"], EXPECTED_AS_OF)
                self.assertEqual(cp["sku"], sku)
                self.assertEqual([(r["carrier_name"], r["units"]) for r in cp["rows"]], expected_pairs)
                # Order preserved exactly from carrier_rows
                self.assertEqual(cp["rows"], [r for r in rows if r["sku"] == sku])

        # Unmatched SKU must omit carrier_priority
        unmatched_out = ST.with_carrier_priority(_make_view(sku="PART999", stale=True), wq)
        self.assertNotIn("carrier_priority", unmatched_out)

        # No cache: immediately passing a legacy/tampered workqueue omits carrier_priority
        legacy_out = ST.with_carrier_priority(_make_view(sku="PART003", stale=True), _make_workqueue(None))
        self.assertNotIn("carrier_priority", legacy_out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
