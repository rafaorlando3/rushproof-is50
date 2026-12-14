"""Optional projection_reasons.exposure: strict rule only, same served baskets in both plans, counts only.

With IS50_COMMON_INPUT pointing to the shared common-input.json it also checks the 389 baskets under both rules.
"""

import copy
import json
import os
import unittest
from unittest.mock import patch

from rushproof import monday_detail
from rushproof.monday import build_monday
from rushproof.monday_detail import binding, build

KEYS = {"min_shelf_life_days", "original", "served", "reference_dependent", "guarded_dependent"}


def snapshot(shelf=21, stock_expiry="2027-03-01"):
    return {
        "as_of": "2026-12-11", "risk_through": "2027-01-31", "min_shelf_life_days": shelf,
        "lots": [
            {"id": "L1", "sku": "P1", "quantity": 1, "available_on": "2026-12-11", "expires_on": stock_expiry},
            # A stock lot whose ID only looks announced. It must never count as an announced lot.
            {"id": "hypothesis:shipment:look-alike", "sku": "P2", "quantity": 1,
             "available_on": "2026-12-11", "expires_on": "2027-03-01"},
        ],
        "orders": [
            {"id": "A", "ship_by": "2026-12-14", "demand": {"P1": 1}},
            {"id": "B", "ship_by": "2026-12-20", "demand": {"P1": 1}},
            {"id": "C", "ship_by": "2026-12-14", "demand": {"P2": 1}},
        ],
    }


# Announced on 12/12, assumed to expire on 10/02. Chronological FEFO hands it to the original A first.
INBOUND = [{"shipment_line_id": "s1", "shipment_id": "SH1", "supplier_id": "SUP-1", "sku": "P1",
            "eta": "2026-12-12", "quantity": 1}]


def detail(snap, inbound=INBOUND):
    forecast = build_monday(copy.deepcopy(snap), copy.deepcopy(inbound), [])
    for row in forecast["customers_at_risk"]:
        row["case_available"] = False
    return forecast, build(snap, forecast, inbound, binding(forecast, inbound))


class ExposureTests(unittest.TestCase):
    def test_strict_counts_only_from_real_allocation_lines(self):
        _forecast, out = detail(snapshot())
        self.assertEqual(out["exposure"], {"min_shelf_life_days": 21, "original": 2, "served": 3,
                                           "reference_dependent": 1, "guarded_dependent": 0})
        self.assertTrue(all(type(value) is int for value in out["exposure"].values()))
        self.assertEqual(set(out["exposure"]), KEYS)

    def test_contradictory_counts_or_ids_hide_only_comparison(self):
        forecast, expected = detail(snapshot())
        expected.pop("exposure")
        for section, key, value in [
            ("projection", "reference_baskets_on_time", 3.0),
            ("projection", "reference_gained_order_ids", ["other"]),
            ("projection", "reference_lost_order_ids", ["A"]),
            ("projection", "protected_baskets", 1),
            ("reality", "basis", "unknown"),
            ("reality", "protected_baskets", 3),
        ]:
            with self.subTest(field=key):
                bad = copy.deepcopy(forecast)
                bad[section][key] = value
                self.assertEqual(build(snapshot(), bad, INBOUND, binding(bad, INBOUND)), expected)

    def test_previous_contract_is_unchanged(self):
        _forecast, out = detail(snapshot())
        self.assertEqual(set(out) - {"exposure"}, {"mode", "release_allowed", "rows", "snapshot_sha256", "as_of",
                                                   "assumed_life_days", "expiry_unconfirmed"})
        with patch.object(monday_detail, "_exposure", return_value=None):
            _forecast, without = detail(snapshot())
        self.assertEqual({k: v for k, v in out.items() if k != "exposure"}, without)

    def test_omitted_when_not_strict(self):
        _forecast, out = detail(snapshot(shelf=20))
        self.assertNotIn("exposure", out)
        self.assertEqual(out["rows"], [])

    def test_omitted_when_the_reference_makes_no_original_depend(self):
        # Stock now expires before the announced lot, so FEFO gives A its stock unit.
        _forecast, out = detail(snapshot(stock_expiry="2027-02-01"))
        self.assertNotIn("exposure", out)

    def test_omitted_when_the_served_baskets_differ(self):
        real = monday_detail.allocate

        def drop_one(snap, **kwargs):
            lines = real(snap, **kwargs)
            if any(lot["id"].startswith("hypothesis:shipment:s1") for lot in snap["lots"]):
                return [line for line in lines if line["order_id"] != "B"]
            return lines

        with patch.object(monday_detail, "allocate", side_effect=drop_one):
            _forecast, out = detail(snapshot())
        self.assertNotIn("exposure", out)
        self.assertIn("rows", out)

    def test_omitted_when_a_plan_is_not_a_valid_complete_plan(self):
        real = monday_detail.allocate

        def overfill(snap, **kwargs):
            lines = real(snap, **kwargs)
            if not any(lot["id"].startswith("hypothesis:shipment:s1") for lot in snap["lots"]):
                return lines
            return [dict(line, quantity=line["quantity"] + 1) if line["order_id"] == "A" else line for line in lines]

        with patch.object(monday_detail, "allocate", side_effect=overfill):
            _forecast, out = detail(snapshot())
        self.assertNotIn("exposure", out)

    def test_omitted_when_the_guarded_plan_would_use_announced_lots_for_an_original(self):
        real = monday_detail.explain
        seen = {}

        def capture(snap, extra, protected, additional):
            seen["args"] = (extra, protected, additional)
            return real(snap, extra, protected, additional)

        with patch.object(monday_detail, "explain", side_effect=capture):
            _forecast, out = detail(snapshot())
        extra, protected, additional = seen["args"]
        # A valid plan with the same baskets, but the original A takes the announced lot and B takes stock.
        swapped = [dict(line, lot_id=extra[0]["id"]) if line["order_id"] == "A" else line for line in protected]
        moved = [dict(line, lot_id="L1") if line["order_id"] == "B" else line for line in additional]
        ids = {"A", "B", "C"}
        self.assertIsNotNone(monday_detail._exposure(snapshot(), extra, protected, additional, {"A", "C"}, ids, ids))
        self.assertIsNone(monday_detail._exposure(snapshot(), extra, swapped, moved, {"A", "C"}, ids, ids))

    def test_tampered_forecast_still_refused_whole(self):
        forecast, _out = detail(snapshot())
        bad = copy.deepcopy(forecast)
        bad["projection"]["reference_order_ids"] = ["A", "C"]
        with self.assertRaises(ValueError):
            build(snapshot(), bad, INBOUND, binding(bad, INBOUND))
        with self.assertRaises(ValueError):
            build(snapshot(), forecast, INBOUND, binding(forecast, []))

    def test_no_argument_changes(self):
        snap = snapshot()
        forecast, _out = detail(snap)
        before = copy.deepcopy((snap, forecast, INBOUND))
        build(snap, forecast, INBOUND, binding(forecast, INBOUND))
        self.assertEqual((snap, forecast, INBOUND), before)


@unittest.skipUnless(os.environ.get("IS50_COMMON_INPUT"), "set IS50_COMMON_INPUT to the shared common-input.json")
class CommonInputExposureTests(unittest.TestCase):
    def run_rule(self, shelf):
        with open(os.environ["IS50_COMMON_INPUT"], encoding="utf-8") as handle:
            data = json.load(handle)
        snap = {**data["snapshot"], "min_shelf_life_days": shelf}
        prefix = "hypothesis:shipment:"
        inbound = [{"shipment_line_id": lot["id"][len(prefix):], "shipment_id": lot["id"][len(prefix):],
                    "supplier_id": "SUP-TEST", "sku": lot["sku"], "eta": lot["available_on"], "quantity": lot["quantity"]}
                   for lot in data["extra60"]]
        return detail(snap, inbound)

    def test_strict(self):
        forecast, out = self.run_rule(21)
        self.assertEqual(out["exposure"], {"min_shelf_life_days": 21, "original": 95, "served": 366,
                                           "reference_dependent": 44, "guarded_dependent": 0})
        self.assertEqual(len(out["rows"]), 23)
        self.assertEqual(forecast["projection"]["reference_order_ids"],
                         sorted(set(forecast["reality"]["protected_order_ids"])
                                | set(forecast["projection"]["recovered_order_ids"])))

    def test_inclusive_omits_only_exposure(self):
        _forecast, out = self.run_rule(20)
        self.assertNotIn("exposure", out)
        self.assertEqual(len(out["rows"]), 18)


if __name__ == "__main__":
    unittest.main()
