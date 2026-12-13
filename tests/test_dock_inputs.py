"""dock_inputs.build_packet: synthetic refusals, plus the real rebuild when IS50_DOCK_SNAPSHOT and IS50_DOCK_DATASET
point to the native snapshot and the official CSV folder. No real data is stored here."""
import copy
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest import mock

from rushproof import dock_inputs as di
from rushproof.dock_inputs import PacketRefused, build_packet

ROOT = Path(__file__).resolve().parents[1]
RECEIPT = ROOT / "judge-demo" / "receipts" / "paired-promises.json"
NATIVE = {"mode": "sco_native", "sco_connected": True, "include_confirmed_future_lots": False,
          "warehouse_filter": "LOC-WARE-001"}


def synthetic():
    snapshot = {"as_of": "2026-12-11", "risk_through": "2027-01-31", "min_shelf_life_days": 21,
                "orders": [{"id": "o1", "ship_by": "2026-12-12", "demand": {"PART001": 1}}],
                "lots": [{"id": "l1", "sku": "PART001", "quantity": 5, "available_on": "2026-12-11",
                          "expires_on": "2027-02-01"}], "source": dict(NATIVE)}
    allocations = [{"order_id": "o1", "lot_id": "l1", "quantity": 1}]
    paired = {"kind": di.RECEIPT_KIND, "physical_expiry_confirmed": False, "snapshot_sha256": di._digest({k: v for k, v in snapshot.items() if k != "source"}),
              "policy": {"id": "strict", "minimum_days": 21, "accept_day_21": False, "allocator_rule": "x"},
              "receipt": {"id": "r", "sku": "PART001", "quantity": 117, "available_on": "2026-12-11", "expires_on": "2027-01-13"},
              "protected_count": 1, "alternative": {"allocations": allocations, "allocation_sha256": di._digest(allocations)}}
    return snapshot, paired


class SyntheticRefusals(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)

    def refused(self, word, snapshot, paired, dataset=None, pin=True):
        out = None
        # Synthetic receipts get their own pin so later checks are reached. The real pin is tested separately.
        with mock.patch.object(di, "RECEIPT_SHA256", di._digest(paired) if pin else di.RECEIPT_SHA256), \
                self.assertRaises(PacketRefused) as ctx:
            out = build_packet(snapshot, dataset or self.tmp, paired)
        self.assertIsNone(out)
        self.assertIn(word, str(ctx.exception))

    def test_non_native_snapshot(self):
        snapshot, paired = synthetic()
        for change in ({"mode": "csv"}, {"sco_connected": False}, {"include_confirmed_future_lots": True}):
            s = copy.deepcopy(snapshot)
            s["source"].update(change)
            self.refused("native SCO", s, paired)
        s = copy.deepcopy(snapshot)
        del s["source"]
        self.refused("native SCO", s, paired)

    def test_snapshot_must_match_receipt_and_only_source_is_ignored(self):
        snapshot, paired = synthetic()
        s = copy.deepcopy(snapshot)
        s["lots"][0]["quantity"] = 6
        self.refused("snapshot differs", s, paired)
        s = copy.deepcopy(snapshot)
        s["source"]["note"] = "anything"                      # source is ignored: next check is reached
        self.refused("supplyShipments.csv is missing", s, paired)

    def test_receipt_policy_and_allocation_digest(self):
        snapshot, paired = synthetic()
        p = copy.deepcopy(paired)
        p["policy"]["accept_day_21"] = True
        self.refused("strict 21-day", snapshot, p)
        p = copy.deepcopy(paired)
        p["alternative"]["allocations"][0]["quantity"] = 2
        self.refused("allocation_sha256", snapshot, p)
        p = copy.deepcopy(paired)
        p["kind"] = "other"
        self.refused("paired-promise receipt", snapshot, p)
        p = copy.deepcopy(paired)
        p["receipt"]["note"] = 1
        self.refused("receipt lot", snapshot, p)

    def test_csv_pins_on_raw_bytes(self):
        snapshot, paired = synthetic()
        for name in di.CSV_PINS:
            (self.tmp / name).write_bytes(b"ID\n")
        self.refused("does not match its pinned bytes", snapshot, paired)

    def test_receipt_pin_blocks_edits_even_with_recomputed_inner_digests(self):
        snapshot, _ = synthetic()
        paired = json.loads(RECEIPT.read_bytes())
        self.assertEqual(di._digest(paired), di.RECEIPT_SHA256)
        edits = [lambda d: d.update(physical_expiry_confirmed=True),
                 lambda d: d["receipt"].update(available_on="2026-12-09"),
                 lambda d: d.update(fefo_orders=180),
                 lambda d: d["alternative"].update(allocation_sha256=di._digest(d["alternative"]["allocations"][:-1]),
                                                   allocations=d["alternative"]["allocations"][:-1])]
        for edit in edits:
            forged = copy.deepcopy(paired)
            edit(forged)
            self.refused("pinned canonical sha256", snapshot, forged, pin=False)
        self.refused("canonical JSON", snapshot, {"x": float("nan")} | {"y": object()}, pin=False)

    def test_confirmed_physical_expiry_is_refused_even_if_repinned(self):
        snapshot, paired = synthetic()
        paired["physical_expiry_confirmed"] = True
        self.refused("confirmed physical expiry", snapshot, paired)

    def test_published_receipt_is_self_consistent(self):
        paired = json.loads(RECEIPT.read_bytes())
        allocations = paired["alternative"]["allocations"]
        self.assertEqual(di._digest(allocations), paired["alternative"]["allocation_sha256"])
        self.assertEqual(paired["snapshot_sha256"], "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734")
        snapshot, _ = synthetic()
        self.refused("snapshot differs", snapshot, paired, pin=False)


@unittest.skipUnless(os.environ.get("IS50_DOCK_SNAPSHOT") and os.environ.get("IS50_DOCK_DATASET"),
                     "set IS50_DOCK_SNAPSHOT and IS50_DOCK_DATASET")
class RealRebuild(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.snapshot = json.loads(Path(os.environ["IS50_DOCK_SNAPSHOT"]).read_bytes())
        cls.dataset = Path(os.environ["IS50_DOCK_DATASET"])
        cls.paired = json.loads(RECEIPT.read_bytes())

    def test_rebuilds_the_pinned_packet(self):
        packet = build_packet(copy.deepcopy(self.snapshot), self.dataset, copy.deepcopy(self.paired))
        self.assertEqual(di._digest(packet), di.PACKET_SHA256)
        self.assertEqual(sorted(packet["leads"]), ["10596417", "30228a6f", "83cec37e", "99571a54", "a91f55ee",
                                                   "deb80f67", "e9fc26e0"])
        self.assertEqual(packet["primary"]["available_on"], "2026-12-15")
        self.assertEqual((len(packet["protected"]), len(packet["paired"]), len(packet["baskets"])), (96, 1017, 389))
        self.assertNotIn("source", packet["snapshot"])
        self.assertIsNone(packet["leads"]["deb80f67"]["expiry"])

    def copy_dataset(self):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp)
        for name in di.CSV_PINS:
            shutil.copyfile(self.dataset / name, tmp / name)
        return tmp

    def test_crlf_or_edited_csv_is_refused(self):
        tmp = self.copy_dataset()
        raw = (tmp / "salesOrderLines.csv").read_bytes()
        (tmp / "salesOrderLines.csv").write_bytes(raw.replace(b"\n", b"\r\n"))
        with self.assertRaises(PacketRefused) as ctx:
            build_packet(self.snapshot, tmp, self.paired)
        self.assertIn("salesOrderLines.csv does not match", str(ctx.exception))
        tmp = self.copy_dataset()
        raw = (tmp / "supplyShipments.csv").read_bytes()
        (tmp / "supplyShipments.csv").write_bytes(raw.replace(b"2026-12-16 09:00:00", b"2026-12-15 09:00:00", 1))
        with self.assertRaises(PacketRefused):
            build_packet(self.snapshot, tmp, self.paired)

    def test_probe_edits_are_refused(self):
        for edit in (lambda d: d.update(physical_expiry_confirmed=True),
                     lambda d: d["receipt"].update(available_on="2026-12-09"),
                     lambda d: d.update(fefo_orders=180)):
            paired = copy.deepcopy(self.paired)
            edit(paired)
            with self.assertRaises(PacketRefused) as ctx:
                build_packet(self.snapshot, self.dataset, paired)
            self.assertIn("pinned canonical sha256", str(ctx.exception))

    def test_forged_receipt_with_valid_own_digest_fails_final_pin(self):
        paired = copy.deepcopy(self.paired)
        allocations = paired["alternative"]["allocations"]
        allocations.append(dict(allocations[-1]))
        allocations[-1]["quantity"] += 1
        paired["alternative"]["allocation_sha256"] = di._digest(allocations)
        with self.assertRaises(PacketRefused) as ctx:
            build_packet(self.snapshot, self.dataset, paired)
        self.assertIn("pinned canonical sha256", str(ctx.exception))
        with mock.patch.object(di, "RECEIPT_SHA256", di._digest(paired)), self.assertRaises(PacketRefused) as ctx:
            build_packet(self.snapshot, self.dataset, paired)
        self.assertIn("pinned packet", str(ctx.exception))      # even a re-pinned receipt cannot reach the packet

    def test_edited_snapshot_is_refused_before_any_claim(self):
        snapshot = copy.deepcopy(self.snapshot)
        snapshot["lots"][0]["quantity"] += 1
        with self.assertRaises(PacketRefused) as ctx:
            build_packet(snapshot, self.dataset, self.paired)
        self.assertIn("snapshot differs", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
