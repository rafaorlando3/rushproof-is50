"""IS50-HORA-1420 (Claude). Contract tests for rushproof.expiry_window.window, written before the producer.

The official productInventory.csv is never copied into the repository or written. Tests that need it read
the directory from IS50_DATASET and are skipped when it is absent. The independent oracle below reads the
same CSV with the standard library only and is checked first against the facts reproduced from the
contest CSV (PART006). Run: IS50_DATASET=<dataset dir> python3 -B -m unittest tests.test_expiry_window
"""

import builtins
import copy
import csv
import datetime as dt
import hashlib
import os
import pathlib
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from unittest import mock

try:
    from rushproof import expiry_window as ew
except ImportError as error:  # Red until the producer exists.
    ew = None
    IMPORT_ERROR = error

INVENTORY = "productInventory.csv"
INVENTORY_SHA256 = "18791bc28acfb60d9817953a66834a31b1417be0d794702c0a09ca5274315104"
LOCATION = "LOC-WARE-001"
SHELF_DAYS = 21
TOP_KEYS = {"sku", "ship_by", "inventory_sha256", "strict", "inclusive", "windows"}
RULE_KEYS = {"first_id", "first_quantity", "total"}
WINDOW_KEYS = {"start", "first_id", "first_quantity", "total"}
ZERO_LOT = "3a96c0df-e41a-4aa3-a82c-c1aac5ea5f48"  # PART001 with quantity 0 in the official CSV.


def dataset_dir():
    value = os.getenv("IS50_DATASET")
    return Path(value) if value else None


# ---------------------------------------------------------------- independent oracle

def oracle_lots(directory):
    with open(Path(directory) / INVENTORY, newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    lots = []
    for row in rows:
        if row["LocationId"] != LOCATION:
            continue
        quantity = Decimal(row["Quantity"])
        if quantity <= 0 or quantity != quantity.to_integral_value():
            continue
        lots.append({
            "id": row["id"],
            "sku": row["ProductId"],
            "quantity": int(quantity),
            "expires": dt.datetime.strptime(row["ExpirationDate"], "%Y-%m-%d %H:%M:%S"),
        })
    return lots


def oracle_rule(lots, eligible, key):
    chosen = sorted((lot for lot in lots if eligible(lot)), key=key)
    return {
        "first_id": chosen[0]["id"] if chosen else None,
        "first_quantity": chosen[0]["quantity"] if chosen else 0,
        "total": sum(lot["quantity"] for lot in chosen),
    }


def oracle(directory, sku, ship_by):
    lots = [lot for lot in oracle_lots(directory) if lot["sku"] == sku]
    day = dt.date.fromisoformat(ship_by)
    limit = day + dt.timedelta(days=SHELF_DAYS)
    by_day = lambda lot: (lot["expires"].date(), lot["id"])
    by_time = lambda lot: (lot["expires"], lot["id"])
    start = dt.datetime.combine(day, dt.time()) + dt.timedelta(days=SHELF_DAYS)

    def at(clock):
        return oracle_rule(lots, lambda lot: lot["expires"] > clock, by_time)

    drops = sorted({lot["expires"] for lot in lots if lot["expires"].date() == limit and lot["expires"] > start})
    windows = [{"start": "00:00:00", **at(start)}]
    for moment in drops:
        windows.append({"start": moment.strftime("%H:%M:%S"), **at(moment)})
    return {
        "sku": sku,
        "ship_by": ship_by,
        "inventory_sha256": INVENTORY_SHA256,
        "strict": oracle_rule(lots, lambda lot: lot["expires"].date() > limit, by_day),
        "inclusive": oracle_rule(lots, lambda lot: lot["expires"].date() >= limit, by_day),
        "windows": windows,
    }


class Base(unittest.TestCase):
    def need_module(self):
        if ew is None:
            self.fail(f"rushproof.expiry_window is missing: {IMPORT_ERROR}")
        self.assertTrue(callable(getattr(ew, "window", None)), "window() is missing")

    def need_dataset(self):
        directory = dataset_dir()
        if directory is None:
            self.skipTest("IS50_DATASET is not set")
        path = directory / INVENTORY
        if not path.is_file():
            self.fail(f"IS50_DATASET configured but {path} not found")
        if hashlib.sha256(path.read_bytes()).hexdigest() != INVENTORY_SHA256:
            self.fail("IS50_DATASET does not hold the official productInventory.csv")
        return directory


class OracleFacts(Base):
    """The oracle reproduces the facts reproduced from the official CSV, before any producer exists."""

    def test_part006_facts(self):
        directory = self.need_dataset()
        lots = oracle_lots(directory)
        self.assertEqual(len(lots), 119, "119 positive lots, the zero lot excluded")
        self.assertNotIn(ZERO_LOT, {lot["id"] for lot in lots})
        result = oracle(directory, "PART006", "2026-12-20")
        self.assertEqual((result["strict"]["first_quantity"], result["strict"]["total"]), (670, 1630))
        self.assertEqual((result["inclusive"]["first_quantity"], result["inclusive"]["total"]), (790, 2670))
        self.assertEqual([(w["start"], w["first_quantity"], w["total"]) for w in result["windows"]],
                         [("00:00:00", 250, 2670), ("12:46:00", 790, 2420), ("12:48:00", 670, 1630)])
        earlier = oracle(directory, "PART006", "2026-12-11")
        self.assertEqual(earlier["strict"]["total"], 2670)
        self.assertEqual(earlier["strict"]["first_quantity"], 790, "by day the uid breaks the 10/01 tie")
        self.assertEqual(earlier["windows"][0]["first_quantity"], 250, "by time the 12:46 lot comes first")
        late = oracle(directory, "PART006", "2028-01-01")
        empty = {"first_id": None, "first_quantity": 0, "total": 0}
        self.assertEqual((late["strict"], late["inclusive"]), (empty, empty))
        self.assertEqual(late["windows"], [{"start": "00:00:00", **empty}])


class Contract(Base):
    def test_module_and_function_exist(self):
        self.need_module()

    def test_part006_on_2026_12_20_exact(self):
        self.need_module()
        directory = self.need_dataset()
        result = ew.window(directory, "PART006", "2026-12-20")
        self.assertEqual(set(result), TOP_KEYS)
        self.assertEqual(result["sku"], "PART006")
        self.assertEqual(result["ship_by"], "2026-12-20")
        self.assertEqual(result["inventory_sha256"], INVENTORY_SHA256)
        self.assertEqual(result["strict"], {"first_id": "37cc8de1-a77f-4486-a07b-b07cfdb335d2", "first_quantity": 670, "total": 1630})
        self.assertEqual(result["inclusive"], {"first_id": "4a296906-5ded-4741-a11e-22ee9936ac39", "first_quantity": 790, "total": 2670})
        self.assertEqual(result["windows"], [
            {"start": "00:00:00", "first_id": "ff7cdb7c-2da2-42eb-978b-c5a4f0ccee74", "first_quantity": 250, "total": 2670},
            {"start": "12:46:00", "first_id": "4a296906-5ded-4741-a11e-22ee9936ac39", "first_quantity": 790, "total": 2420},
            {"start": "12:48:00", "first_id": "37cc8de1-a77f-4486-a07b-b07cfdb335d2", "first_quantity": 670, "total": 1630},
        ])

    def test_part006_same_total_but_day_and_time_pick_different_first_lots(self):
        self.need_module()
        result = ew.window(self.need_dataset(), "PART006", "2026-12-11")
        self.assertEqual(result["strict"]["total"], 2670)
        self.assertEqual(result["windows"][0]["total"], 2670)
        self.assertEqual(result["strict"]["first_quantity"], 790)
        self.assertEqual(result["windows"][0]["first_quantity"], 250)
        self.assertEqual(len(result["windows"]), 1, "no drop on that day")

    def test_nothing_eligible(self):
        self.need_module()
        result = ew.window(self.need_dataset(), "PART006", "2028-01-01")
        empty = {"first_id": None, "first_quantity": 0, "total": 0}
        self.assertEqual(result["strict"], empty)
        self.assertEqual(result["inclusive"], empty)
        self.assertEqual(result["windows"], [{"start": "00:00:00", **empty}])

    def test_types_are_exact(self):
        self.need_module()
        result = ew.window(self.need_dataset(), "PART006", "2026-12-20")
        for rule in ("strict", "inclusive"):
            self.assertEqual(set(result[rule]), RULE_KEYS)
            self.assertIs(type(result[rule]["first_quantity"]), int)
            self.assertIs(type(result[rule]["total"]), int)
            self.assertIsInstance(result[rule]["first_id"], (str, type(None)))
        self.assertIsInstance(result["windows"], list)
        for window in result["windows"]:
            self.assertEqual(set(window), WINDOW_KEYS)
            self.assertRegex(window["start"], r"^\d{2}:\d{2}:\d{2}$")
            self.assertIs(type(window["first_quantity"]), int)
            self.assertIs(type(window["total"]), int)

    def test_accepts_str_and_path(self):
        self.need_module()
        directory = self.need_dataset()
        self.assertEqual(ew.window(str(directory), "PART006", "2026-12-20"), ew.window(directory, "PART006", "2026-12-20"))


class OracleSweep(Base):
    """Every SKU, every boundary day of every lot: the producer matches the independent oracle."""

    def test_all_skus_and_boundaries_match_the_oracle(self):
        self.need_module()
        directory = self.need_dataset()
        lots = oracle_lots(directory)
        cases = set()
        for lot in lots:
            boundary = lot["expires"].date() - dt.timedelta(days=SHELF_DAYS)
            for shift in (-1, 0, 1):
                cases.add((lot["sku"], (boundary + dt.timedelta(days=shift)).isoformat()))
        self.assertGreater(len({sku for sku, _ in cases}), 1, "more than one SKU")
        mismatches = []
        for sku, ship_by in sorted(cases):
            got = ew.window(directory, sku, ship_by)
            want = oracle(directory, sku, ship_by)
            if got != want:
                mismatches.append((sku, ship_by))
        self.assertEqual(mismatches[:5], [], f"{len(mismatches)} of {len(cases)} cases differ")

    def test_window_shape_invariants(self):
        self.need_module()
        directory = self.need_dataset()
        for sku in sorted({lot["sku"] for lot in oracle_lots(directory)}):
            for ship_by in ("2026-12-11", "2026-12-20"):
                result = ew.window(directory, sku, ship_by)
                windows = result["windows"]
                self.assertTrue(windows, sku)
                self.assertEqual(windows[0]["start"], "00:00:00")
                starts = [w["start"] for w in windows]
                self.assertEqual(starts, sorted(set(starts)), f"{sku} {ship_by}: increasing distinct instants")
                totals = [w["total"] for w in windows]
                self.assertTrue(all(b < a for a, b in zip(totals, totals[1:])), f"{sku} {ship_by}: each window is a drop")
                self.assertEqual(result["strict"]["total"], windows[-1]["total"], "after the last drop only later days remain")
                self.assertGreaterEqual(result["inclusive"]["total"], windows[0]["total"], "inclusive by day is at least the midnight total")

    def test_zero_quantity_lot_is_never_counted(self):
        self.need_module()
        directory = self.need_dataset()
        for ship_by in ("2026-12-11", "2028-08-01", "2028-08-02", "2028-08-03"):
            result = ew.window(directory, "PART001", ship_by)
            ids = {result["strict"]["first_id"], result["inclusive"]["first_id"]} | {w["first_id"] for w in result["windows"]}
            self.assertNotIn(ZERO_LOT, ids, ship_by)
            self.assertEqual(result, oracle(directory, "PART001", ship_by), ship_by)


class Inputs(Base):
    def test_invalid_inputs_raise_value_error(self):
        self.need_module()
        directory = self.need_dataset()
        for sku in ("PART999", "part006", " PART006", "PART006 ", ""):
            with self.subTest(sku=sku), self.assertRaises(ValueError):
                ew.window(directory, sku, "2026-12-20")
        for ship_by in ("2026-02-30", "2026-12-20T00:00:00", "20/12/2026", "2026-12-2", "", " 2026-12-20", "2026-13-01"):
            with self.subTest(ship_by=ship_by), self.assertRaises(ValueError):
                ew.window(directory, "PART006", ship_by)

    def test_unrepresentable_shelf_cutoff_is_an_input_error(self):
        self.need_module()
        with self.assertRaises(ValueError):
            ew.window(self.need_dataset(), "PART006", "9999-12-31")

    def test_missing_inventory_raises(self):
        self.need_module()
        with tempfile.TemporaryDirectory() as empty, self.assertRaises((ValueError, FileNotFoundError, OSError)):
            ew.window(empty, "PART006", "2026-12-20")


class Integrity(Base):
    def test_changed_bytes_are_refused(self):
        self.need_module()
        directory = self.need_dataset()
        original = (directory / INVENTORY).read_bytes()
        variants = {
            "one quantity": original.replace(b",PART006,250.0,", b",PART006,251.0,", 1),
            "line endings": original.replace(b"\r\n", b"\n"),
            "trailing byte": original + b"\n",
        }
        for name, data in variants.items():
            self.assertNotEqual(data, original, name)
            with self.subTest(name=name), tempfile.TemporaryDirectory() as scratch:
                (Path(scratch) / INVENTORY).write_bytes(data)
                with self.assertRaises(ValueError):
                    ew.window(scratch, "PART006", "2026-12-20")

    def test_reads_the_inventory_once_and_hashes_those_bytes(self):
        self.need_module()
        directory = self.need_dataset()
        target = (directory / INVENTORY).resolve()
        opened = []
        depth = [0]

        def counted(real, path_of):
            # Count only the outermost read, whatever API the producer uses (open, Path.open, read_bytes).
            def wrapper(*args, **kwargs):
                try:
                    hit = Path(path_of(args)).resolve() == target
                except (TypeError, ValueError, IndexError):
                    hit = False
                if hit and depth[0] == 0:
                    opened.append(path_of(args))
                depth[0] += hit
                try:
                    return real(*args, **kwargs)
                finally:
                    depth[0] -= hit
            return wrapper

        first_arg = lambda args: args[0]
        patches = [
            mock.patch("builtins.open", counted(builtins.open, first_arg)),
            mock.patch("io.open", counted(builtins.open, first_arg)),
            mock.patch.object(pathlib.Path, "open", counted(pathlib.Path.open, first_arg)),
            mock.patch.object(pathlib.Path, "read_bytes", counted(pathlib.Path.read_bytes, first_arg)),
            mock.patch.object(pathlib.Path, "read_text", counted(pathlib.Path.read_text, first_arg)),
        ]
        for patch in patches:
            patch.start()
        try:
            ew.window(directory, "PART006", "2026-12-20")
        finally:
            for patch in reversed(patches):
                patch.stop()
        self.assertEqual(len(opened), 1, "one read per call, so the hash covers the bytes used")

    def test_no_mutation_and_independent_results(self):
        self.need_module()
        directory = self.need_dataset()
        path = directory / INVENTORY
        before = (path.read_bytes(), path.stat().st_mtime_ns)
        first = ew.window(directory, "PART006", "2026-12-20")
        snapshot = copy.deepcopy(first)
        first["windows"].append({"start": "23:59:59"})
        first["strict"]["total"] = -1
        second = ew.window(directory, "PART006", "2026-12-20")
        self.assertEqual(second, snapshot, "a caller cannot change later results")
        self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), before, "dataset untouched")


if __name__ == "__main__":
    unittest.main()
