"""IS50-EXPEDICAO-1435 (Claude). Contract tests for rushproof.dispatch_history.history, before the producer.

History of past shipments for an order whose dispatch could move earlier to its RequestShipDate. It counts
what happened on the same route (customer, LOC-WARE-001, ShipTo). It never promises the early dispatch.
Official CSVs come from IS50_DATASET (read only, never copied). An independent oracle below uses only the
standard library. Run: IS50_DATASET=<dataset dir> python3 -B -m unittest tests.test_dispatch_history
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
from collections import defaultdict
from decimal import Decimal
from pathlib import Path
from unittest import mock

try:
    from rushproof import dispatch_history as dh
except ImportError as error:  # Red until the producer exists.
    dh = None
    IMPORT_ERROR = error

PINS = {  # qa/pins.json of the round
    "salesOrders.csv": "c69f348703a51cf5eddb7a8397734d513f77bf786a12e9806473c65badaad0f1",
    "salesOrderLines.csv": "3f3366b587f2eb19a53517fe208662f3e0b62023d812f618ec6ce438ece23496",
    "salesShipments.csv": "36029ccddf1173d4a2b91f51c79fbbd0cdad23180e7912ed8c4f27e4f24dc705",
    "salesShipmentLines.csv": "77244e2237fb9b971f25c6221fa4e8ae69796a2efd84e772ec76907fd8731c53",
}
AS_OF = dt.date(2026, 12, 11)
CUTOFF = dt.datetime(2026, 12, 11, 23, 59, 59)
ORIGIN = "LOC-WARE-001"
TOP_KEYS = {"order_id", "customer_id", "destination", "request_ship", "baskets", "requested_days",
            "committed_days", "all_sizes", "same_size", "booking_confirmed"}
COUNT_KEYS = {"delivered", "in_transit", "within_requested", "within_committed", "overdue_open"}

ONE_BASKET = "609c449b-e57e-419d-a534-5d4a45ead745"    # CUST007, 21/12, 1 basket
THREE_BASKETS = "58348685-6eb1-4bef-aed7-34168052eb3c"  # CUST010, 22/12, 3 baskets
EARLY_FIVE = [ONE_BASKET, "8dedce81-e5bb-4b02-9da2-10eff9b03fae", "2fdbe2bf-9b77-4f78-91ea-6f19e58e704c",
              THREE_BASKETS, "88632401-7018-4dd3-ae68-ba87e11a1e37"]
NEGATIVE = {
    "RequestShipDate equal to CommittedShipDate": "95043434-89e2-4c7c-8ab4-4c76c5d72501",
    "RequestShipDate before 11/12": "f066d9cd-6698-45a9-b1bc-4076e169d549",
    "Closed order": "a89bf5a4-4306-4095-b0b3-30db5b8e2261",
    "PartialShip order": "12879be1-306f-43e7-870c-98942972b42e",
}


def dataset_dir():
    value = os.getenv("IS50_DATASET")
    return Path(value) if value else None


# ---------------------------------------------------------------- independent oracle

def _rows(directory, name):
    with open(Path(directory) / name, newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def _int(value):
    number = Decimal(value)
    return int(number) if number == number.to_integral_value() else None


def _day(value):
    return dt.date.fromisoformat(value[:10])


class Oracle:
    def __init__(self, directory):
        self.orders = {r["ID"]: r for r in _rows(directory, "salesOrders.csv")}
        self.baskets = defaultdict(int)
        for r in _rows(directory, "salesOrderLines.csv"):
            q = _int(r["Quantity"])
            if r["Status"] == "Active" and q and q > 0:
                self.baskets[r["OrderId"]] += q
        self.shipments = _rows(directory, "salesShipments.csv")
        self.totals = defaultdict(int)
        self.shipped = defaultdict(int)
        for r in _rows(directory, "salesShipmentLines.csv"):
            q = _int(r["Quantity"]) or 0
            self.totals[r["ShipmentId"]] += q
            self.shipped[r["OrderId"]] += q

    def eligible(self, order_id):
        o = self.orders.get(order_id)
        if not o or o["Status"] != "Open" or o["Type"] != "Sales":
            return False
        req = _day(o["RequestShipDate"])
        return (req >= max(_day(o["PlacedDate"]), AS_OF) and req < _day(o["CommittedShipDate"])
                and _day(o["RequestedDeliveryDate"]) >= req and _day(o["CommittedDeliveryDate"]) >= req
                and self.baskets[order_id] > 0 and self.shipped[order_id] <= 0)

    def counts(self, o, baskets, requested, committed, same):
        c = dict.fromkeys(sorted(COUNT_KEYS), 0)
        for s in self.shipments:
            total = self.totals[s["ID"]]
            if total <= 0 or s["CustomerId"] != o["CustomerId"] or s["OriginId"] != ORIGIN or s["DestinationId"] != o["ShipTo"]:
                continue
            if dt.datetime.fromisoformat(s["ShipDate"]) > CUTOFF or (same and total != baskets):
                continue
            if s["Status"] == "Delivered" and s["DeliveryDate"]:
                if dt.datetime.fromisoformat(s["DeliveryDate"]) > CUTOFF:
                    continue
                c["delivered"] += 1
                transit = (_day(s["DeliveryDate"]) - _day(s["ShipDate"])).days
                c["within_requested"] += transit <= requested
                c["within_committed"] += transit <= committed
            elif s["Status"] == "Shipped" and not s["DeliveryDate"]:
                c["in_transit"] += 1
                c["overdue_open"] += (AS_OF - _day(s["ShipDate"])).days > requested
        return c

    def history(self, order_id):
        o = self.orders[order_id]
        req = _day(o["RequestShipDate"])
        requested = (_day(o["RequestedDeliveryDate"]) - req).days
        committed = (_day(o["CommittedDeliveryDate"]) - req).days
        baskets = self.baskets[order_id]
        return {
            "order_id": order_id, "customer_id": o["CustomerId"], "destination": o["ShipTo"],
            "request_ship": req.isoformat(), "baskets": baskets,
            "requested_days": requested, "committed_days": committed,
            "all_sizes": self.counts(o, baskets, requested, committed, False),
            "same_size": self.counts(o, baskets, requested, committed, True),
            "booking_confirmed": False,
        }


class Base(unittest.TestCase):
    _oracle = None

    def need_module(self):
        if dh is None:
            self.fail(f"rushproof.dispatch_history is missing: {IMPORT_ERROR}")
        self.assertTrue(callable(getattr(dh, "history", None)), "history() is missing")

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


class OracleFacts(Base):
    """The oracle's two reference cases, checked without any producer."""

    def test_two_cases_and_discriminating_boundaries(self):
        directory = self.need_dataset()
        oracle = self.oracle(directory)
        self.assertEqual(sum(oracle.eligible(o) for o in oracle.orders), 227)
        self.assertEqual(oracle.history(ONE_BASKET), ONE_BASKET_EXPECTED)
        self.assertEqual(oracle.history(THREE_BASKETS), THREE_BASKETS_EXPECTED)
        self.assertTrue(all(oracle.eligible(o) for o in EARLY_FIVE))
        self.assertTrue(not any(oracle.eligible(o) for o in NEGATIVE.values()))


ONE_BASKET_EXPECTED = {
    "order_id": ONE_BASKET, "customer_id": "CUST007", "destination": "LOC-CUST-7", "request_ship": "2026-12-21",
    "baskets": 1, "requested_days": 3, "committed_days": 8,
    "all_sizes": {"delivered": 346, "in_transit": 19, "within_requested": 289, "within_committed": 346, "overdue_open": 8},
    "same_size": {"delivered": 183, "in_transit": 7, "within_requested": 155, "within_committed": 183, "overdue_open": 1},
    "booking_confirmed": False,
}
THREE_BASKETS_EXPECTED = {
    "order_id": THREE_BASKETS, "customer_id": "CUST010", "destination": "LOC-CUST-10", "request_ship": "2026-12-22",
    "baskets": 3, "requested_days": 2, "committed_days": 2,
    "all_sizes": {"delivered": 323, "in_transit": 30, "within_requested": 203, "within_committed": 203, "overdue_open": 23},
    "same_size": {"delivered": 50, "in_transit": 8, "within_requested": 32, "within_committed": 32, "overdue_open": 7},
    "booking_confirmed": False,
}


class Contract(Base):
    def test_module_and_function_exist(self):
        self.need_module()

    def test_one_basket_case_exact(self):
        self.need_module()
        self.assertEqual(dh.history(self.need_dataset(), ONE_BASKET), ONE_BASKET_EXPECTED)

    def test_three_baskets_case_exact(self):
        self.need_module()
        self.assertEqual(dh.history(self.need_dataset(), THREE_BASKETS), THREE_BASKETS_EXPECTED)

    def test_types_and_keys_are_exact(self):
        self.need_module()
        result = dh.history(self.need_dataset(), ONE_BASKET)
        self.assertEqual(set(result), TOP_KEYS)
        self.assertIs(result["booking_confirmed"], False)
        for key in ("baskets", "requested_days", "committed_days"):
            self.assertIs(type(result[key]), int, key)
        for group in ("all_sizes", "same_size"):
            self.assertEqual(set(result[group]), COUNT_KEYS, group)
            for key, value in result[group].items():
                self.assertIs(type(value), int, f"{group}.{key}")
        self.assertRegex(result["request_ship"], r"^\d{4}-\d{2}-\d{2}$")

    def test_accepts_str_and_path(self):
        self.need_module()
        directory = self.need_dataset()
        self.assertEqual(dh.history(str(directory), ONE_BASKET), dh.history(directory, ONE_BASKET))


class Boundaries(Base):
    """Each rule decides the two reference numbers: a wrong rule changes them."""

    def test_rules_that_move_the_numbers(self):
        directory = self.need_dataset()
        oracle = self.oracle(directory)
        o = oracle.orders[ONE_BASKET]
        base = oracle.history(ONE_BASKET)["all_sizes"]
        strict = dict(base)
        strict["within_requested"] = sum(
            1 for s in oracle.shipments if oracle.totals[s["ID"]] > 0 and s["CustomerId"] == o["CustomerId"]
            and s["DestinationId"] == o["ShipTo"] and s["Status"] == "Delivered"
            and (_day(s["DeliveryDate"]) - _day(s["ShipDate"])).days < 3)
        loose = sum(1 for s in oracle.shipments if oracle.totals[s["ID"]] > 0 and s["CustomerId"] == o["CustomerId"]
                    and s["DestinationId"] == o["ShipTo"] and s["Status"] == "Shipped" and (AS_OF - _day(s["ShipDate"])).days >= 3)
        with_zero = sum(1 for s in oracle.shipments if s["CustomerId"] == o["CustomerId"] and s["DestinationId"] == o["ShipTo"]
                        and s["Status"] == "Delivered")
        self.assertNotEqual(strict["within_requested"], base["within_requested"], "<= matters")
        self.assertNotEqual(loose, base["overdue_open"], "> matters")
        self.assertNotEqual(with_zero, base["delivered"], "zero-quantity shipments must be excluded")

    def test_producer_on_the_boundaries(self):
        self.need_module()
        directory = self.need_dataset()
        result = dh.history(directory, ONE_BASKET)
        self.assertEqual(result["all_sizes"]["within_requested"], 289, "transit equal to the requested days counts")
        self.assertEqual(result["all_sizes"]["overdue_open"], 8, "open age equal to the requested days is not overdue")
        self.assertEqual(result["all_sizes"]["delivered"], 346, "zero-quantity shipments are not counted")
        self.assertEqual(result["same_size"]["delivered"], 183, "same size means equal units, not same order")


class Sweep(Base):
    def test_every_eligible_open_order_matches_the_oracle(self):
        self.need_module()
        directory = self.need_dataset()
        oracle = self.oracle(directory)
        ids = sorted(o for o in oracle.orders if oracle.eligible(o))
        self.assertEqual(len(ids), 227)
        wrong = [o for o in ids if dh.history(directory, o) != oracle.history(o)]
        self.assertEqual(wrong[:5], [], f"{len(wrong)} of {len(ids)} differ")

    def test_ineligible_orders_raise(self):
        self.need_module()
        directory = self.need_dataset()
        oracle = self.oracle(directory)
        sample = [o for o in sorted(oracle.orders) if oracle.orders[o]["Status"] == "Open" and not oracle.eligible(o)]
        for status in ("Closed", "FullShip", "PartialShip"):
            sample += [o for o in sorted(oracle.orders) if oracle.orders[o]["Status"] == status][:10]
        self.assertGreater(len(sample), 100)
        accepted = []
        for order_id in sample:
            try:
                dh.history(directory, order_id)
                accepted.append(order_id)
            except ValueError:
                pass
        self.assertEqual(accepted[:5], [], f"{len(accepted)} ineligible orders accepted")


class Inputs(Base):
    def test_negative_controls(self):
        self.need_module()
        directory = self.need_dataset()
        for reason, order_id in NEGATIVE.items():
            with self.subTest(reason=reason), self.assertRaises(ValueError):
                dh.history(directory, order_id)

    def test_invalid_ids(self):
        self.need_module()
        directory = self.need_dataset()
        for order_id in ("609c449b", ONE_BASKET.upper(), " " + ONE_BASKET, ONE_BASKET + " ", "", "not-an-order"):
            with self.subTest(order_id=order_id), self.assertRaises(ValueError):
                dh.history(directory, order_id)


class Integrity(Base):
    def test_changed_bytes_in_any_pinned_csv_are_refused(self):
        self.need_module()
        directory = self.need_dataset()
        for name in PINS:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as scratch:
                for other in PINS:
                    data = (directory / other).read_bytes()
                    (Path(scratch) / other).write_bytes(data + b"\n" if other == name else data)
                with self.assertRaises(ValueError):
                    dh.history(scratch, ONE_BASKET)

    def test_reads_each_csv_once(self):
        self.need_module()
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
            dh.history(directory, ONE_BASKET)
        finally:
            for patch in reversed(patches):
                patch.stop()
        self.assertEqual(dict(opened), {name: 1 for name in PINS})

    def test_no_mutation_and_independent_results(self):
        self.need_module()
        directory = self.need_dataset()
        before = {name: (directory / name).read_bytes() for name in PINS}
        first = dh.history(directory, ONE_BASKET)
        snapshot = copy.deepcopy(first)
        first["all_sizes"]["delivered"] = -1
        first["booking_confirmed"] = True
        self.assertEqual(dh.history(directory, ONE_BASKET), snapshot)
        self.assertEqual({name: (directory / name).read_bytes() for name in PINS}, before)


# ---------------------------------------------------------------- IS50-EXPEDICAO-1435-COORTE
# matched_history: same customer, origin and destination, same basket count, and the historical order sent
# whole in ONE positive shipment. Shipments aged <= days at 11/12 are excluded (excluded_recent), even when
# delivered. The rest: Delivered within days -> in_time, longer -> late_observed, Shipped -> open_past_window.
# Descriptive evidence only: a zero denominator means no evidence, never a rate.

WINDOW_KEYS = {"days", "excluded_recent", "in_time", "late_observed", "open_past_window"}
MATCHED_KEYS = {"order_id", "booking_confirmed", "requested", "committed"}
NO_HISTORY = "8dedce81-e5bb-4b02-9da2-10eff9b03fae"


def matched_oracle(directory, oracle, order_id, single_shipment=True):
    o = oracle.orders[order_id]
    req = _day(o["RequestShipDate"])
    baskets = oracle.baskets[order_id]
    owner, positive = {}, defaultdict(set)
    if not hasattr(oracle, "_owner"):
        for r in _rows(directory, "salesShipmentLines.csv"):
            owner[r["ShipmentId"]] = r["OrderId"]
        oracle._owner = owner
    owner = oracle._owner
    for sid, total in oracle.totals.items():
        if total > 0:
            positive[owner[sid]].add(sid)

    def window(days):
        c = {"days": days, "excluded_recent": 0, "in_time": 0, "late_observed": 0, "open_past_window": 0}
        for s in oracle.shipments:
            total = oracle.totals[s["ID"]]
            if total <= 0 or total != baskets or s["CustomerId"] != o["CustomerId"] or s["OriginId"] != ORIGIN \
                    or s["DestinationId"] != o["ShipTo"] or dt.datetime.fromisoformat(s["ShipDate"]) > CUTOFF:
                continue
            past = owner[s["ID"]]
            if single_shipment and (len(positive[past]) != 1 or oracle.baskets[past] != total):
                continue
            if (AS_OF - _day(s["ShipDate"])).days <= days:
                c["excluded_recent"] += 1
            elif s["Status"] == "Delivered" and s["DeliveryDate"]:
                late = (_day(s["DeliveryDate"]) - _day(s["ShipDate"])).days > days
                c["late_observed" if late else "in_time"] += 1
            elif s["Status"] == "Shipped" and not s["DeliveryDate"]:
                c["open_past_window"] += 1
        return c

    return {"order_id": order_id, "booking_confirmed": False,
            "requested": window((_day(o["RequestedDeliveryDate"]) - req).days),
            "committed": window((_day(o["CommittedDeliveryDate"]) - req).days)}


MATCHED_EXPECTED = {
    THREE_BASKETS: {"order_id": THREE_BASKETS, "booking_confirmed": False,
                    "requested": {"days": 2, "excluded_recent": 1, "in_time": 32, "late_observed": 18, "open_past_window": 7},
                    "committed": {"days": 2, "excluded_recent": 1, "in_time": 32, "late_observed": 18, "open_past_window": 7}},
    NO_HISTORY: {"order_id": NO_HISTORY, "booking_confirmed": False,
                 "requested": {"days": 4, "excluded_recent": 1, "in_time": 82, "late_observed": 0, "open_past_window": 3},
                 "committed": {"days": 24, "excluded_recent": 86, "in_time": 0, "late_observed": 0, "open_past_window": 0}},
    ONE_BASKET: {"order_id": ONE_BASKET, "booking_confirmed": False,
                 "requested": {"days": 3, "excluded_recent": 3, "in_time": 82, "late_observed": 18, "open_past_window": 1},
                 "committed": {"days": 8, "excluded_recent": 9, "in_time": 95, "late_observed": 0, "open_past_window": 0}},
}


class MatchedBase(Base):
    def need_matched(self):
        self.need_module()
        self.assertTrue(callable(getattr(dh, "matched_history", None)), "matched_history() is missing")


class MatchedOracleFacts(MatchedBase):
    """Independent evidence for the three orders, checked without any producer."""

    def test_three_orders_and_the_rules_that_move_them(self):
        directory = self.need_dataset()
        oracle = self.oracle(directory)
        for order_id, expected in MATCHED_EXPECTED.items():
            self.assertEqual(matched_oracle(directory, oracle, order_id), expected, order_id[:8])
        committed = MATCHED_EXPECTED[NO_HISTORY]["committed"]
        self.assertEqual(committed["in_time"] + committed["late_observed"] + committed["open_past_window"], 0,
                         "8dedce81 committed window: zero denominator, no mature history")
        relaxed = matched_oracle(directory, oracle, ONE_BASKET, single_shipment=False)
        self.assertNotEqual(relaxed, MATCHED_EXPECTED[ONE_BASKET], "the one-shipment rule changes 609c449b")


class MatchedContract(MatchedBase):
    def test_function_exists(self):
        self.need_matched()

    def test_three_orders_exact(self):
        self.need_matched()
        directory = self.need_dataset()
        for order_id, expected in MATCHED_EXPECTED.items():
            with self.subTest(order=order_id[:8]):
                self.assertEqual(dh.matched_history(directory, order_id), expected)

    def test_keys_types_and_zero_denominator(self):
        self.need_matched()
        result = dh.matched_history(self.need_dataset(), NO_HISTORY)
        self.assertEqual(set(result), MATCHED_KEYS)
        self.assertIs(result["booking_confirmed"], False)
        for name in ("requested", "committed"):
            self.assertEqual(set(result[name]), WINDOW_KEYS, name)
            for key, value in result[name].items():
                self.assertIs(type(value), int, f"{name}.{key}")
                self.assertGreaterEqual(value, 0, f"{name}.{key}")
        mature = result["committed"]
        self.assertEqual(mature["in_time"] + mature["late_observed"] + mature["open_past_window"], 0)

    def test_history_is_unchanged(self):
        self.need_matched()
        directory = self.need_dataset()
        self.assertEqual(dh.history(directory, ONE_BASKET), ONE_BASKET_EXPECTED)
        self.assertEqual(dh.history(directory, THREE_BASKETS), THREE_BASKETS_EXPECTED)

    def test_same_validations_as_history(self):
        self.need_matched()
        directory = self.need_dataset()
        for reason, order_id in {**NEGATIVE, "truncated id": "609c449b"}.items():
            with self.subTest(reason=reason), self.assertRaises(ValueError):
                dh.matched_history(directory, order_id)
        for name in PINS:
            with self.subTest(changed=name), tempfile.TemporaryDirectory() as scratch:
                for other in PINS:
                    data = (directory / other).read_bytes()
                    (Path(scratch) / other).write_bytes(data + b"\n" if other == name else data)
                with self.assertRaises(ValueError):
                    dh.matched_history(scratch, THREE_BASKETS)

    def test_reads_each_csv_once(self):
        self.need_matched()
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
            dh.matched_history(directory, THREE_BASKETS)
        finally:
            for patch in reversed(patches):
                patch.stop()
        self.assertEqual(dict(opened), {name: 1 for name in PINS})


class DatasetGate(unittest.TestCase):
    """IS50_DATASET set but a CSV missing is a failure, not a skip. Without the variable it stays a skip."""

    def _run_probe(self, env):
        class Probe(Base):
            def test_probe(self):
                self.need_dataset()
        result = unittest.TestResult()
        with mock.patch.dict(os.environ, env, clear=False):
            if "IS50_DATASET" not in env:
                os.environ.pop("IS50_DATASET", None)
            Probe("test_probe").run(result)
        return result

    def test_missing_file_fails_and_absent_variable_skips(self):
        saved = os.environ.get("IS50_DATASET")
        try:
            with tempfile.TemporaryDirectory() as empty:
                failed = self._run_probe({"IS50_DATASET": empty})
            self.assertEqual((len(failed.failures), len(failed.skipped)), (1, 0))
            skipped = self._run_probe({})
            self.assertEqual((len(skipped.failures), len(skipped.skipped)), (0, 1))
        finally:
            if saved is not None:
                os.environ["IS50_DATASET"] = saved


if __name__ == "__main__":
    unittest.main()
