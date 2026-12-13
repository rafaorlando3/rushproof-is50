"""Rebuild the dock evidence packet from a clean checkout: native SCO snapshot, public CSVs, paired receipt.

build_packet(snapshot, dataset, paired) -> dict, canonical and identical to the packet pinned by PACKET_SHA256.
* snapshot: the native SCO stock snapshot (dict). require_native_snapshot must pass. Only "source" is dropped.
* dataset: Path to the official CSV folder. Only four files are read, each pinned by its raw bytes (LF, UTF-8,
  as copied by the Dockerfile). A CRLF or re-encoded copy changes the bytes and is refused, never normalized.
* paired: the published judge receipt (judge-demo/receipts/paired-promises.json), already parsed.
Order of checks, before any claim: native snapshot, canonical digest of the whole receipt equal to RECEIPT_SHA256,
snapshot identity equal to the receipt's snapshot_sha256, strict policy, receipt's own allocation digest, CSV pins,
lead links, then the final packet pin.
Derivations:
* protected: order ids of allocate(snapshot, priority_sku=PRIORITY_SKU), sorted, count equal to protected_count.
* paired: paired["alternative"]["allocations"] as published.
* leads: shipment lines of supplyShipments/supplyShipmentLines that are Shipped, without DeliveryDate, to the
  snapshot warehouse, with ETA on or after the snapshot date (in transit at as_of): every PART004 line and the
  PART001 line whose quantity equals the receipt. Each must point to a purchase order of the same supplier and
  warehouse. Keyed by the first 8 characters of the shipment id. Expiry and verified availability stay None.
* primary: the receipt lot with available_on = max(eta, committed) + 2 days of lead PRIMARY_LEAD (delay and dock).
* secondary: the explicit hypothesis SECONDARY (9 PART004 expiring 2027-01-10, no availability date).
* baskets: sum of salesOrderLines quantities per snapshot order.
Nothing here is stock, a receipt or a release. Raises PacketRefused with the first failed check.
"""
import csv
from datetime import date, timedelta
from hashlib import sha256
import io
import json
from pathlib import Path

from rushproof.baseline import allocate
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.operator_receipt import require_native_snapshot

__all__ = ["build_packet", "PacketRefused", "PACKET_SHA256", "RECEIPT_SHA256", "CSV_PINS", "SECONDARY", "PRIMARY_LEAD"]

PACKET_SHA256 = "0ac537961a8732176603d207bd43d01bba42c704e9f34bf6cc5cbc343c830e90"
# Canonical digest of the WHOLE published paired receipt. Any edited field (physical_expiry_confirmed, receipt dates,
# counts) is refused before the receipt is used, even when its internal digests are recomputed.
RECEIPT_SHA256 = "593bb7708a8d5b6491ae9be5c02e9a60098df38474b307f17c3be7ad290da514"
CSV_PINS = {
    "salesOrderLines.csv": "3f3366b587f2eb19a53517fe208662f3e0b62023d812f618ec6ce438ece23496",
    "supplyShipments.csv": "e36b47be75ba9384c4f289753d9b31daa949ffcf823e5a4809be90283b7cdf88",
    "supplyShipmentLines.csv": "74df38c647adc75e397775025e56079981e613de021ce441bb2d8fe25ae28967",
    "purchaseOrders.csv": "86835e24850b17af4c3d89dbeb044234d479276cff82198ef716b465b89788a3",
}
RECEIPT_KIND = "rushproof_paired_promise_receipt_v1"
PRIMARY_LEAD = "a91f55ee"
SECONDARY_SKU = "PART004"
SECONDARY = {"expires_on": "2027-01-10", "id": "hypothetical:extra:PART004", "quantity": 9, "sku": "PART004"}
MAX_CSV_BYTES = 50_000_000


class PacketRefused(ValueError):
    """The inputs disagree with the pinned evidence. The message names the first failed check."""


def _digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def _need(cond, message):
    if not cond:
        raise PacketRefused(message)


def _rows(dataset, name):
    path = Path(dataset) / name
    try:
        raw = path.read_bytes()
    except OSError:
        raise PacketRefused(f"{name} is missing from the dataset") from None
    _need(len(raw) <= MAX_CSV_BYTES, f"{name} is too large")
    _need(sha256(raw).hexdigest() == CSV_PINS[name], f"{name} does not match its pinned bytes")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise PacketRefused(f"{name} is not UTF-8") from None
    return list(csv.DictReader(io.StringIO(text, newline="")))


def _day(text, what):
    try:
        return date.fromisoformat(str(text)[:10])
    except ValueError:
        raise PacketRefused(f"{what} is not a date") from None


def build_packet(snapshot, dataset, paired):
    try:
        require_native_snapshot(snapshot)
    except ValueError as exc:
        raise PacketRefused(str(exc)) from None
    planning = {k: v for k, v in snapshot.items() if k != "source"}
    _need(isinstance(paired, dict), "paired must be the parsed paired-promise receipt")
    try:
        receipt_digest = _digest(paired)
    except (TypeError, ValueError, RecursionError):
        raise PacketRefused("paired receipt is not canonical JSON") from None
    _need(receipt_digest == RECEIPT_SHA256, "paired receipt does not match its pinned canonical sha256")
    _need(paired.get("kind") == RECEIPT_KIND, "paired is not the paired-promise receipt")
    _need(paired.get("physical_expiry_confirmed") is False, "paired receipt claims a confirmed physical expiry")
    _need(_digest(planning) == paired.get("snapshot_sha256"), "snapshot differs from the receipt's snapshot_sha256")
    policy = paired.get("policy") or {}
    _need(policy.get("id") == "strict" and policy.get("minimum_days") == 21 and policy.get("accept_day_21") is False
          and planning.get("min_shelf_life_days") == 21, "receipt or snapshot is not the strict 21-day policy")
    alternative = paired.get("alternative") or {}
    allocations = alternative.get("allocations")
    _need(isinstance(allocations, list) and _digest(allocations) == alternative.get("allocation_sha256"),
          "receipt allocations do not match their own allocation_sha256")
    receipt = paired.get("receipt") or {}
    _need(set(receipt) == {"id", "sku", "quantity", "available_on", "expires_on"}, "receipt lot is malformed")

    shipments = {r["ID"]: r for r in _rows(dataset, "supplyShipments.csv")}
    orders_po = {r["ID"]: r for r in _rows(dataset, "purchaseOrders.csv")}
    ship_lines = _rows(dataset, "supplyShipmentLines.csv")
    sales_lines = _rows(dataset, "salesOrderLines.csv")

    warehouse = snapshot["source"].get("warehouse_filter")
    as_of = _day(planning["as_of"], "as_of")
    leads = {}
    for line in ship_lines:
        head = shipments.get(line["ShipmentId"])
        _need(head is not None, f"shipment line {line['ID']} has no shipment")
        sku, qty = line["ProductId"], int(line["Quantity"])
        wanted = sku == SECONDARY_SKU or (sku == receipt["sku"] and qty == receipt["quantity"])
        if not (wanted and head["Status"] == "Shipped" and not head["DeliveryDate"]
                and head["DestinationId"] == warehouse and _day(head["ETA"], "ETA") >= as_of):
            continue
        po = orders_po.get(line["OrderId"])
        _need(po is not None and po["SupplierId"] == head["SupplierId"] and po["ShipTo"] == warehouse,
              f"shipment {head['ID']} does not link to a purchase order of the same supplier and warehouse")
        key = head["ID"][:8]
        _need(key not in leads, f"short shipment id {key} is not unique")
        leads[key] = {"committed": head["CommittedDeliveryDate"][:10], "eta": head["ETA"][:10], "expiry": None,
                      "purchase_order_id": line["OrderId"], "quantity": qty, "shipment_id": head["ID"], "sku": sku,
                      "status": head["Status"], "verified_available": None, "warehouse_id": head["DestinationId"]}
    lead = leads.get(PRIMARY_LEAD)
    _need(lead is not None and lead["sku"] == receipt["sku"] and lead["quantity"] == receipt["quantity"],
          f"primary lead {PRIMARY_LEAD} is not linked to the receipt")
    _need(sum(1 for v in leads.values() if v["sku"] == receipt["sku"]) == 1, "more than one primary candidate")
    available = max(_day(lead["eta"], "eta"), _day(lead["committed"], "committed")) + timedelta(days=2)
    primary = {**receipt, "available_on": available.isoformat()}

    order_ids = {o["id"] for o in planning["orders"]}
    baskets = dict.fromkeys(sorted(order_ids), 0)
    for line in sales_lines:
        if line["OrderId"] in baskets:
            baskets[line["OrderId"]] += int(line["Quantity"])
    _need(all(v > 0 for v in baskets.values()), "a snapshot order has no sales lines")

    protected = sorted({row["order_id"] for row in allocate(planning, priority_sku=PRIORITY_SKU)})
    _need(len(protected) == paired.get("protected_count"), "protected orders differ from the receipt's protected_count")

    packet = {"baskets": baskets, "leads": dict(sorted(leads.items())), "paired": allocations, "primary": primary,
              "protected": protected, "secondary": dict(SECONDARY), "snapshot": planning}
    _need(_digest(packet) == PACKET_SHA256, "rebuilt packet does not match the pinned packet sha256")
    return packet
