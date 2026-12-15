"""Portable unit and CLI tests for tools.verify_mixed_receipt (no host-specific paths)."""
from __future__ import annotations

import copy
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from rushproof.baseline import allocate
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.oracle import score_plan
from rushproof.recovery import residual_snapshot
from tools.build_judge_promise_receipt import canonical_digest
from tools import verify_mixed_receipt as mod


def _write_csv(path: Path, header: list[str], rows: list[list[object]]) -> None:
    lines = [",".join(header)] + [",".join(str(x) for x in r) for r in rows]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _build_fixture(tmp: Path) -> dict:
    """Build a self-consistent minimal native SCO snapshot, CSV dataset, paired reference, and split receipt."""
    target_id = "50e1fd5c-cc22-4c90-be89-cb95d2ae6820"
    prot_id = "11111111-1111-4111-8111-111111111111"
    removed_id = "22222222-2222-4222-8222-222222222222"
    added_id = "33333333-3333-4333-8333-333333333333"
    # Build 128 filler common orders + prot_id + target_id = 130 common orders, + removed_id = 131 paired orders.
    common_fillers = [f"00000000-0000-4000-8000-{i:012d}" for i in range(1, 129)]

    dataset = tmp / "dataset"
    dataset.mkdir()
    _write_csv(
        dataset / "products.csv",
        ["ID", "Name", "Type", "Brand", "Category", "Family", "ImageUrl"],
        [
            ["PROD001", "Cookie Basket", "Product", "CrunchCo", "Gift Basket", "Cookies", ""],
            ["PROD002", "Mint Basket", "Product", "CrunchCo", "Gift Basket", "Candy", ""],
            ["PROD004", "Ginger Basket", "Product", "CrunchCo", "Gift Basket", "Cookies", ""],
        ],
    )
    _write_csv(
        dataset / "BOM.csv",
        ["bomid", "ProductId", "ItemId", "Parent Item Id", "Quantity", "Unit of Measure", "Is Alternate", "SubstituteFor"],
        [
            ["B1", "PROD001", "PART001", "", 1, "EACH", "NO", ""],
            ["B2", "PROD002", "PART002", "", 1, "EACH", "NO", ""],
            ["B3", "PROD004", "PART001", "", 1, "EACH", "NO", ""],
            ["B4", "PROD004", "PART002", "", 1, "EACH", "NO", ""],
        ],
    )
    _write_csv(dataset / "customers.csv", ["ID", "Name"], [["CUST001", "Alpha"], ["CUST007", "Lakeview"]])

    sales_orders = [
        [prot_id, "CUST001", "Open", "Sales", "2026-12-07", "LOC", "10", "USD", "2026-12-15", "2026-12-16", "2026-12-15", "2026-12-16"],
        [target_id, "CUST001", "Open", "Sales", "2026-12-07", "LOC", "10", "USD", "2026-12-22", "2026-12-23", "2026-12-22", "2026-12-23"],
        [removed_id, "CUST007", "Open", "Sales", "2026-12-07", "LOC", "10", "USD", "2026-12-22", "2026-12-23", "2026-12-22", "2026-12-23"],
        [added_id, "CUST007", "Open", "Sales", "2026-12-07", "LOC", "10", "USD", "2026-12-20", "2026-12-21", "2026-12-20", "2026-12-21"],
    ]
    sales_lines = [
        [f"{prot_id}-10", prot_id, 10, "PROD002", 1, "Each", "Active", "10", "USD"],
        [f"{target_id}-10", target_id, 10, "PROD001", 1, "Each", "Active", "10", "USD"],
        [f"{removed_id}-10", removed_id, 10, "PROD001", 1, "Each", "Active", "10", "USD"],
        [f"{added_id}-10", added_id, 10, "PROD004", 1, "Each", "Active", "10", "USD"],
    ]
    snap_orders = [
        {"id": prot_id, "ship_by": "2026-12-15", "demand": {"PART002": 1}},
        {"id": target_id, "ship_by": "2026-12-22", "demand": {"PART001": 1}},
        {"id": removed_id, "ship_by": "2026-12-22", "demand": {"PART001": 1}},
        {"id": added_id, "ship_by": "2026-12-20", "demand": {"PART001": 1, "PART002": 1}},
    ]
    for idx, fid in enumerate(common_fillers):
        sales_orders.append([fid, "CUST001", "Open", "Sales", "2026-12-07", "LOC", "10", "USD", "2026-12-18", "2026-12-19", "2026-12-18", "2026-12-19"])
        if idx == 0:
            sales_lines.append([f"{fid}-10", fid, 10, "PROD001", 1, "Each", "Active", "10", "USD"])
            snap_orders.append({"id": fid, "ship_by": "2026-12-18", "demand": {"PART001": 1}})
        else:
            sales_lines.append([f"{fid}-10", fid, 10, "PROD002", 1, "Each", "Active", "10", "USD"])
            snap_orders.append({"id": fid, "ship_by": "2026-12-18", "demand": {"PART002": 1}})

    _write_csv(
        dataset / "salesOrders.csv",
        ["ID", "CustomerId", "Status", "Type", "PlacedDate", "ShipTo", "OrderValue", "ValueCurrency", "RequestShipDate", "RequestedDeliveryDate", "CommittedShipDate", "CommittedDeliveryDate"],
        sales_orders,
    )
    _write_csv(
        dataset / "salesOrderLines.csv",
        ["ID", "OrderId", "lineNumber", "ProductId", "Quantity", "UoM", "Status", "Value", "Currency"],
        sales_lines,
    )

    # Native stock: plenty of PART002 (200 units, two lots so native swap is possible), 0 PART001.
    snapshot = {
        "as_of": "2026-12-11",
        "risk_through": "2027-01-31",
        "min_shelf_life_days": 21,
        "source": {
            "mode": "sco_native",
            "sco_connected": True,
            "include_confirmed_future_lots": False,
            "endpoint": "http://localhost:52773/api/scbi",
            "namespace": "SC",
            "warehouse_filter": "LOC-WARE-001",
            "min_shelf_life_days": 21,
            "native_lot_storage_dates": True,
        },
        "lots": [
            {"id": "native-p2-a", "sku": "PART002", "quantity": 150, "available_on": "2026-12-11", "expires_on": "2027-02-01"},
            {"id": "native-p2-b", "sku": "PART002", "quantity": 50, "available_on": "2026-12-11", "expires_on": "2027-02-02"},
        ],
        "orders": snap_orders,
    }
    snap_path = tmp / "snapshot.json"
    snap_path.write_text(json.dumps(snapshot), encoding="utf-8")

    single_arrival_id = f"hypothetical:{target_id}:full_quantity"
    paired_allocs = [
        {"order_id": prot_id, "lot_id": "native-p2-a", "quantity": 1},
        {"order_id": target_id, "lot_id": single_arrival_id, "quantity": 1},
        {"order_id": removed_id, "lot_id": single_arrival_id, "quantity": 1},
        {"order_id": common_fillers[0], "lot_id": single_arrival_id, "quantity": 1},
        *[{"order_id": fid, "lot_id": "native-p2-a", "quantity": 1} for fid in common_fillers[1:]],
    ]
    baseline = {
        "protected_order_ids": [prot_id],
        "snapshot_sha256": "synthetic-snap-sha",
    }
    paired = {
        "case_id": target_id,
        "snapshot_sha256": "synthetic-snap-sha",
        "policy": {"id": "strict", "minimum_days": 21, "accept_day_21": False},
        "receipt": {"id": single_arrival_id, "sku": "PART001", "quantity": 117, "available_on": "2026-12-11", "expires_on": "2027-01-13"},
        "alternative": {"allocations": paired_allocs},
    }

    # Build valid 68+9 split plan swapping removed_id -> added_id
    plan_lines = [
        {"order_id": prot_id, "lot_id": "native-p2-a", "quantity": 1},
        {"order_id": target_id, "lot_id": mod.LOT_LATE_ID, "quantity": 1},
        {"order_id": added_id, "lot_id": mod.LOT_EARLY_ID, "quantity": 1},
        {"order_id": added_id, "lot_id": "native-p2-a", "quantity": 1},
        {"order_id": common_fillers[0], "lot_id": mod.LOT_EARLY_ID, "quantity": 1},
        *[{"order_id": fid, "lot_id": "native-p2-a", "quantity": 1} for fid in common_fillers[1:]],
    ]
    scen_68_9 = {
        **snapshot,
        "lots": [
            *snapshot["lots"],
            {"id": mod.LOT_EARLY_ID, "sku": "PART001", "quantity": 68, "available_on": "2026-12-11", "expires_on": "2027-01-12"},
            {"id": mod.LOT_LATE_ID, "sku": "PART001", "quantity": 9, "available_on": "2026-12-11", "expires_on": "2027-01-13"},
        ],
    }
    initial = allocate(snapshot, priority_sku=PRIORITY_SKU)
    fixed_96 = [l for l in initial if l["order_id"] == prot_id]
    due = {o["id"]: o["ship_by"] for o in snapshot["orders"]}
    fefo_lines = fixed_96 + allocate(residual_snapshot(scen_68_9, fixed_96, set(due) - {prot_id}), priority_sku=PRIORITY_SKU)
    _, fefo_risk = score_plan(scen_68_9, fefo_lines)
    _, plan_risk = score_plan(scen_68_9, plan_lines)
    fefo_ids = {l["order_id"] for l in fefo_lines}
    # Ensure removed_id and added_id are both NOT in fefo_ids or both in? Wait: in this tiny fixture,
    # both removed_id and added_id are covered by FEFO, so let's add a second PART002 demand?
    # Actually: paired_ids & fefo_ids vs plan_ids & fefo_ids must be EQUAL, which requires neither removed_id nor added_id in fefo_ids!
    # Easy: make added_id and removed_id also need PART003 where native PART003=0? No, then plan couldn't cover them!
    # In real data, FEFO covers 126 orders out of 131 (neither cb2a2da5 nor e0bd01df is in FEFO because earlier orders took PART001/PART004).
    # We can ensure neither removed_id nor added_id is in FEFO by adding an earlier-date order (2026-12-12) needing all 150+50? Even simpler:
    # make removed_id and added_id ship_by 2026-12-22 and 2026-12-20, and add 1 earlier order (2026-12-12) needing 71 PART002 so FEFO takes it and runs out of PART002 before Dec 20?
    # Better: just give native-p2-a = 130 units (exact for prot + 128 fillers + added_id) and native-p2-b = 0, wait: then FEFO picks prot + 128 fillers + added_id (since added_id is Dec 20 < Dec 22).
    # To make BOTH removed_id and added_id outside FEFO, add an order extra_fefo (ship_by 2026-12-14, demand PART001: 77) -> FEFO takes extra_fefo and exhausts PART001, so neither target, removed, nor added is in FEFO!
    extra_fefo = "44444444-4444-4444-8444-444444444444"
    sales_orders.append([extra_fefo, "CUST001", "Open", "Sales", "2026-12-07", "LOC", "10", "USD", "2026-12-14", "2026-12-15", "2026-12-14", "2026-12-15"])
    sales_lines.append([f"{extra_fefo}-10", extra_fefo, 10, "PROD001", 77, "Each", "Active", "10", "USD"])
    snap_orders.append({"id": extra_fefo, "ship_by": "2026-12-14", "demand": {"PART001": 77}})
    _write_csv(
        dataset / "salesOrders.csv",
        ["ID", "CustomerId", "Status", "Type", "PlacedDate", "ShipTo", "OrderValue", "ValueCurrency", "RequestShipDate", "RequestedDeliveryDate", "CommittedShipDate", "CommittedDeliveryDate"],
        sales_orders,
    )
    _write_csv(
        dataset / "salesOrderLines.csv",
        ["ID", "OrderId", "lineNumber", "ProductId", "Quantity", "UoM", "Status", "Value", "Currency"],
        sales_lines,
    )
    _write_csv(
        dataset / "supplyShipments.csv",
        ["ID", "SupplierId", "Status", "CarrierID", "OriginId", "DestinationId", "ShipDate", "ETA", "DeliveryDate", "RequestedDeliveryDate", "CommittedDeliveryDate", "TransportMode", "LatestCoordinate"],
        [[mod.SHIPMENT_ID, "SUP-0005", "Shipped", "CAR003", "SUP-0005", "LOC-WARE-001", "2026-12-07 09:00:00", "2026-12-11 09:00:00", "", "2026-12-14 09:00:00", "2026-12-13 09:00:00", "", ""]],
    )
    _write_csv(
        dataset / "supplyShipmentLines.csv",
        ["ID", "ShipmentId", "lineNumber", "OrderLineId", "OrderId", "OrderLineNumber", "ProductId", "Quantity", "UoM"],
        [[f"{mod.SHIPMENT_ID}-10", mod.SHIPMENT_ID, 10, "PO-10", "PO", 10, "PART001", 117, "Each"]],
    )
    snap_path.write_text(json.dumps(snapshot), encoding="utf-8")

    # Recompute FEFO with extra_fefo present
    scen_68_9 = {
        **snapshot,
        "lots": [
            *snapshot["lots"],
            {"id": mod.LOT_EARLY_ID, "sku": "PART001", "quantity": 68, "available_on": "2026-12-11", "expires_on": "2027-01-12"},
            {"id": mod.LOT_LATE_ID, "sku": "PART001", "quantity": 9, "available_on": "2026-12-11", "expires_on": "2027-01-13"},
        ],
    }
    due = {o["id"]: o["ship_by"] for o in snapshot["orders"]}
    initial = allocate(snapshot, priority_sku=PRIORITY_SKU)
    fixed_96 = [l for l in initial if l["order_id"] == prot_id]
    fefo_lines = fixed_96 + allocate(residual_snapshot(scen_68_9, fixed_96, set(due) - {prot_id}), priority_sku=PRIORITY_SKU)
    _, fefo_risk = score_plan(scen_68_9, fefo_lines)
    _, plan_risk = score_plan(scen_68_9, plan_lines)
    fefo_ids = {l["order_id"] for l in fefo_lines}
    assert removed_id not in fefo_ids and added_id not in fefo_ids

    receipt = {
        "original": "000",
        "trial": mod.portable_trial_digest(scen_68_9),
        "plan": plan_lines,
        "lot_consumption": {mod.LOT_EARLY_ID: 2, mod.LOT_LATE_ID: 1},
        "added_products": {"PROD004": 1},
        "removed_products": {"PROD001": 1},
        "customer_basket_change": {"CUST001": 0, "CUST007": 0},
        "summary": {
            "added": {"id": added_id, "date": "2026-12-20", "customer": "CUST007", "baskets": 1, "units": 1},
            "removed": {"id": removed_id, "date": "2026-12-22", "customer": "CUST007", "baskets": 1, "units": 1},
            "baskets": 131,
            "risk": plan_risk,
            "delta_risk": plan_risk - fefo_risk,
            "kept": len({l["order_id"] for l in plan_lines} & fefo_ids),
            "lost": [],
            "restored": [],
            "target": True,
            "hash": canonical_digest(plan_lines),
        },
    }
    rec_path = tmp / "receipt.json"
    rec_path.write_text(json.dumps(receipt), encoding="utf-8")
    return {
        "snap_path": snap_path,
        "snapshot": snapshot,
        "scen_68_9": scen_68_9,
        "dataset": dataset,
        "rec_path": rec_path,
        "receipt": receipt,
        "baseline": baseline,
        "paired": paired,
        "target_id": target_id,
        "single_arrival_id": single_arrival_id,
        "common_fillers": common_fillers,
    }


class TestVerifyMixedReceipt(unittest.TestCase):
    def _run_cli(
        self,
        fx: dict,
        rec_path: Path,
        dataset_path: Path | None = None,
        snap_path: Path | None = None,
    ) -> tuple[int, str, str]:
        out = io.StringIO()
        err = io.StringIO()
        with (
            patch.object(mod, "load_references", return_value=(fx["baseline"], fx["paired"])),
            patch.object(mod, "verify_export", return_value={"orders": 131}),
            patch.object(mod, "EXPECTED_NATIVE_SOURCE_SHA256", mod.portable_source_digest(fx["snapshot"])),
            patch("sys.stdout", out),
            patch("sys.stderr", err),
        ):
            code = mod.main(
                [
                    "--snapshot", str(snap_path or fx["snap_path"]),
                    "--dataset", str(dataset_path or fx["dataset"]),
                    "--receipt", str(rec_path),
                ]
            )
        return code, out.getvalue(), err.getvalue()

    def test_positive_path_verifies_and_emits_explicit_simulation_labels(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            fx = _build_fixture(Path(tmp_str))
            code, stdout, stderr = self._run_cli(fx, fx["rec_path"])
            self.assertEqual(code, 0, stderr)
            self.assertEqual(stderr, "")
            data = json.loads(stdout)
            self.assertTrue(data["verified"])
            self.assertEqual(data["mode"], "simulation")
            self.assertFalse(data["physical_expiry_confirmed"])
            self.assertFalse(data["release_allowed"])
            self.assertFalse(data["dispatch_authorized"])
            self.assertFalse(data["global_optimum_claimed"])
            self.assertTrue(data["swap"]["same_customer"])
            self.assertTrue(data["swap"]["product_mix_changed"])
            self.assertEqual(data["common_orders_unchanged"], 130)

    def test_refuses_contradictory_extra_top_level_field(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            bad = copy.deepcopy(fx["receipt"])
            bad["release_allowed"] = True
            p = tmp / "bad.json"
            p.write_text(json.dumps(bad), encoding="utf-8")
            code, stdout, stderr = self._run_cli(fx, p)
            self.assertNotEqual(code, 0)
            self.assertEqual(stdout, "")
            self.assertIn("error:", stderr)
            self.assertNotIn("Traceback", stderr)

    def test_refuses_merged_single_arrival_lot_id(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            bad = copy.deepcopy(fx["receipt"])
            for line in bad["plan"]:
                if line["lot_id"] == mod.LOT_LATE_ID:
                    line["lot_id"] = fx["single_arrival_id"]
            bad["summary"]["hash"] = canonical_digest(bad["plan"])
            p = tmp / "merged.json"
            p.write_text(json.dumps(bad), encoding="utf-8")
            code, stdout, stderr = self._run_cli(fx, p)
            self.assertNotEqual(code, 0)
            self.assertEqual(stdout, "")
            self.assertIn("disallowed or merged", stderr)

    def test_refuses_invalid_lot_swap_on_dec22_target(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            bad = copy.deepcopy(fx["receipt"])
            # Assign Jan 12 lot to Dec 22 target -> violates strict > 21 days!
            for line in bad["plan"]:
                if line["order_id"] == fx["target_id"]:
                    line["lot_id"] = mod.LOT_EARLY_ID
            bad["lot_consumption"] = {mod.LOT_EARLY_ID: 3, mod.LOT_LATE_ID: 0}
            bad["summary"]["hash"] = canonical_digest(bad["plan"])
            p = tmp / "bad_lot.json"
            p.write_text(json.dumps(bad), encoding="utf-8")
            code, stdout, stderr = self._run_cli(fx, p)
            self.assertNotEqual(code, 0)
            self.assertEqual(stdout, "")
            self.assertIn("oracle verification", stderr)

    def test_refuses_altered_order_id_or_tampered_products(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            bad = copy.deepcopy(fx["receipt"])
            bad["added_products"] = {"PROD001": 1}
            p = tmp / "bad_prod.json"
            p.write_text(json.dumps(bad), encoding="utf-8")
            code, stdout, stderr = self._run_cli(fx, p)
            self.assertNotEqual(code, 0)
            self.assertEqual(stdout, "")
            self.assertIn("added_products", stderr)

    def test_refuses_mutated_common_order_native_lot(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            bad = copy.deepcopy(fx["receipt"])
            filler = fx["common_fillers"][1]
            for line in bad["plan"]:
                if line["order_id"] == filler:
                    line["lot_id"] = "native-p2-b"
            bad["summary"]["hash"] = canonical_digest(bad["plan"])
            p = tmp / "mutated_common.json"
            p.write_text(json.dumps(bad), encoding="utf-8")
            code, stdout, stderr = self._run_cli(fx, p)
            self.assertNotEqual(code, 0)
            self.assertEqual(stdout, "")
            self.assertIn("Common order", stderr)

    def test_refuses_split_equivalent_swap_on_earlier_common_order(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            bad = copy.deepcopy(fx["receipt"])
            filler0 = fx["common_fillers"][0]
            for line in bad["plan"]:
                if line["order_id"] == filler0 and line["lot_id"] == mod.LOT_EARLY_ID:
                    line["lot_id"] = mod.LOT_LATE_ID
            bad["lot_consumption"] = {mod.LOT_EARLY_ID: 1, mod.LOT_LATE_ID: 2}
            bad["summary"]["hash"] = canonical_digest(bad["plan"])
            p = tmp / "split_equiv.json"
            p.write_text(json.dumps(bad), encoding="utf-8")
            code, stdout, stderr = self._run_cli(fx, p)
            self.assertNotEqual(code, 0)
            self.assertEqual(stdout, "")
            self.assertIn("date-partitioned arrival lot", stderr)

    def test_refuses_other_trial_digest(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            for label, bad_trial in [
                ("arbitrary", "1" * 64),
                ("legacy_non_portable", canonical_digest(fx["scen_68_9"])),
            ]:
                with self.subTest(case=label):
                    bad = copy.deepcopy(fx["receipt"])
                    bad["trial"] = bad_trial
                    p = tmp / f"trial_{label}.json"
                    p.write_text(json.dumps(bad), encoding="utf-8")
                    code, stdout, stderr = self._run_cli(fx, p)
                    self.assertEqual((code, stdout), (2, ""))
                    self.assertIn("trial digest", stderr)

    def test_portable_trial_accepts_endpoint_and_namespace_changes_without_mutation(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            base_code, base_out, base_err = self._run_cli(fx, fx["rec_path"])
            self.assertEqual((base_code, base_err), (0, ""))

            scen_before = copy.deepcopy(fx["scen_68_9"])
            _ = mod.portable_trial_digest(fx["scen_68_9"])
            self.assertEqual(fx["scen_68_9"], scen_before)

            for label, overrides in [
                ("endpoint", {"endpoint": "http://iris-ubuntu:52773/api/scbi"}),
                ("namespace", {"namespace": "HOLIDAY_SCO"}),
                ("both", {"endpoint": "http://127.0.0.1:52773/api/scbi", "namespace": "ALT_SC"}),
            ]:
                with self.subTest(case=label):
                    alt_snap = copy.deepcopy(fx["snapshot"])
                    alt_snap["source"].update(overrides)
                    alt_path = tmp / f"snap_{label}.json"
                    alt_path.write_text(json.dumps(alt_snap), encoding="utf-8")
                    code, stdout, stderr = self._run_cli(fx, fx["rec_path"], snap_path=alt_path)
                    self.assertEqual((code, stderr), (0, ""))
                    self.assertEqual(json.loads(stdout), json.loads(base_out))

    def test_portable_trial_refuses_other_source_mutations(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            mutations = [
                ("warehouse", lambda s: s["source"].__setitem__("warehouse_filter", "LOC-WARE-999")),
                ("shelf_days", lambda s: s["source"].__setitem__("min_shelf_life_days", 14)),
                ("native_lot_storage_dates", lambda s: s["source"].__setitem__("native_lot_storage_dates", False)),
                ("future_lots", lambda s: s["source"].__setitem__("include_confirmed_future_lots", True)),
                ("offline", lambda s: s["source"].__setitem__("sco_connected", False)),
                ("non_native", lambda s: s["source"].__setitem__("mode", "synthetic")),
                ("no_source", lambda s: s.pop("source")),
            ]
            for label, mutate in mutations:
                with self.subTest(case=label):
                    alt_snap = copy.deepcopy(fx["snapshot"])
                    mutate(alt_snap)
                    alt_path = tmp / f"bad_snap_{label}.json"
                    alt_path.write_text(json.dumps(alt_snap), encoding="utf-8")
                    code, stdout, stderr = self._run_cli(fx, fx["rec_path"], snap_path=alt_path)
                    self.assertEqual((code, stdout), (2, ""))
                    self.assertIn("error:", stderr)
                    self.assertNotIn("Traceback", stderr)

    def test_refuses_mutated_warehouse_filter_even_with_recalculated_trial(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            alt_snap = copy.deepcopy(fx["snapshot"])
            alt_snap["source"]["warehouse_filter"] = "OTHER"
            alt_snap_path = tmp / "snap_other_wh.json"
            alt_snap_path.write_text(json.dumps(alt_snap), encoding="utf-8")

            alt_scen = copy.deepcopy(fx["scen_68_9"])
            alt_scen["source"]["warehouse_filter"] = "OTHER"
            alt_rec = copy.deepcopy(fx["receipt"])
            alt_rec["trial"] = mod.portable_trial_digest(alt_scen)
            alt_rec_path = tmp / "rec_other_wh.json"
            alt_rec_path.write_text(json.dumps(alt_rec), encoding="utf-8")

            code, stdout, stderr = self._run_cli(fx, alt_rec_path, snap_path=alt_snap_path)
            self.assertEqual((code, stdout), (2, ""))
            self.assertIn("source metadata", stderr)
            self.assertNotIn("Traceback", stderr)

    def test_refuses_boolean_and_float_json_types(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            for name, mut in [
                ("boolean_basket", lambda d: d["added_products"].__setitem__("PROD004", True)),
                ("false_balanced", lambda d: d["customer_basket_change"].__setitem__("CUST007", False)),
                ("numeric_float", lambda d: d["lot_consumption"].__setitem__(mod.LOT_EARLY_ID, 2.0)),
            ]:
                bad = copy.deepcopy(fx["receipt"])
                mut(bad)
                p = tmp / f"{name}.json"
                p.write_text(json.dumps(bad), encoding="utf-8")
                code, stdout, stderr = self._run_cli(fx, p)
                self.assertNotEqual(code, 0, name)
                self.assertEqual(stdout, "", name)
                self.assertIn("error:", stderr, name)

    def test_refuses_stale_csv_ship_date_and_announced_shipment(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            for fname, old, new in [
                ("salesOrders.csv", ",2026-12-22,2026-12-23\n", ",2026-12-18,2026-12-23\n"),
                ("supplyShipments.csv", ",Shipped,", ",Delivered,"),
                ("supplyShipmentLines.csv", ",PART001,117,", ",PART001,1,"),
            ]:
                csv_path = fx["dataset"] / fname
                original = csv_path.read_text(encoding="utf-8")
                csv_path.write_text(original.replace(old, new, 1), encoding="utf-8")
                code, stdout, stderr = self._run_cli(fx, fx["rec_path"])
                csv_path.write_text(original, encoding="utf-8")
                self.assertNotEqual(code, 0, fname)
                self.assertEqual(stdout, "", fname)
                self.assertIn("error:", stderr, fname)

    def test_invalid_eta_units_quantity_and_csv_shape(self):
        changes = [
            ("supplyShipments.csv", "2026-12-11 09:00:00", "2026-12-11BAD"),
            ("supplyShipmentLines.csv", "117,Each", "117,Case"),
            ("supplyShipmentLines.csv", "117,Each", f"118,Each\nextra,{mod.SHIPMENT_ID},20,X,X,20,PART001,-1,Each"),
            ("salesOrderLines.csv", ",Quantity,", ",Other,"),
            ("customers.csv", "CUST007,", "UNKNOWN,"),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            fx = _build_fixture(Path(tmp))
            for name, before, after in changes:
                with self.subTest(file=name, changed=after):
                    path = fx["dataset"] / name
                    saved = path.read_text(encoding="utf-8")
                    self.assertIn(before, saved)
                    try:
                        path.write_text(saved.replace(before, after, 1), encoding="utf-8")
                        code, stdout, stderr = self._run_cli(fx, fx["rec_path"])
                        self.assertEqual((code, stdout), (2, ""))
                        self.assertIn("error:", stderr)
                        self.assertNotIn("Traceback", stderr)
                    finally:
                        path.write_text(saved, encoding="utf-8")

    def test_refuses_missing_dataset_csv_cleanly(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            fx = _build_fixture(tmp)
            empty_ds = tmp / "empty_ds"
            empty_ds.mkdir()
            code, stdout, stderr = self._run_cli(fx, fx["rec_path"], dataset_path=empty_ds)
            self.assertNotEqual(code, 0)
            self.assertEqual(stdout, "")
            self.assertIn("missing required CSV", stderr)


if __name__ == "__main__":
    unittest.main()
