"""Offline verifier for a two-lot split-expiry strict swap receipt against a native SCO snapshot and CSV dataset."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import csv
from datetime import datetime
import json
from pathlib import Path
import sys

from rushproof.baseline import allocate
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.oracle import check_plan, score_plan
from rushproof.recovery import residual_snapshot
from rushproof.recovery_verify import verify
from tools.build_judge_promise_receipt import (
    RECEIPT_LIMIT,
    ReceiptRefused,
    canonical_digest,
    load_native_snapshot,
    strict_json,
    verify_export,
)
from tools.verify_judge_risk_alternative import load_references

DEFAULT_ROOT = Path(__file__).resolve().parent.parent / "judge-demo"
SHIPMENT_ID = "a91f55ee-528e-43a5-9dfc-97b445ea05e6"
EXPECTED_SHIPMENT_STATUS = "Shipped"
EXPECTED_SHIPMENT_ETA_DATE = "2026-12-11"
EXPECTED_SHIPMENT_QTY = 117
LOT_EARLY_ID = "hypothetical:split:77:PART001:2027-01-12"
LOT_LATE_ID = "hypothetical:split:77:PART001:2027-01-13"
EXPECTED_EARLY_QTY = 68
EXPECTED_LATE_QTY = 9
EXPECTED_TOP_KEYS = frozenset(
    {
        "original",
        "trial",
        "plan",
        "lot_consumption",
        "added_products",
        "removed_products",
        "customer_basket_change",
        "summary",
    }
)
EXPECTED_SUMMARY_KEYS = frozenset(
    {"added", "removed", "baskets", "risk", "delta_risk", "kept", "lost", "restored", "target", "hash"}
)
EXPECTED_ORDER_REF_KEYS = frozenset({"id", "date", "customer", "baskets", "units"})
EXPECTED_LINE_KEYS = frozenset({"order_id", "lot_id", "quantity"})
PORTABLE_SOURCE_OMIT = frozenset({"endpoint", "namespace"})
# Pinned digest of the reference native SCO source metadata excluding only transport endpoint/namespace.
# Scope: guards non-transport source fields for this verifier only; does not authenticate the host or server.
EXPECTED_NATIVE_SOURCE_SHA256 = "c33cd2fd86c93831d97da92cd86b48d88d9060ed1334c194df2d3287c481f673"


def portable_source_digest(snapshot: dict) -> str:
    """Digest snapshot.source excluding only transport endpoint and namespace without mutating input."""
    source = snapshot.get("source")
    if not isinstance(source, dict):
        raise ReceiptRefused("Snapshot source metadata is missing or invalid.")
    normalized = {k: v for k, v in source.items() if k not in PORTABLE_SOURCE_OMIT}
    return canonical_digest(normalized)


def portable_trial_digest(scenario: dict) -> str:
    """Digest the constructed split-lot scenario excluding only host-specific source.endpoint and source.namespace."""
    normalized = dict(scenario)
    source = scenario.get("source")
    if isinstance(source, dict):
        normalized["source"] = {k: v for k, v in source.items() if k not in PORTABLE_SOURCE_OMIT}
    return canonical_digest(normalized)


def _read_receipt(path: Path) -> dict:
    try:
        with open(path, "rb") as stream:
            raw = stream.read(RECEIPT_LIMIT + 1)
    except OSError as error:
        raise ReceiptRefused(f"The receipt cannot be read ({error.strerror or 'unreadable'}).") from error
    if len(raw) > RECEIPT_LIMIT:
        raise ReceiptRefused("The receipt is too large.")
    data = strict_json(raw, "mixed receipt")
    if not isinstance(data, dict):
        raise ReceiptRefused("The receipt must be a JSON object.")
    extra = sorted(set(data) - EXPECTED_TOP_KEYS)
    missing = sorted(EXPECTED_TOP_KEYS - set(data))
    if extra or missing:
        raise ReceiptRefused(
            f"The receipt schema does not match (missing={missing}, unexpected={extra})."
        )
    if data["original"] != "000":
        raise ReceiptRefused("Only base plan '000' is supported by this verifier.")
    if not isinstance(data["trial"], str) or not data["trial"]:
        raise ReceiptRefused("The receipt trial identifier is missing or invalid.")
    if not isinstance(data["plan"], list) or not data["plan"]:
        raise ReceiptRefused("The receipt plan must be a non-empty list of allocation lines.")
    for idx, line in enumerate(data["plan"]):
        if (
            not isinstance(line, dict)
            or set(line) != EXPECTED_LINE_KEYS
            or not isinstance(line["order_id"], str)
            or not line["order_id"]
            or not isinstance(line["lot_id"], str)
            or not line["lot_id"]
            or type(line["quantity"]) is not int
            or line["quantity"] <= 0
        ):
            raise ReceiptRefused(f"Malformed allocation line at index {idx}.")

    summary = data["summary"]
    if not isinstance(summary, dict) or set(summary) != EXPECTED_SUMMARY_KEYS:
        raise ReceiptRefused("The receipt summary has missing or unexpected fields.")
    for side in ("added", "removed"):
        ref = summary[side]
        if not isinstance(ref, dict) or set(ref) != EXPECTED_ORDER_REF_KEYS:
            raise ReceiptRefused(f"The receipt summary.{side} block has missing or unexpected fields.")
    return data


def _load_dataset(
    dataset_dir: Path,
) -> tuple[
    dict[str, dict[str, int]],
    dict[str, dict[str, int]],
    dict[str, str],
    dict[str, str],
    list[str],
    dict[str, object],
]:
    """Reconstruct BOM demand, Gift Basket products, ship dates, customers, and announced shipment from official CSVs."""
    required = (
        "BOM.csv",
        "products.csv",
        "salesOrderLines.csv",
        "salesOrders.csv",
        "customers.csv",
        "supplyShipments.csv",
        "supplyShipmentLines.csv",
    )
    for name in required:
        if not (dataset_dir / name).is_file():
            raise ReceiptRefused(f"Dataset directory is missing required CSV file: {name}.")

    gift_baskets: set[str] = set()
    with (dataset_dir / "products.csv").open("r", encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            if row.get("Category", "").strip() == "Gift Basket":
                gift_baskets.add(row["ID"].strip())

    bom: dict[str, Counter[str]] = defaultdict(Counter)
    with (dataset_dir / "BOM.csv").open("r", encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            if row.get("Is Alternate", "NO").strip().upper() == "YES":
                continue
            parent = row.get("ProductId", "").strip()
            comp = row.get("ItemId", "").strip()
            qty_raw = row.get("Quantity", "").strip()
            if parent and comp and qty_raw:
                bom[parent][comp] += int(qty_raw)

    order_products: dict[str, Counter[str]] = defaultdict(Counter)
    with (dataset_dir / "salesOrderLines.csv").open("r", encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            if (
                row.get("UoM", "").strip() == "Each"
                and row.get("Status", "").strip() == "Active"
                and row.get("ProductId", "").strip() in gift_baskets
            ):
                qty = int(row["Quantity"].strip())
                if qty <= 0:
                    raise ReceiptRefused("Dataset contains non-positive sales order line quantity.")
                order_products[row["OrderId"].strip()][row["ProductId"].strip()] += qty

    customers: list[str] = []
    with (dataset_dir / "customers.csv").open("r", encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            customers.append(row["ID"].strip())
    customers.sort()

    order_customer: dict[str, str] = {}
    order_ship_date: dict[str, str] = {}
    with (dataset_dir / "salesOrders.csv").open("r", encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            oid = row["ID"].strip()
            order_customer[oid] = row.get("CustomerId", "").strip()
            order_ship_date[oid] = row.get("CommittedShipDate", "").strip()

    shipment_row: dict[str, str] | None = None
    with (dataset_dir / "supplyShipments.csv").open("r", encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            if row.get("ID", "").strip() == SHIPMENT_ID:
                if shipment_row is not None:
                    raise ReceiptRefused("Dataset contains duplicate supply shipment rows for the announced shipment.")
                shipment_row = row
    if shipment_row is None:
        raise ReceiptRefused(f"Dataset supplyShipments.csv is missing announced shipment {SHIPMENT_ID}.")
    shipment_status = shipment_row.get("Status", "").strip()
    shipment_eta = shipment_row.get("ETA", "").strip()
    shipment_delivery = shipment_row.get("DeliveryDate", "").strip()
    try:
        eta_date = datetime.fromisoformat(shipment_eta).date().isoformat()
    except ValueError as error:
        raise ReceiptRefused("Check the announced ETA in supplyShipments.csv.") from error
    if (
        shipment_status != EXPECTED_SHIPMENT_STATUS
        or eta_date != EXPECTED_SHIPMENT_ETA_DATE
        or shipment_delivery != ""
    ):
        raise ReceiptRefused(
            f"Announced shipment {SHIPMENT_ID} in supplyShipments.csv is stale or unexpected "
            f"(status={shipment_status!r}, eta={shipment_eta!r}, delivery={shipment_delivery!r})."
        )

    shipment_part001_qty = 0
    shipment_line_found = False
    with (dataset_dir / "supplyShipmentLines.csv").open("r", encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            if (
                row.get("ShipmentId", "").strip() == SHIPMENT_ID
                and row.get("ProductId", "").strip() == PRIORITY_SKU
            ):
                shipment_line_found = True
                try:
                    qty = int(row.get("Quantity", "").strip())
                except ValueError as error:
                    raise ReceiptRefused("Announced shipment line quantity is not an integer.") from error
                if qty <= 0 or row.get("UoM", "").strip() != "Each":
                    raise ReceiptRefused("Expected a positive count of individual PART001 units in supplyShipmentLines.csv.")
                shipment_part001_qty += qty
    if not shipment_line_found or shipment_part001_qty != EXPECTED_SHIPMENT_QTY:
        raise ReceiptRefused(
            f"Announced shipment {SHIPMENT_ID} PART001 quantity in supplyShipmentLines.csv disagrees with 117."
        )

    shipment_info = {
        "id": SHIPMENT_ID,
        "status": shipment_status,
        "eta": shipment_eta,
        "announced_part001": shipment_part001_qty,
    }

    bom_demand: dict[str, dict[str, int]] = {}
    for oid, prods in order_products.items():
        comp_totals: Counter[str] = Counter()
        for pid, pqty in prods.items():
            for comp, cqty in bom[pid].items():
                comp_totals[comp] += pqty * cqty
        bom_demand[oid] = dict(sorted(comp_totals.items()))

    return (
        bom_demand,
        {oid: dict(sorted(c.items())) for oid, c in order_products.items()},
        order_customer,
        order_ship_date,
        customers,
        shipment_info,
    )


def verify_mixed_receipt(snapshot_path: Path, dataset_dir: Path, receipt_path: Path, root: Path = DEFAULT_ROOT) -> dict:
    """Validate a two-lot split-expiry strict receipt end-to-end without trusting declared summaries."""
    receipt = _read_receipt(receipt_path)
    baseline, paired = load_references(root)
    snapshot = load_native_snapshot(snapshot_path)
    try:
        verify_export(snapshot, baseline, paired)
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        raise ReceiptRefused(f"Snapshot does not match published strict and paired references: {error}") from error

    if portable_source_digest(snapshot) != EXPECTED_NATIVE_SOURCE_SHA256:
        raise ReceiptRefused(
            "Snapshot source metadata (excluding transport endpoint/namespace) disagrees with the pinned native SCO reference."
        )

    bom_demand, order_products, order_customer, order_ship_date, all_customers, shipment_info = _load_dataset(
        dataset_dir
    )

    min_days = int(paired["policy"]["minimum_days"])
    if paired["policy"]["id"] != "strict" or paired["policy"]["accept_day_21"] is not False or min_days != 21:
        raise ReceiptRefused("Reference policy is not strict (> 21 days).")

    stock = {**snapshot, "min_shelf_life_days": min_days}
    orders_by_id = {order["id"]: order for order in stock["orders"]}
    due = {oid: order["ship_by"] for oid, order in orders_by_id.items()}
    protected = set(baseline["protected_order_ids"])
    target_id = paired["case_id"]
    single_arrival_id = paired["receipt"]["id"]

    # Two distinct hypothetical arrival lots (never merged into a single lot).
    split_lots = [
        {
            "id": LOT_EARLY_ID,
            "sku": "PART001",
            "quantity": EXPECTED_EARLY_QTY,
            "available_on": EXPECTED_SHIPMENT_ETA_DATE,
            "expires_on": "2027-01-12",
        },
        {
            "id": LOT_LATE_ID,
            "sku": "PART001",
            "quantity": EXPECTED_LATE_QTY,
            "available_on": EXPECTED_SHIPMENT_ETA_DATE,
            "expires_on": "2027-01-13",
        },
    ]
    scen_68_9 = {**stock, "lots": [*stock["lots"], *split_lots]}

    expected_trial = portable_trial_digest(scen_68_9)
    if receipt["trial"] != expected_trial:
        raise ReceiptRefused("Receipt trial digest disagrees with the constructed split-lot scenario.")

    plan_lines = receipt["plan"]
    plan_hash = canonical_digest(plan_lines)
    if plan_hash != receipt["summary"]["hash"]:
        raise ReceiptRefused("Receipt allocation hash disagrees with summary.hash.")

    # Refuse merged single-lot ID or any unexpected hypothetical lot ID.
    allowed_hyp = {LOT_EARLY_ID, LOT_LATE_ID}
    for line in plan_lines:
        lid = line["lot_id"]
        if lid == single_arrival_id or (lid.startswith("hypothetical:") and lid not in allowed_hyp):
            raise ReceiptRefused(f"Receipt uses disallowed or merged hypothetical lot id: {lid}.")

    # Verify lot_consumption matches actual split-lot usage with strict JSON integer types.
    actual_lot_consumption = {
        LOT_EARLY_ID: sum(l["quantity"] for l in plan_lines if l["lot_id"] == LOT_EARLY_ID),
        LOT_LATE_ID: sum(l["quantity"] for l in plan_lines if l["lot_id"] == LOT_LATE_ID),
    }
    if canonical_digest(receipt["lot_consumption"]) != canonical_digest(actual_lot_consumption):
        raise ReceiptRefused("Receipt lot_consumption disagrees with actual split-lot allocations or types.")

    # Full oracle and recovery verification on the 68+9 split scenario.
    initial = allocate(stock, priority_sku=PRIORITY_SKU)
    fixed_96 = [line for line in initial if line["order_id"] in protected]
    oracle_problems = check_plan(scen_68_9, plan_lines)
    if oracle_problems:
        raise ReceiptRefused("Plan failed oracle verification: " + "; ".join(oracle_problems[:3]))
    recovery_problems = verify(scen_68_9, initial, plan_lines, protected)
    if recovery_problems:
        raise ReceiptRefused("Plan failed recovery verification: " + "; ".join(recovery_problems[:3]))

    # Recompute atomic FEFO on the exact same 68+9 split scenario and 96 protected orders.
    fefo_lines = fixed_96 + allocate(
        residual_snapshot(scen_68_9, fixed_96, set(due) - protected),
        priority_sku=PRIORITY_SKU,
    )
    fefo_count, fefo_risk = score_plan(scen_68_9, fefo_lines)
    fefo_ids = {l["order_id"] for l in fefo_lines}

    plan_count, plan_risk = score_plan(scen_68_9, plan_lines)
    plan_ids = {l["order_id"] for l in plan_lines}
    paired_allocs = paired["alternative"]["allocations"]
    paired_ids = {l["order_id"] for l in paired_allocs}

    # Verify BOM reconstruction and CommittedShipDate match snapshot on every relevant order.
    for oid in sorted(plan_ids | paired_ids | fefo_ids):
        if oid not in bom_demand or bom_demand[oid] != orders_by_id[oid]["demand"]:
            raise ReceiptRefused(f"CSV BOM reconstruction disagrees with snapshot demand for order {oid}.")
        if oid not in order_ship_date or order_ship_date[oid] != due[oid]:
            raise ReceiptRefused(f"CSV CommittedShipDate disagrees with snapshot ship_by for order {oid}.")

    # Verify exact single-order swap against paired plan and immutability of the other 130 orders.
    removed_ids = paired_ids - plan_ids
    added_ids = plan_ids - paired_ids
    common_130 = paired_ids & plan_ids
    if len(removed_ids) != 1 or len(added_ids) != 1 or len(common_130) != 130:
        raise ReceiptRefused("Receipt is not a single-order swap against the 131-order paired plan.")
    removed_id = next(iter(removed_ids))
    added_id = next(iter(added_ids))

    # For all 130 common orders, require exact native lots AND date-partitioned split arrival lots:
    # ship_by <= 2026-12-21 must use LOT_EARLY_ID (2027-01-12); ship_by == 2026-12-22 must use LOT_LATE_ID (2027-01-13).
    expected_common_lots: dict[str, Counter[str]] = defaultdict(Counter)
    for line in paired_allocs:
        oid = line["order_id"]
        if oid not in common_130:
            continue
        lid = line["lot_id"]
        if lid == single_arrival_id:
            ship_by = due[oid]
            if ship_by <= "2026-12-21":
                expected_lot = LOT_EARLY_ID
            elif ship_by == "2026-12-22":
                expected_lot = LOT_LATE_ID
            else:
                raise ReceiptRefused(f"Common order {oid} ship date {ship_by} is outside the split-lot window.")
            expected_common_lots[oid][expected_lot] += int(line["quantity"])
        else:
            expected_common_lots[oid][lid] += int(line["quantity"])

    actual_common_lots: dict[str, Counter[str]] = defaultdict(Counter)
    for line in plan_lines:
        oid = line["order_id"]
        if oid in common_130:
            actual_common_lots[oid][line["lot_id"]] += int(line["quantity"])

    for oid in sorted(common_130):
        if actual_common_lots[oid] != expected_common_lots[oid]:
            raise ReceiptRefused(f"Common order {oid} changed prior-stock lots or date-partitioned arrival lot.")

    # Verify target, 96 protected, and exact same 123 FEFO promises.
    paired_fefo_kept = paired_ids & fefo_ids
    plan_fefo_kept = plan_ids & fefo_ids
    lost_fefo = sorted(paired_fefo_kept - plan_fefo_kept)
    restored_fefo = sorted(plan_fefo_kept - paired_fefo_kept)
    if target_id not in plan_ids or not protected.issubset(plan_ids) or plan_fefo_kept != paired_fefo_kept:
        raise ReceiptRefused("Receipt violates target coverage, 96 protected orders, or exact 123 FEFO preservation.")

    # Verify CSV-derived products, baskets, customers, and summary fields with strict JSON types via digest.
    baskets_by_order = {oid: sum(prods.values()) for oid, prods in order_products.items()}
    total_baskets = sum(baskets_by_order[oid] for oid in plan_ids)
    fefo_baskets = sum(baskets_by_order[oid] for oid in fefo_ids)

    expected_removed_products = order_products[removed_id]
    expected_added_products = order_products[added_id]
    if (
        canonical_digest(receipt["removed_products"]) != canonical_digest(expected_removed_products)
        or canonical_digest(receipt["added_products"]) != canonical_digest(expected_added_products)
    ):
        raise ReceiptRefused("Receipt added_products or removed_products disagrees with official CSV sales lines or types.")

    if any(order_customer.get(oid) not in all_customers for oid in (removed_id, added_id)):
        raise ReceiptRefused("Check the customers for both orders in salesOrders.csv and customers.csv.")
    expected_cust_change = {cid: 0 for cid in all_customers}
    expected_cust_change[order_customer[removed_id]] -= baskets_by_order[removed_id]
    expected_cust_change[order_customer[added_id]] += baskets_by_order[added_id]
    if canonical_digest(receipt["customer_basket_change"]) != canonical_digest(expected_cust_change):
        raise ReceiptRefused("Receipt customer_basket_change disagrees with official CSV orders, customers, or types.")

    expected_summary = {
        "added": {
            "id": added_id,
            "date": due[added_id],
            "customer": order_customer[added_id],
            "baskets": baskets_by_order[added_id],
            "units": int(orders_by_id[added_id]["demand"].get("PART001", 0)),
        },
        "removed": {
            "id": removed_id,
            "date": due[removed_id],
            "customer": order_customer[removed_id],
            "baskets": baskets_by_order[removed_id],
            "units": int(orders_by_id[removed_id]["demand"].get("PART001", 0)),
        },
        "baskets": total_baskets,
        "risk": plan_risk,
        "delta_risk": plan_risk - fefo_risk,
        "kept": len(plan_fefo_kept),
        "lost": lost_fefo,
        "restored": restored_fefo,
        "target": target_id in plan_ids,
        "hash": plan_hash,
    }
    if canonical_digest(receipt["summary"]) != canonical_digest(expected_summary):
        raise ReceiptRefused("Receipt summary fields or types disagree with recomputed values.")

    return {
        "verified": True,
        "mode": "simulation",
        "hypothesis": "unconfirmed_split_arrival_68_jan12_9_jan13",
        "physical_expiry_confirmed": False,
        "release_allowed": False,
        "dispatch_authorized": False,
        "global_optimum_claimed": False,
        "policy": "strict",
        "minimum_days_exclusive": min_days,
        "snapshot_sha256": paired["snapshot_sha256"],
        "allocation_sha256": plan_hash,
        "shipment_id": shipment_info["id"],
        "shipment_status": shipment_info["status"],
        "shipment_eta": shipment_info["eta"],
        "shipment_announced_part001": shipment_info["announced_part001"],
        "assumed_split_lots": {
            LOT_EARLY_ID: EXPECTED_EARLY_QTY,
            LOT_LATE_ID: EXPECTED_LATE_QTY,
        },
        "lot_consumption": actual_lot_consumption,
        "complete_orders": plan_count,
        "fefo_complete_orders": fefo_count,
        "kept_fefo_orders": len(plan_fefo_kept),
        "protected_orders": len(protected),
        "common_orders_unchanged": len(common_130),
        "target_complete": True,
        "physical_baskets": total_baskets,
        "fefo_physical_baskets": fefo_baskets,
        "units_at_risk": plan_risk,
        "fefo_units_at_risk": fefo_risk,
        "delta_risk_vs_fefo": plan_risk - fefo_risk,
        "swap": {
            "removed": expected_summary["removed"],
            "added": expected_summary["added"],
            "same_customer": order_customer[removed_id] == order_customer[added_id],
            "same_basket_count": baskets_by_order[removed_id] == baskets_by_order[added_id],
            "product_mix_changed": expected_removed_products != expected_added_products,
            "removed_products": expected_removed_products,
            "added_products": expected_added_products,
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True, help="Path to exported native SCO snapshot JSON.")
    parser.add_argument("--dataset", type=Path, required=True, help="Path to official SCO CSV dataset directory.")
    parser.add_argument("--receipt", type=Path, required=True, help="Path to mixed-lot swap receipt JSON.")
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT, help="Path to unmodified judge-demo directory.")
    args = parser.parse_args(argv)

    try:
        result = verify_mixed_receipt(args.snapshot, args.dataset, args.receipt, args.root)
    except (csv.Error, KeyError, AttributeError, TypeError):
        print("error: Missing or malformed input fields. Check the snapshot and official CSV headers.", file=sys.stderr)
        return 2
    except OSError:
        print("error: Unable to read an input file. Check the path and permissions.", file=sys.stderr)
        return 2
    except ValueError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2

    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
