"""IS50-JANELA-1450 (Claude). Contract tests for rushproof.dispatch_history.paired_window and its CLI.

Same requested delivery, two ship dates: the committed (original) and the earlier requested one. Over the
same matched history (whole single-shipment orders of the same customer, route and basket count, age
strictly greater than the longer window), how many deliveries fit each window. History, not a forecast,
never a booking. Official CSVs come from IS50_DATASET (read only). The oracle uses only the standard library.
Run: IS50_DATASET=<dataset dir> python3 -B -m unittest tests.test_dispatch_paired
"""

import builtins
import csv
import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest
from collections import defaultdict
from decimal import Decimal
from pathlib import Path
from unittest import mock

try:
    from rushproof import dispatch_history as dh
except ImportError as error:  # Red until the producer exists.
    dh = None
    IMPORT_ERROR = error

ROOT = Path(__file__).resolve().parents[1]
PINS = {
    "salesOrders.csv": "c69f348703a51cf5eddb7a8397734d513f77bf786a12e9806473c65badaad0f1",
    "salesOrderLines.csv": "3f3366b587f2eb19a53517fe208662f3e0b62023d812f618ec6ce438ece23496",
    "salesShipments.csv": "36029ccddf1173d4a2b91f51c79fbbd0cdad23180e7912ed8c4f27e4f24dc705",
    "salesShipmentLines.csv": "77244e2237fb9b971f25c6221fa4e8ae69796a2efd84e772ec76907fd8731c53",
}
AS_OF = dt.date(2026, 12, 11)
ORIGIN = "LOC-WARE-001"
KEYS = {"order_id", "baskets", "as_of", "original_ship", "earlier_ship", "requested_delivery", "original_days",
        "earlier_days", "total", "within_original", "within_earlier", "later", "open", "booking_confirmed"}
INT_KEYS = {"baskets", "original_days", "earlier_days", "total", "within_original", "within_earlier", "later", "open"}

THREE_BASKETS = "58348685-6eb1-4bef-aed7-34168052eb3c"
ONE_BASKET = "609c449b-e57e-419d-a534-5d4a45ead745"
NO_GAIN = "2fdbe2bf-9b77-4f78-91ea-6f19e58e704c"
NEGATIVE_WINDOW = "e96ebf89-7b96-430d-9c8a-8178e0f21fb3"   # requested delivery before the committed ship date
SAME_DAY_WINDOW = "9ad1f6cd-aa7f-429e-975b-d25ec1bc4408"   # requested delivery on the committed ship date
INVALID = {
    "RequestShipDate equal to CommittedShipDate": "95043434-89e2-4c7c-8ab4-4c76c5d72501",
    "RequestShipDate before 11/12": "f066d9cd-6698-45a9-b1bc-4076e169d549",
    "Closed order": "a89bf5a4-4306-4095-b0b3-30db5b8e2261",
    "PartialShip order": "12879be1-306f-43e7-870c-98942972b42e",
    "truncated id": "58348685",
    "unknown id": "00000000-0000-0000-0000-000000000000",
}

EXPECTED = {
    THREE_BASKETS: dict(baskets=3, original_ship="2026-12-23", earlier_ship="2026-12-22", requested_delivery="2026-12-24",
                        original_days=1, earlier_days=2, total=57, within_original=22, within_earlier=32, later=18, open=7),
    ONE_BASKET: dict(baskets=1, original_ship="2026-12-23", earlier_ship="2026-12-21", requested_delivery="2026-12-24",
                     original_days=1, earlier_days=3, total=101, within_original=35, within_earlier=82, later=18, open=1),
    NO_GAIN: dict(baskets=1, original_ship="2026-12-23", earlier_ship="2026-12-22", requested_delivery="2026-12-29",
                  original_days=6, earlier_days=7, total=99, within_original=96, within_earlier=96, later=0, open=3),
    NEGATIVE_WINDOW: dict(baskets=3, original_ship="2027-01-19", earlier_ship="2027-01-17", requested_delivery="2027-01-18",
                          original_days=-1, earlier_days=1, total=75, within_original=0, within_earlier=33, later=38, open=4),
    SAME_DAY_WINDOW: dict(baskets=3, original_ship="2026-12-17", earlier_ship="2026-12-16", requested_delivery="2026-12-17",
                          original_days=0, earlier_days=1, total=64, within_original=12, within_earlier=22, later=39, open=3),
}
for _id, _row in EXPECTED.items():
    EXPECTED[_id] = {"order_id": _id, "as_of": "2026-12-11", **_row, "booking_confirmed": False}


def dataset_dir():
    value = os.getenv("IS50_DATASET")
    return Path(value) if value else None


# ---------------------------------------------------------------- independent oracle

def _rows(directory, name):
    with open(Path(directory) / name, newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def _day(value):
    return dt.date.fromisoformat(value[:10])


def _qty(value):
    number = Decimal(value)
    return int(number) if number == number.to_integral_value() else 0


class Oracle:
    def __init__(self, directory):
        self.orders = {r["ID"]: r for r in _rows(directory, "salesOrders.csv")}
        self.active = defaultdict(int)
        for r in _rows(directory, "salesOrderLines.csv"):
            if r["Status"] == "Active" and _qty(r["Quantity"]) > 0:
                self.active[r["OrderId"]] += _qty(r["Quantity"])
        self.shipments = _rows(directory, "salesShipments.csv")
        self.owner, self.total, self.shipped = {}, defaultdict(int), defaultdict(int)
        for r in _rows(directory, "salesShipmentLines.csv"):
            self.owner[r["ShipmentId"]] = r["OrderId"]
            self.total[r["ShipmentId"]] += _qty(r["Quantity"])
            self.shipped[r["OrderId"]] += _qty(r["Quantity"])
        self.positive = defaultdict(set)
        for sid, total in self.total.items():
            if total > 0:
                self.positive[self.owner[sid]].add(sid)

    def paired(self, order_id):
        o = self.orders[order_id]
        baskets = self.active[order_id]
        original, earlier, wanted = _day(o["CommittedShipDate"]), _day(o["RequestShipDate"]), _day(o["RequestedDeliveryDate"])
        original_days, earlier_days = (wanted - original).days, (wanted - earlier).days
        counts = dict(total=0, within_original=0, within_earlier=0, later=0, open=0)
        for s in self.shipments:
            total = self.total[s["ID"]]
            if total <= 0 or total != baskets or s["CustomerId"] != o["CustomerId"] or s["OriginId"] != ORIGIN \
                    or s["DestinationId"] != o["ShipTo"]:
                continue
            past = self.owner[s["ID"]]
            if len(self.positive[past]) != 1 or self.active[past] != total:
                continue
            if (AS_OF - _day(s["ShipDate"])).days <= max(original_days, earlier_days):
                continue
            if s["Status"] == "Delivered" and s["DeliveryDate"]:
                transit = (_day(s["DeliveryDate"]) - _day(s["ShipDate"])).days
                counts["total"] += 1
                counts["within_original"] += transit <= original_days
                counts["within_earlier"] += transit <= earlier_days
                counts["later"] += transit > earlier_days
            elif s["Status"] == "Shipped" and not s["DeliveryDate"]:
                counts["total"] += 1
                counts["open"] += 1
        return {"order_id": order_id, "baskets": baskets, "as_of": AS_OF.isoformat(),
                "original_ship": original.isoformat(), "earlier_ship": earlier.isoformat(),
                "requested_delivery": wanted.isoformat(), "original_days": original_days,
                "earlier_days": earlier_days, **counts, "booking_confirmed": False}


class Base(unittest.TestCase):
    _oracle = None

    def need_function(self):
        if dh is None:
            self.fail(f"rushproof.dispatch_history is missing: {IMPORT_ERROR}")
        self.assertTrue(callable(getattr(dh, "paired_window", None)), "paired_window() is missing")

    def need_dataset(self):
        directory = dataset_dir()
        if directory is None:
            self.skipTest("IS50_DATASET is not set")
        for name, digest in PINS.items():
            path = directory / name
            if not path.is_file():
                self.fail(f"IS50_DATASET is set but {path} is missing")
            if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                self.fail(f"IS50_DATASET does not hold the official {name}")
        return directory

    def oracle(self, directory):
        if Base._oracle is None:
            Base._oracle = Oracle(directory)
        return Base._oracle

    def cli(self, *args):
        env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
        return subprocess.run([sys.executable, "-B", "-m", "rushproof.dispatch_history", *map(str, args)],
                              cwd=ROOT, env=env, capture_output=True, text=True, timeout=120)


class OracleFacts(Base):
    """The oracle reproduces the reported cases, checked without any producer."""

    def test_reported_and_boundary_cases(self):
        directory = self.need_dataset()
        oracle = self.oracle(directory)
        for order_id, expected in EXPECTED.items():
            self.assertEqual(oracle.paired(order_id), expected, order_id[:8])
        self.assertEqual(EXPECTED[NO_GAIN]["within_original"], EXPECTED[NO_GAIN]["within_earlier"], "null-gain case")


class Function(Base):
    def test_function_exists(self):
        self.need_function()

    def test_critical_cases_exact(self):
        self.need_function()
        directory = self.need_dataset()
        for order_id, expected in EXPECTED.items():
            with self.subTest(order=order_id[:8]):
                self.assertEqual(dh.paired_window(directory, order_id), expected)

    def test_keys_types_and_invariants(self):
        self.need_function()
        directory = self.need_dataset()
        for order_id in EXPECTED:
            result = dh.paired_window(str(directory), order_id)
            self.assertEqual(set(result), KEYS)
            self.assertIs(result["booking_confirmed"], False)
            for key in INT_KEYS:
                self.assertIs(type(result[key]), int, key)
            for key in ("as_of", "original_ship", "earlier_ship", "requested_delivery"):
                self.assertRegex(result[key], r"^\d{4}-\d{2}-\d{2}$", key)
            self.assertEqual(result["total"], result["within_earlier"] + result["later"] + result["open"], "same sample")
            self.assertLessEqual(result["within_original"], result["within_earlier"], "cumulative, not added")
            if result["original_days"] < 0:
                self.assertEqual(result["within_original"], 0, "negative window: nothing fits, not truncated to 0 days")

    def test_negative_window_is_not_truncated(self):
        self.need_function()
        result = dh.paired_window(self.need_dataset(), NEGATIVE_WINDOW)
        self.assertEqual(result["original_days"], -1)
        self.assertEqual(result["within_original"], 0)
        same_day = dh.paired_window(self.need_dataset(), SAME_DAY_WINDOW)
        self.assertEqual((same_day["original_days"], same_day["within_original"]), (0, 12), "0 days still counts same-day deliveries")

    def test_invalid_orders_raise(self):
        self.need_function()
        directory = self.need_dataset()
        for reason, order_id in INVALID.items():
            with self.subTest(reason=reason), self.assertRaises(ValueError):
                dh.paired_window(directory, order_id)

    def test_previous_contracts_kept(self):
        self.need_function()
        directory = self.need_dataset()
        matched = dh.matched_history(directory, THREE_BASKETS)
        self.assertEqual(matched["requested"], {"days": 2, "excluded_recent": 1, "in_time": 32, "late_observed": 18, "open_past_window": 7})
        old = dh.history(directory, ONE_BASKET)
        self.assertEqual(old["all_sizes"], {"delivered": 346, "in_transit": 19, "within_requested": 289, "within_committed": 346, "overdue_open": 8})

    def test_changed_bytes_refused(self):
        self.need_function()
        directory = self.need_dataset()
        for name in PINS:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as scratch:
                for other in PINS:
                    data = (directory / other).read_bytes()
                    (Path(scratch) / other).write_bytes(data + b"\n" if other == name else data)
                with self.assertRaises(ValueError):
                    dh.paired_window(scratch, THREE_BASKETS)

    def test_reads_each_csv_once(self):
        self.need_function()
        directory = self.need_dataset()
        targets = {(directory / name).resolve(): name for name in PINS}
        opened = defaultdict(int)
        depth = [0]

        def counted(real):
            def wrapper(*args, **kwargs):
                try:
                    hit = targets.get(Path(args[0]).resolve())
                except (TypeError, ValueError, IndexError):
                    hit = None
                if hit and depth[0] == 0:
                    opened[hit] += 1
                depth[0] += bool(hit)
                try:
                    return real(*args, **kwargs)
                finally:
                    depth[0] -= bool(hit)
            return wrapper

        patches = [mock.patch("builtins.open", counted(builtins.open)), mock.patch("io.open", counted(builtins.open)),
                   mock.patch.object(pathlib.Path, "open", counted(pathlib.Path.open)),
                   mock.patch.object(pathlib.Path, "read_bytes", counted(pathlib.Path.read_bytes)),
                   mock.patch.object(pathlib.Path, "read_text", counted(pathlib.Path.read_text))]
        for patch in patches:
            patch.start()
        try:
            dh.paired_window(directory, THREE_BASKETS)
        finally:
            for patch in reversed(patches):
                patch.stop()
        self.assertEqual(dict(opened), {name: 1 for name in PINS})


class Cli(Base):
    def test_json_matches_the_oracle(self):
        directory = self.need_dataset()
        oracle = self.oracle(directory)
        for order_id in (THREE_BASKETS, NO_GAIN, NEGATIVE_WINDOW):
            with self.subTest(order=order_id[:8]):
                run = self.cli(directory, order_id, "--json")
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual(json.loads(run.stdout), oracle.paired(order_id))

    def test_text_names_both_dates_the_same_sample_and_no_promise(self):
        directory = self.need_dataset()
        run = self.cli(directory, THREE_BASKETS)
        self.assertEqual(run.returncode, 0, run.stderr)
        text = run.stdout
        self.assertTrue(text.strip(), "text output by default")
        self.assertNotIn("{", text.strip()[:1], "default output is text, not JSON")
        for fact in ("2026-12-23", "2026-12-22", "2026-12-24", "2026-12-11"):
            self.assertIn(fact, text, fact)
        for number in ("57", "22", "32", "18", "7"):
            self.assertRegex(text, rf"\b{number}\b", number)
        self.assertNotRegex(text, r"(?i)\b(guarantee[sd]?|authori[sz]ed|approved|safe to ship|will arrive)\b",
                            "no authorization or promise")
        self.assertTrue(text.isascii(), "plain English text")

    def test_errors_exit_non_zero_with_short_stderr_and_empty_stdout(self):
        directory = self.need_dataset()
        cases = {
            "invalid order": (directory, INVALID["RequestShipDate equal to CommittedShipDate"]),
            "unknown order": (directory, INVALID["unknown id"]),
        }
        with tempfile.TemporaryDirectory() as empty:
            cases["missing dataset"] = (empty, THREE_BASKETS)
            for name, args in cases.items():
                for extra in ((), ("--json",)):
                    with self.subTest(case=name, extra=extra):
                        run = self.cli(*args, *extra)
                        self.assertNotEqual(run.returncode, 0)
                        self.assertEqual(run.stdout, "")
                        self.assertTrue(run.stderr.strip())
                        self.assertNotIn("Traceback", run.stderr)
                        self.assertLessEqual(len(run.stderr.strip().splitlines()), 3, "short message")


# Compare the two displayed shipment windows on the same historical population.
ISO = re.compile(r"\d{4}-\d{2}-\d{2}")
NO_GAIN_WORDS = re.compile(r"(?i)\b(no|zero) (gain|additional|extra|more|difference)\b|\bdoes not (help|change|add)\b"
                           r"|\bnothing (more|extra)\b|\bsame (count|number|result)\b")


def _days_phrase_ok(line, days):
    if days < 0:
        return re.search(r"(?i)\bafter\b", line) is not None
    if days == 0:
        return re.search(r"(?i)\bsame day\b", line) is not None
    return re.search(rf"\b{days} days?\b", line) is not None


def text_problems(text, case):
    """Every broken rule of the text contract, as short labels. An empty list means the text complies."""
    problems = []
    lines = [line for line in text.splitlines() if line.strip()]
    plain = ISO.sub(" ", text.replace(case["order_id"], " ").replace(case["order_id"][:8], " "))
    if not text.isascii():
        problems.append("not ASCII")
    if not lines or "Hold" not in lines[0]:
        problems.append("first line without Hold")
    if any(len(line) > 80 for line in text.splitlines()):
        problems.append("line over 80 columns")
    if len(text.split()) > 80:
        problems.append("over 80 words")
    if ";" in text or "\u2014" in text or "\u2013" in text or " - " in text:
        problems.append("semicolon or dash")
    if re.search(r"-\s*\d", plain):
        problems.append("negative number shown")
    if re.search(r"\b0\s*d\b", plain):
        problems.append("0d shown")
    if re.search(r"(?i)%|\+|\bprobabilit|\blikel|\bchance\b|\bguarantee|\bapproved\b|\bauthori[sz]ed\b|\breleased?\b"
                 r"|\bsafe to ship\b|\bwill arrive\b", plain):
        problems.append("sum, probability or release")
    for label, pattern in {"customer acceptance": r"(?i)\bcustomer\b.*\baccept|\baccept\w*\b.*\bcustomer\b",
                           "dock": r"(?i)\bdock", "carrier": r"(?i)\bcarrier", "expiry": r"(?i)\bexpir"}.items():
        if not re.search(pattern, text):
            problems.append(f"pending point missing: {label}")
    for label, pattern in {"cutoff": re.escape(case["as_of"]), "history": r"(?i)\bhistor",
                           "not a forecast": r"(?i)\bforecast|\bpredict", "route": r"(?i)\broute",
                           "customer": r"(?i)\bcustomer", "size": r"(?i)\bsize|\bbasket", "SKU": r"\bSKUs?\b"}.items():
        if not re.search(pattern, text):
            problems.append(f"missing {label}")
    total = case["total"]
    for ship, fits, days in (("original_ship", "within_original", "original_days"),
                             ("earlier_ship", "within_earlier", "earlier_days")):
        fraction = f"{case[fits]}/{total}"
        match = [line for line in lines if case[ship] in line and re.search(rf"\b{fraction}\b", line) and case["requested_delivery"] in line]
        if not match:
            problems.append(f"no single line with {ship}, {fraction} and requested delivery")
        elif not _days_phrase_ok(match[0], case[days]):
            problems.append(f"{ship} line does not state its time in words")
    if total:
        without_ratios = re.sub(rf"\b\d+/{total}\b", " ", plain)
        if re.search(rf"\b{total}\b", without_ratios):
            problems.append("denominator repeated outside the two fractions")
        for label, value, words in (("longer", case["later"], r"(?i)\blonger|\blate"),
                                    ("open", case["open"], r"(?i)\bopen|\btransit")):
            if not (re.search(rf"\b{value}\b", plain) and re.search(words, text)):
                problems.append(f"{label} count not stated")
        no_gain = case["within_original"] == case["within_earlier"]
        if no_gain and not NO_GAIN_WORDS.search(text):
            problems.append("null gain not stated")
        if not no_gain and NO_GAIN_WORDS.search(text):
            problems.append("null gain stated without being null")
    return problems


class TextClarity(Base):
    def _text(self, order_id):
        directory = self.need_dataset()
        run = self.cli(directory, order_id)
        self.assertEqual(run.returncode, 0, run.stderr)
        return run.stdout

    def test_every_critical_case_meets_the_text_contract(self):
        for order_id, case in EXPECTED.items():
            with self.subTest(order=order_id[:8]):
                self.assertEqual(text_problems(self._text(order_id), case), [])

    def test_full_match_and_numeric_id_suffix_are_not_extra_denominators(self):
        for prefix in ("0309cafb", "521efd88"):
            directory = self.need_dataset()
            with open(directory / "salesOrders.csv", encoding="utf-8-sig", newline="") as f:
                order_id, = [row["ID"] for row in csv.DictReader(f) if row["ID"].startswith(prefix)]
            case = self.oracle(directory).paired(order_id)
            text = self._text(order_id)
            self.assertEqual(text_problems(text, case), [])
            repeated = text + f"Sample size {case['total']}."
            self.assertIn("denominator repeated outside the two fractions", text_problems(repeated, case))

    def test_action_first_and_lines_within_80_columns(self):
        text = self._text(THREE_BASKETS)
        self.assertIn("Hold", text.splitlines()[0])
        self.assertLessEqual(max(len(line) for line in text.splitlines()), 80)

    def test_ship_after_requested_delivery_is_said_in_words(self):
        problems = text_problems(self._text(NEGATIVE_WINDOW), EXPECTED[NEGATIVE_WINDOW])
        self.assertNotIn("negative number shown", problems)
        self.assertNotIn("original_ship line does not state its time in words", problems)
        self.assertEqual(problems, [])

    def test_same_day_is_said_in_words(self):
        problems = text_problems(self._text(SAME_DAY_WINDOW), EXPECTED[SAME_DAY_WINDOW])
        self.assertNotIn("0d shown", problems)
        self.assertEqual(problems, [])

    def test_null_gain_is_said_only_when_null(self):
        self.assertEqual(text_problems(self._text(NO_GAIN), EXPECTED[NO_GAIN]), [])
        self.assertNotRegex(self._text(THREE_BASKETS), NO_GAIN_WORDS)


if __name__ == "__main__":
    unittest.main()
