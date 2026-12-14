"""rushproof.monday_detail: reasons per pending basket, only for the exact forecast and inbound they were built from.

Runs on a small synthetic warehouse where every reason occurs. With IS50_COMMON_INPUT pointing to the shared
common-input.json (snapshot plus extra60), it also checks the 389 baskets of the Monday projection.
"""

import copy
import json
import os
import unittest
from unittest.mock import patch

from rushproof import monday, monday_detail
from rushproof.monday import build_monday
from rushproof.monday_detail import binding, build

SNAPSHOT = {
    "as_of": "2026-12-11", "risk_through": "2027-01-31", "min_shelf_life_days": 21,
    "lots": [
        {"id": "L1", "sku": "P1", "quantity": 2, "available_on": "2026-12-11", "expires_on": "2027-03-01"},
        {"id": "L2", "sku": "P2", "quantity": 1, "available_on": "2026-12-11", "expires_on": "2026-12-20"},
    ],
    "orders": [
        {"id": "O1", "ship_by": "2026-12-14", "demand": {"P1": 1}},
        {"id": "O2", "ship_by": "2026-12-15", "demand": {"P1": 1, "P2": 1}},
        {"id": "O3", "ship_by": "2026-12-16", "demand": {"P2": 1}},
        {"id": "O4", "ship_by": "2026-12-17", "demand": {"P3": 1}},
        {"id": "O5", "ship_by": "2026-12-18", "demand": {"P1": 2}},
    ],
}
INBOUND = [{"shipment_line_id": "s1", "shipment_id": "SH1", "supplier_id": "SUP-1", "sku": "P2",
            "eta": "2026-12-12", "quantity": 1}]


def enriched(forecast):
    # The served forecast marks which baskets have a guided case. That key must not disturb the binding check.
    out = copy.deepcopy(forecast)
    for row in out["customers_at_risk"]:
        row["case_available"] = row["order_id"] == "O3"
    return out


def part(rows, order_id):
    return next(row for row in rows if row["order_id"] == order_id)


class MondayDetailTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.forecast = enriched(build_monday(copy.deepcopy(SNAPSHOT), copy.deepcopy(INBOUND), []))

    def detail(self, snapshot=None, forecast=None, inbound=None, bound=None):
        snapshot = SNAPSHOT if snapshot is None else snapshot
        forecast = self.forecast if forecast is None else forecast
        inbound = INBOUND if inbound is None else inbound
        return build(snapshot, forecast, inbound, binding(forecast, inbound) if bound is None else bound)

    def test_every_reason_with_exact_ids_dates_and_counts(self):
        self.assertEqual(self.forecast["reality"]["protected_order_ids"], ["O1"])
        self.assertEqual(self.forecast["projection"]["recovered_order_ids"], ["O2"])
        out = self.detail()
        self.assertEqual({key: out[key] for key in ("mode", "release_allowed", "snapshot_sha256", "as_of",
                                                     "assumed_life_days", "expiry_unconfirmed")},
                         {"mode": "simulation", "release_allowed": False, "snapshot_sha256": self.forecast["snapshot_sha256"],
                          "as_of": "2026-12-11", "assumed_life_days": 60, "expiry_unconfirmed": True})
        self.assertEqual([(row["order_id"], row["ship_by"], row["stage"]) for row in out["rows"]],
                         [("O3", "2026-12-16", "competition"), ("O4", "2026-12-17", "supply"), ("O5", "2026-12-18", "protected")])
        self.assertEqual(part(out["rows"], "O3")["parts"], [{"sku": "P2", "required": 1, "eligible": 1, "after_protection": 1,
                                                              "after_joint": 0, "late": 0, "expired": 1, "reason": "competition"}])
        self.assertEqual(part(out["rows"], "O4")["parts"], [{"sku": "P3", "required": 1, "eligible": 0, "after_protection": 0,
                                                              "after_joint": 0, "late": 0, "expired": 0, "reason": "supply"}])
        self.assertEqual(part(out["rows"], "O5")["parts"], [{"sku": "P1", "required": 2, "eligible": 2, "after_protection": 1,
                                                              "after_joint": 0, "late": 0, "expired": 0, "reason": "protected"}])

    def test_nothing_is_changed_and_no_life_scan_runs(self):
        before = copy.deepcopy((SNAPSHOT, self.forecast, INBOUND))
        calls = []
        real = monday._complete

        def counted(*args, **kwargs):
            calls.append(args[4:])
            return real(*args, **kwargs)

        with patch.object(monday, "_scan", side_effect=AssertionError("no scan")), \
                patch.object(monday, "_complete", side_effect=counted):
            self.detail()
        self.assertEqual(calls, [(60, 0)], "one guarded pass at the assumed life, no delay")
        self.assertEqual((SNAPSHOT, self.forecast, INBOUND), before)

    def test_binding_covers_forecast_and_inbound_together(self):
        bound = binding(self.forecast, INBOUND)
        self.assertRegex(bound, r"^[0-9a-f]{64}$")
        self.assertEqual(bound, binding(json.loads(json.dumps(self.forecast)), copy.deepcopy(INBOUND)))
        self.assertNotEqual(bound, binding(self.forecast, []))
        self.assertNotEqual(bound, binding({**self.forecast, "as_of": "2026-12-12"}, INBOUND))
        for wrong in ("0" * 64, bound.upper(), bound[:-1], None, 1):
            with self.subTest(binding=wrong), self.assertRaises(ValueError):
                build(SNAPSHOT, self.forecast, INBOUND, wrong)
        with self.assertRaises(ValueError):
            binding({"x": float("nan")}, [])
        with self.assertRaises(ValueError):
            binding({"x": object()}, [])

    def test_a_forecast_that_does_not_match_the_rebuilt_simulation_is_refused(self):
        def edited(change):
            forecast = copy.deepcopy(self.forecast)
            change(forecast)
            return forecast

        cases = {
            "protected id": lambda f: f["reality"].update(protected_order_ids=[]),
            "recovered id": lambda f: f["projection"].update(recovered_order_ids=["O3"]),
            "recovered count": lambda f: f["projection"].update(recovered_baskets=2),
            "on time": lambda f: f["waterfall"].update(net_on_time=3),
            "customer date": lambda f: f["customers_at_risk"][0].update(ship_by="2026-12-31"),
            "customer missing": lambda f: f["customers_at_risk"].pop(),
            "customer repeated": lambda f: f["customers_at_risk"].append(dict(f["customers_at_risk"][0])),
            "release": lambda f: f.update(release_allowed=True),
            "mode": lambda f: f.update(mode="live"),
            "life": lambda f: f.update(assumed_life_days=45),
            "expiry confirmed": lambda f: f["projection"].update(expiry_unconfirmed=False),
            "delay": lambda f: f["projection"].update(delay_days=1),
            "snapshot hash": lambda f: f.update(snapshot_sha256="0" * 64),
            "inbound identity": lambda f: f["inbound_identity"].update(accepted_lines=2),
            "missing projection": lambda f: f.pop("projection"),
        }
        for name, change in cases.items():
            forecast = edited(change)
            with self.subTest(case=name), self.assertRaises(ValueError):
                self.detail(forecast=forecast)  # correctly bound, still refused

    def test_other_inputs_are_refused(self):
        other = copy.deepcopy(SNAPSHOT)
        other["lots"][0]["quantity"] = 3
        changed_line = [dict(INBOUND[0], quantity=2)]
        for name, args in {
            "another snapshot": (other, self.forecast, INBOUND),
            "no inbound": (SNAPSHOT, self.forecast, []),
            "another inbound": (SNAPSHOT, self.forecast, changed_line),
            "inbound not a list": (SNAPSHOT, self.forecast, "[]"),
            "forecast not an object": (SNAPSHOT, [], INBOUND),
        }.items():
            with self.subTest(case=name), self.assertRaises(ValueError):
                snapshot, forecast, inbound = args
                build(snapshot, forecast, inbound, binding(forecast, inbound))

    def test_internal_failures_become_value_errors(self):
        with patch.object(monday, "_complete", side_effect=RuntimeError("guarded simulation dropped a basket")):
            with self.assertRaises(ValueError):
                self.detail()
        real = monday_detail.explain

        def edited(change):
            def wrapper(*args):
                out = real(*args)
                change(out["rows"])
                return out
            return wrapper

        for name, change in {
            "row dropped": lambda rows: rows.pop(),
            "rows reordered": lambda rows: rows.reverse(),
            "date moved": lambda rows: rows[0].update(ship_by="2026-12-31"),
        }.items():
            with self.subTest(case=name), patch.object(monday_detail, "explain", side_effect=edited(change)), \
                    self.assertRaises(ValueError):
                self.detail()


@unittest.skipUnless(os.environ.get("IS50_COMMON_INPUT"), "set IS50_COMMON_INPUT to the shared common-input.json")
class CommonInputTests(unittest.TestCase):
    def run_rule(self, shelf, served, on_time, pending_count):
        with open(os.environ["IS50_COMMON_INPUT"], encoding="utf-8") as handle:
            data = json.load(handle)
        snapshot = {**data["snapshot"], "min_shelf_life_days": shelf}
        prefix = "hypothesis:shipment:"
        inbound = [{"shipment_line_id": lot["id"][len(prefix):], "shipment_id": lot["id"][len(prefix):],
                    "supplier_id": "SUP-TEST", "sku": lot["sku"], "eta": lot["available_on"], "quantity": lot["quantity"]}
                   for lot in data["extra60"]]
        forecast = enriched(build_monday(snapshot, inbound, []))
        out = build(snapshot, forecast, inbound, binding(forecast, inbound))
        waterfall = forecast["waterfall"]
        self.assertEqual(forecast["inbound_identity"]["accepted_lines"], 93)
        self.assertEqual((waterfall["total"], waterfall["served_today"], waterfall["net_on_time"]), (389, served, on_time))
        ship_by = {o["id"]: o["ship_by"] for o in snapshot["orders"]}
        pending = set(ship_by) - set(forecast["reality"]["protected_order_ids"]) - set(forecast["projection"]["recovered_order_ids"])
        self.assertEqual([row["order_id"] for row in out["rows"]], sorted(pending, key=lambda i: (ship_by[i], i)))
        self.assertEqual([row["ship_by"] for row in out["rows"]], [ship_by[row["order_id"]] for row in out["rows"]])
        self.assertEqual(len(out["rows"]), pending_count)
        for row in out["rows"]:
            self.assertTrue(row["parts"] or row["stage"] == "available")
            for item in row["parts"]:
                self.assertGreaterEqual(item["eligible"], item["after_protection"])
                self.assertGreaterEqual(item["after_protection"], item["after_joint"])
                self.assertLess(item["after_joint"], item["required"])
        return out

    def test_all_shipments_projection_strict(self):
        out = self.run_rule(21, 95, 366, 23)
        self.assertEqual({row["stage"] for row in out["rows"]}, {"supply"})

    def test_all_shipments_projection_inclusive(self):
        out = self.run_rule(20, 100, 371, 18)
        self.assertEqual(sorted(row["stage"] for row in out["rows"]).count("protected"), 1)

if __name__ == "__main__":
    unittest.main()
