"""Count the paired plan in complete orders AND in physical baskets, from verified inputs only.

CLI:
  python3 -m scripts.verify_paired_units --snapshot PATH --dataset DIR [--paired PATH|-] [--json]

A complete order and a physical gift basket are different measures. The paired plan of the published receipt keeps
131 complete orders, the historical FEFO reference 126. This verifier rebuilds both order sets from the pinned SCO
packet (rushproof.dock_inputs.build_packet and scripts.verify_dock_example.original_fefo_ids) and counts baskets
directly in salesOrderLines.csv, with products.csv pinned: every line of the 389 snapshot orders must be Active, in
UoM Each and a Gift Basket product, and the per-order sums must equal the packet. Any divergence is refused with
the reason. Nothing is shipped, released or promised. Standard library plus the repository's own verified modules.
"""
from __future__ import annotations

import argparse
import csv
from hashlib import sha256
import io
import json
from pathlib import Path
import sys

from rushproof.dock_inputs import CSV_PINS, RECEIPT_SHA256, PacketRefused
from rushproof.dock_replay import packet_sha256
from rushproof.triage import json_sha256
from scripts.verify_dock_example import ROOT, SNAPSHOT, build_packet, original_fefo_ids, read_json

FORMAT_ID = "rushproof_paired_units_v1"
PRODUCTS_SHA256 = "f94d761d56e7a3d0efee4edc5bdb36565413592c5e1f941d370077978b98de52"
SALES_SHA256 = CSV_PINS["salesOrderLines.csv"]
CATEGORY = "Gift Basket"
# Canonical sha256 of the whole receipt below. A change in any input or count is a divergence, not a new answer.
RESULT_SHA256 = "1ea61ed1adbd11ae2da7622a52ffe7b1cf9819a5757de26a2caad6d0074f5f53"
DEFAULT_PAIRED = ROOT / "judge-demo" / "receipts" / "paired-promises.json"
MAX_CSV_BYTES = 8 * 1024 * 1024
SETS = ("paired", "fefo", "common", "added", "removed", "snapshot")


class UnitsRefused(ValueError):
    """An input or a count diverges from the verified sources. The message names the cause."""


def _need(cond, message):
    if not cond:
        raise UnitsRefused(message)


def _csv(dataset, name, pin):
    path = Path(dataset) / name
    with path.open("rb") as stream:
        raw = stream.read(MAX_CSV_BYTES + 1)
    _need(len(raw) <= MAX_CSV_BYTES, f"{name} exceeds {MAX_CSV_BYTES} bytes")
    _need(sha256(raw).hexdigest() == pin, f"{name} does not match its pinned bytes")
    reader = csv.DictReader(io.StringIO(raw.decode("utf-8-sig"), newline=""))
    return reader.fieldnames or [], list(reader)


def verify(snapshot, dataset, paired):
    """Return the units receipt, or raise UnitsRefused / PacketRefused with the cause."""
    _need(isinstance(paired, dict) and json_sha256(paired) == RECEIPT_SHA256,
          "paired receipt does not match the pinned receipt")
    packet = build_packet(snapshot, dataset, paired)
    baskets = packet["baskets"]
    orders = {o["id"] for o in packet["snapshot"]["orders"]}
    _need(set(baskets) == orders and len(orders) == 389, "packet baskets do not cover the 389 snapshot orders")
    paired_ids = {line["order_id"] for line in paired["alternative"]["allocations"]}
    _need(paired_ids == {line["order_id"] for line in packet["paired"]}, "receipt and packet name different paired orders")
    fefo_ids = original_fefo_ids(packet["snapshot"], paired["receipt"])
    _need(paired_ids <= orders and fefo_ids <= orders, "an order outside the snapshot")
    # The protected reservations (verified by build_packet against the receipt's protected_count) are part of both
    # plans, so they sit inside the common set and are never added to it.
    protected = set(packet["protected"])
    _need(len(protected) == paired["protected_count"] and protected <= paired_ids and protected <= fefo_ids,
          "protected reservations are not inside both plans")

    fields, products = _csv(dataset, "products.csv", PRODUCTS_SHA256)
    _need({"ID", "Category"} <= set(fields), "products.csv lacks ID or Category")
    category = {}
    for row in products:
        _need(row["ID"] not in category, f"product {row['ID']} appears twice")
        category[row["ID"]] = row["Category"]
    fields, lines = _csv(dataset, "salesOrderLines.csv", SALES_SHA256)
    _need({"OrderId", "ProductId", "Quantity", "UoM", "Status"} <= set(fields), "salesOrderLines.csv lacks a column")
    units = dict.fromkeys(orders, 0)
    counted = 0
    for row in lines:
        order = row["OrderId"]
        if order not in units:
            continue
        _need(row["Status"] == "Active", f"line of {order} is not Active")
        _need(row["UoM"] == "Each", f"line of {order} is not in UoM Each")
        _need(category.get(row["ProductId"]) == CATEGORY, f"product {row['ProductId']} of {order} is not a {CATEGORY}")
        text = row["Quantity"]
        _need(text.isdigit() and int(text) > 0, f"line of {order} has quantity {text!r}")
        units[order] += int(text)
        counted += 1
    _need(units == baskets, "basket units in salesOrderLines.csv differ from the verified packet")

    groups = {"paired": paired_ids, "fefo": fefo_ids, "common": paired_ids & fefo_ids,
              "added": paired_ids - fefo_ids, "removed": fefo_ids - paired_ids, "snapshot": orders}
    counts = {name: {"orders": len(ids), "units": sum(units[i] for i in ids)} for name, ids in groups.items()}
    for measure in ("orders", "units"):
        _need(counts["common"][measure] + counts["added"][measure] == counts["paired"][measure]
              and counts["common"][measure] + counts["removed"][measure] == counts["fefo"][measure],
              f"set arithmetic fails for {measure}")
    receipt = {
        "format": FORMAT_ID, **counts,
        "measures": {"orders": "complete orders", "units": "physical gift baskets (UoM Each)"},
        "release_allowed": False, "new_promises": False, "physical_confirmation": False, "shipment_confirmed": False,
        "sources": {"packet_sha256": packet_sha256(packet), "paired_receipt_sha256": RECEIPT_SHA256,
                    "products_csv_sha256": PRODUCTS_SHA256, "sales_order_lines_csv_sha256": SALES_SHA256,
                    "counted_lines": counted},
    }
    _need(json_sha256(receipt) == RESULT_SHA256, "units receipt differs from the pinned receipt")
    return receipt


def _text(r, hypothesis, protected_count=None):
    net_o = r["paired"]["orders"] - r["fefo"]["orders"]
    net_u = r["paired"]["units"] - r["fefo"]["units"]
    count = lambda k: f"{r[k]['orders']} complete orders, {r[k]['units']} physical baskets"
    short = lambda k: f"{r[k]['orders']} orders ({r[k]['units']} baskets)"
    return "\n".join([
        f"Scope: strict paired plan of the published receipt. It assumes a hypothetical {hypothesis['sku']} receipt of "
        f"{hypothesis['quantity']} units expiring {hypothesis['expires_on']}, not confirmed. Check arrival, quantity and "
        "expiry in SCO before relying on these counts.",
        f"Strict paired plan: {count('paired')}.",
        f"Historical FEFO reference: {count('fefo')}.",
        f"In both: {short('common')}. Only in the paired plan: {short('added')}. Only in FEFO: {short('removed')}.",
        *([f"The {r['common']['orders']} shared orders already include all {protected_count} protected reservations."]
          if protected_count is not None else []),
        f"Balance against FEFO: {net_o:+d} complete orders and {net_u:+d} physical baskets.",
        f"Snapshot base: {r['snapshot']['orders']} open orders holding {r['snapshot']['units']} physical baskets. "
        "This is the input population, not a fulfillment count.",
        "Orders and baskets are different measures. No new promise, nothing confirmed or shipped.",
        f"Verified units receipt SHA-256 {json_sha256(r)}",
    ])


# Readable JSON with another canonical hash: say which control produces the right file. Static text only, nothing
# from the input is echoed and nothing else is tried.
WRONG_RECEIPT = "paired receipt does not match the pinned receipt"
DOWNLOAD_HINT = (
    "In Strict, use Download the paired-plan receipt (JSON).\n"
    "Save it as rushproof-paired-promises.json beside compose.yaml and retry.\n"
    "Expected plan: 131 orders, 123 of 126 FEFO promises kept, expiry unconfirmed."
)
RECEIPT_HINT = ("To test the bundled example instead of your download, run from the checkout root:\n"
                "docker compose exec -T "
                "-w /opt/rushproof rushproof python3 -m scripts.verify_paired_units --paired - "
                "< judge-demo/receipts/paired-promises.json")


def _read_paired(value):
    """Read the receipt from a path or from standard input, with an actionable reason when it is absent."""
    if value == "-":
        if sys.stdin is None or sys.stdin.isatty():
            raise UnitsRefused("--paired - expects the receipt on standard input. " + RECEIPT_HINT)
        raw = sys.stdin.buffer.read(512 * 1024 + 1)
        _need(raw.strip(), "standard input is empty. " + RECEIPT_HINT)
        return read_json(io.BytesIO(raw), 512 * 1024)
    path = Path(value)
    if value == str(DEFAULT_PAIRED) and not path.is_file():
        raise UnitsRefused("the default paired receipt is not part of this install. " + RECEIPT_HINT)
    with path.open("rb") as stream:
        return read_json(stream, 512 * 1024)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--snapshot", type=Path, default=SNAPSHOT, help="native SCO snapshot exported by setup")
    parser.add_argument("--dataset", type=Path, default=ROOT / "dataset", help="official CSV directory")
    parser.add_argument("--paired", default=str(DEFAULT_PAIRED), help="paired-promises.json path, or '-' for stdin")
    parser.add_argument("--json", action="store_true", help="emit only canonical JSON")
    args = parser.parse_args(argv)

    def reject(message):
        hint = ("\n" + DOWNLOAD_HINT) if phase == "paired receipt" else ""
        parser.exit(1, f"Paired units rejected: {message}.{hint}\n")

    phase = "paired receipt"
    try:
        paired = _read_paired(args.paired)
        _need(json_sha256(paired) == RECEIPT_SHA256, WRONG_RECEIPT)
        phase = "native SCO snapshot"
        if args.snapshot == SNAPSHOT and not SNAPSHOT.is_file():
            raise UnitsRefused("the runtime SCO snapshot is not there yet. Start the candidate and wait until it is "
                               "healthy, or pass --snapshot with an exported snapshot")
        with args.snapshot.open("rb") as stream:
            snapshot = read_json(stream, 2 * 1024 * 1024)
        phase = "units verification"
        result = verify(snapshot, args.dataset, paired)
    except (UnitsRefused, PacketRefused) as error:
        reject(f"{error}. Nothing is confirmed or shipped")
    except OSError as error:
        reject(f"cannot read the {phase} ({error.strerror or type(error).__name__})")
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, OverflowError, RecursionError) as error:
        reject(f"invalid {phase} ({type(error).__name__}): {error}")
    if args.json:
        print(json.dumps(result, sort_keys=True, separators=(",", ":")))
    else:
        print(_text(result, paired["receipt"], paired["protected_count"]))


if __name__ == "__main__":
    main()
