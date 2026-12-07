"""Synthetic Monday reading: reality stays on stock, receipts stay a hypothesis."""

import copy
import json
import sys
import unittest
from datetime import date, timedelta

from rushproof.arrival_risk import ArrivalModel
from rushproof.baseline import allocate
from rushproof.monday import build_monday
from rushproof.monday_oracle import check, recompute
from rushproof.reviewer_build import snapshot_identity


AS_OF = "2026-12-11"
SHELF = 21


def snapshot(orders, lots, **extra):
    body = {"as_of": AS_OF, "min_shelf_life_days": SHELF, "orders": orders, "lots": lots}
    body.update(extra)
    return body


def order(order_id, ship_by, demand):
    return {"id": order_id, "ship_by": ship_by, "demand": demand}


def lot(lot_id, sku, quantity, available, expires):
    return {
        "id": lot_id, "sku": sku, "quantity": quantity,
        "available_on": available, "expires_on": expires,
    }


def line(line_id, sku, quantity, eta="2026-12-12", **extra):
    body = {
        "shipment_line_id": line_id,
        "purchase_order_line_id": extra.pop("purchase_order_line_id", f"POL-{line_id}"),
        "shipment_id": extra.pop("shipment_id", f"SHIP-{line_id}"),
        "purchase_order_id": extra.pop("purchase_order_id", "PO-1"),
        "supplier_id": extra.pop("supplier_id", "SUP-1"),
        "sku": sku,
        "eta": eta,
        "quantity": quantity,
    }
    body.update(extra)
    return body


def iso_days(start, end):
    start = date.fromisoformat(start[:10])
    end = date.fromisoformat(end[:10])
    days = []
    day = start
    while day <= end:
        days.append(day.isoformat())
        day += timedelta(days=1)
    return days


def units_on(points):
    return {row["date"]: row["units"] for row in points}


class MondayMotorTests(unittest.TestCase):
    def build(self, stock, inbound=None, history=None):
        inbound = [] if inbound is None else inbound
        history = [] if history is None else history
        before = (copy.deepcopy(stock), copy.deepcopy(inbound), copy.deepcopy(history))
        result = build_monday(stock, inbound, history)
        self.assertEqual((stock, inbound, history), before)
        self.assert_contract(stock, result)
        return result

    def assert_contract(self, stock, result):
        self.assertEqual(result["as_of"], stock["as_of"])
        self.assertEqual(result["snapshot_sha256"], snapshot_identity(stock))
        self.assertEqual(result["mode"], "simulation")
        self.assertIs(result["release_allowed"], False)
        self.assertEqual(result["assumed_life_days"], 60)
        self.assertFalse(result["projection"]["shelf_life_verified"])
        self.assertTrue(result["projection"]["expiry_unconfirmed"])
        self.assertTrue(result["projection"]["separate_from_stock"])
        self.assertEqual(result["projection"]["expiry_anchor"], "eta_plus_assumed_life")
        truth = recompute(stock)
        for key, value in truth["waterfall"].items():
            self.assertEqual(result["waterfall"][key], value, key)
        cliff = {row["last_ship_date"]: row["units"] for row in result["expiry_cliff"]}
        self.assertEqual(cliff, truth["expiry_cliff"])
        self.assertEqual(check(result, stock), [])
        served = {row["order_id"] for row in allocate(stock)}
        protected = result["reality"]["protected_order_ids"]
        recovered = result["projection"]["recovered_order_ids"]
        self.assertEqual(set(protected), served)
        self.assertEqual(result["protected_baskets"], len(served))
        self.assertEqual(result["reality"]["protected_baskets"], len(served))
        self.assertFalse(set(protected) & set(recovered))
        self.assertEqual(len(recovered), result["waterfall"]["recoverable_inbound"])
        self.assertEqual(
            result["waterfall"]["net_on_time"],
            result["waterfall"]["served_today"] + result["waterfall"]["recoverable_inbound"],
        )
        self.assertEqual(len(set(protected) | set(recovered)), result["projection"]["guarded_baskets_on_time"])
        gained = set(result["projection"]["reference_gained_order_ids"])
        lost = set(result["projection"]["reference_lost_order_ids"])
        self.assertTrue(lost <= set(protected))
        self.assertFalse(gained & set(protected))
        self.assertEqual(
            (set(protected) - lost) | gained,
            set(result["projection"]["reference_order_ids"]),
        )
        self.assertEqual(len(result["projection"]["reference_order_ids"]), result["projection"]["reference_baskets_on_time"])
        self.assertEqual([row["days"] for row in result["shelf_life_sensitivity"]], [22, 30, 45, 60, 75])
        self.assertEqual([row["delay_days"] for row in result["sensitivity"]], list(range(8)))
        guarded_curve = {row["days"]: row["baskets_on_time"] for row in result["projection"]["guarded_life_curve"]}
        reference_curve = {row["days"]: row["baskets_on_time"] for row in result["projection"]["reference_life_curve"]}
        self.assertEqual(set(guarded_curve), set(range(22, 121)))
        self.assertEqual(set(reference_curve), set(range(22, 121)))
        for row in result["shelf_life_sensitivity"]:
            self.assertEqual(row["baskets_on_time"], guarded_curve[row["days"]])
            self.assertEqual(row["reference_baskets_on_time"], reference_curve[row["days"]])
            self.assertEqual(row["protected_baskets"], len(served))
        self.assertEqual(result["sensitivity"][0]["baskets_on_time"], guarded_curve[60])
        self.assertEqual(result["projection"]["guarded_baskets_on_time"], guarded_curve[60])
        self.assertEqual(result["projection"]["reference_baskets_on_time"], reference_curve[60])
        self.assertEqual(result["min_life_all_baskets"], result["min_life_scenario"]["life_days"])
        self.assertTrue(result["min_life_scenario"]["proved"])
        self.assertEqual(result["min_life_scenario"]["search_from_days"], 22)
        self.assertEqual(result["min_life_scenario"]["search_through_days"], 120)
        self.assertEqual(result["min_life_scenario"]["basis"], "guarded_atomic_fefo")
        self.assertEqual(result["reference_min_life_all_baskets"], result["reference_min_life_scenario"]["life_days"])
        as_of_day = date.fromisoformat(str(result["as_of"])[:10])
        through_day = date.fromisoformat(str(result["risk_through"])[:10])
        self.assertGreaterEqual(through_day, as_of_day)
        if "risk_through" in stock:
            self.assertEqual(result["risk_through"], str(stock["risk_through"])[:10])
        expected_dates = iso_days(result["as_of"], result["risk_through"])
        for part in result["critical_parts"]:
            self.assertEqual([row["date"] for row in part["demand_cum"]], [row["date"] for row in part["supply_cum"]])
            for name in (
                "projected_demand_cum", "projected_supply_cum",
                "projected_stock_covered_cum", "projected_inbound_covered_cum",
            ):
                self.assertEqual([row["date"] for row in part[name]], expected_dates, name)
            prev_stock = prev_inbound = None
            for index, row in enumerate(part["projected_supply_cum"]):
                demand_u = part["projected_demand_cum"][index]["units"]
                stock_u = part["projected_stock_covered_cum"][index]["units"]
                inbound_u = part["projected_inbound_covered_cum"][index]["units"]
                covered = stock_u + inbound_u
                self.assertLessEqual(covered, demand_u)
                self.assertLessEqual(covered, row["units"])
                if prev_stock is not None:
                    self.assertGreaterEqual(stock_u, prev_stock)
                    self.assertGreaterEqual(inbound_u, prev_inbound)
                prev_stock, prev_inbound = stock_u, inbound_u
            if part["projected_shortage_from"] is not None:
                self.assertIn(part["projected_shortage_from"], expected_dates)
                supply = units_on(part["projected_supply_cum"])
                demand = units_on(part["projected_demand_cum"])
                self.assertLess(supply[part["projected_shortage_from"]], demand[part["projected_shortage_from"]])
                first = part["projected_shortage_from"]
                for day in expected_dates:
                    if day == first:
                        break
                    self.assertGreaterEqual(supply[day], demand[day], day)
            self.assertEqual(part["projection_basis"], "sku_fefo_available_supply")
            self.assertEqual(part["inbound_origin"], "accepted_announced_lines")
            hypothesis = part["inbound_expiry_hypothesis"]
            self.assertEqual(hypothesis["assumed_life_days"], 60)
            self.assertEqual(hypothesis["expiry_anchor"], "eta_plus_assumed_life")
            self.assertEqual(hypothesis["delay_days"], 0)
            self.assertFalse(hypothesis["shelf_life_verified"])
            self.assertTrue(hypothesis["separate_from_stock"])
        self.assertIsInstance(result["supplier_drafts"], list)
        counted = set()
        for draft in result["supplier_drafts"]:
            self.assertEqual(draft["scenario"], "projection")
            self.assertEqual(draft["origin"], "accepted_announced_lines")
            self.assertTrue(draft["supplier_id"])
            self.assertTrue(draft["supplier_name"])
            self.assertNotIn("mailto", json.dumps(draft))
            for item in draft["items"]:
                self.assertIsInstance(item["quantity"], int)
                self.assertGreater(item["quantity"], 0)
                self.assertTrue(item["sku"])
                self.assertEqual(item["needed_by"], date.fromisoformat(item["needed_by"]).isoformat())
                self.assertIsInstance(item["affected_order_ids"], list)
                self.assertEqual(item["affected_order_ids"], list(dict.fromkeys(item["affected_order_ids"])))
                self.assertTrue(set(item["affected_order_ids"]) <= {order["id"] for order in stock["orders"]})
                key = (item["sku"], item["needed_by"], tuple(item["affected_order_ids"]))
                self.assertNotIn(key, counted)
                counted.add(key)
                for other in item.get("alternative_supplier_ids", []):
                    self.assertNotEqual(other, draft["supplier_id"])
        json.dumps(result)

    def test_module_does_not_import_the_reference_script(self):
        self.assertNotIn("scripts.monday_reference", sys.modules)
        self.assertNotIn("monday_reference", sys.modules)

    def test_oracle_fixture_keeps_reality_on_stock_and_names_the_cliff(self):
        stock = snapshot(
            [
                order("o1", "2026-12-12", {"A": 2, "B": 1}),
                order("o2", "2026-12-13", {"A": 2}),
                order("o3", "2026-12-14", {"A": 4}),
            ],
            [
                lot("fresh", "A", 3, AS_OF, "2027-03-01"),
                lot("old", "A", 50, AS_OF, "2026-12-25"),
                lot("b", "B", 5, AS_OF, "2027-03-01"),
            ],
        )
        result = self.build(stock)
        self.assertEqual(result["waterfall"], {
            "total": 3, "served_today": 1, "lost_no_stock": 0, "lost_expiry": 1,
            "lost_competition": 1, "recoverable_inbound": 0, "net_on_time": 1,
        })
        self.assertEqual(result["reality"]["protected_order_ids"], ["o1"])
        self.assertEqual(result["expiry_cliff"], [{"last_ship_date": "2027-02-07", "units": 8}])
        self.assertEqual(result["already_ineligible"], 50)
        self.assertEqual(result["first_week"], 3)
        self.assertEqual(result["groups"], {"competition": 1, "one_part": 1})
        self.assertIsNone(result["min_life_all_baskets"])
        self.assertEqual(result["min_life_scenario"]["proof"], "no inbound lines, so assumed life cannot change the allocation")
        part = result["critical_parts"][0]
        self.assertEqual(part["sku"], "A")
        self.assertEqual(part["shortage_from"], "2026-12-13")
        self.assertEqual(part["demand_cum"][-1], {"date": "2026-12-14", "units": 8})
        self.assertEqual(part["supply_cum"][-1], {"date": "2026-12-14", "units": 3})
        causes = {row["order_id"]: row for row in result["customers_at_risk"]}
        self.assertEqual(causes["o2"]["cause"], "competition")
        self.assertEqual(causes["o2"]["binding_limits"], ["competition"])
        self.assertEqual(causes["o3"]["cause"], "expiry")
        self.assertEqual(causes["o3"]["binding_limits"], ["shelf_life"])
        self.assertEqual(result["arrival_history"], "no_history")
        self.assertEqual(result["inbound"], [])

    def test_shelf_life_and_arrival_are_different_limits(self):
        ship = "2026-12-12"
        # ship + 21 days = 2027-01-02. Eligibility is strict: expiry must be after that day.
        cases = (
            ("shelf-short", "2027-01-02", AS_OF, False, "expiry", ["shelf_life"]),
            ("shelf-ok", "2027-01-03", AS_OF, True, None, None),
            ("arrives-on-ship-day", "2027-06-01", ship, True, None, None),
            ("arrives-after-ship", "2027-06-01", "2026-12-13", False, "late_inbound", ["arrival"]),
        )
        for name, expires, available, served, cause, limits in cases:
            with self.subTest(name=name):
                stock = snapshot(
                    [order(name, ship, {"A": 1})],
                    [lot("only", "A", 1, available, expires)],
                )
                result = self.build(stock)
                self.assertEqual(result["reality"]["protected_order_ids"], [name] if served else [])
                if served:
                    self.assertEqual(result["customers_at_risk"], [])
                else:
                    self.assertEqual(result["customers_at_risk"][0]["cause"], cause)
                    self.assertEqual(result["customers_at_risk"][0]["binding_limits"], limits)

    def test_one_quantity_serves_the_earlier_basket_only(self):
        stock = snapshot(
            [order("early", "2026-12-12", {"A": 1}), order("late", "2026-12-13", {"A": 1})],
            [lot("only", "A", 1, AS_OF, "2027-06-01")],
        )
        result = self.build(stock)
        self.assertEqual(result["reality"]["protected_order_ids"], ["early"])
        self.assertEqual(result["waterfall"]["lost_competition"], 1)
        self.assertEqual(result["waterfall"]["lost_no_stock"], 0)
        self.assertEqual(result["customers_at_risk"][0]["order_id"], "late")
        self.assertEqual(result["customers_at_risk"][0]["cause"], "competition")

    def test_distinct_receipts_of_one_purchase_order_count_and_a_repeat_does_not(self):
        def stock_for(need):
            return snapshot([order("needs-both", "2026-12-20", {"A": need})], [])

        first = line("L1", "A", 3, purchase_order_line_id="P1", shipment_id="S1")
        second = line("L2", "A", 5, purchase_order_line_id="P2", shipment_id="S2")
        split = line("L3", "A", 5, purchase_order_line_id="P1", shipment_id="S3")
        both = self.build(stock_for(8), [first, second])
        self.assertEqual(both["projection"]["recovered_order_ids"], ["needs-both"])
        self.assertEqual(both["inbound_identity"]["accepted_lines"], 2)
        self.assertEqual(both["inbound_identity"]["duplicate_lines_ignored"], 0)
        repeated = self.build(stock_for(8), [first, second, dict(first)])
        self.assertEqual(repeated["projection"]["recovered_order_ids"], ["needs-both"])
        self.assertEqual(repeated["inbound_identity"]["duplicate_lines_ignored"], 1)
        self.assertEqual(repeated["inbound_identity"]["accepted_lines"], 2)
        not_doubled = self.build(stock_for(11), [first, second, dict(first)])
        self.assertEqual(not_doubled["projection"]["recovered_order_ids"], [])
        self.assertEqual(not_doubled["waterfall"]["recoverable_inbound"], 0)
        shared_po_line = self.build(stock_for(8), [first, split])
        self.assertEqual(shared_po_line["projection"]["recovered_order_ids"], ["needs-both"])
        self.assertEqual(shared_po_line["inbound_identity"]["purchase_order_lines_on_several_shipments"], ["P1"])
        early = line("OLD", "A", 100, eta="2026-12-10")
        ignored = self.build(stock_for(8), [early])
        self.assertEqual(ignored["projection"]["recovered_order_ids"], [])
        self.assertEqual(ignored["inbound_identity"]["before_as_of_ignored"], 1)
        self.assertEqual(ignored["inbound_identity"]["accepted_lines"], 0)

    def test_conflicting_repeat_is_refused_without_touching_stock(self):
        stock = snapshot([order("needs", "2026-12-20", {"A": 1})], [])
        before = copy.deepcopy(stock)
        first = line("L1", "A", 1)
        with self.assertRaises(ValueError) as caught:
            build_monday(stock, [first, {**first, "quantity": 4}], [])
        self.assertIn("L1", str(caught.exception))
        self.assertEqual(stock, before)
        with self.assertRaises(ValueError):
            build_monday(stock, [{"sku": "A", "quantity": 1, "eta": "2026-12-12"}], [])

    def test_one_inbound_unit_is_not_awarded_to_two_baskets(self):
        early = snapshot([order("early", "2026-12-18", {"A": 1})], [])
        late = snapshot([order("late", "2026-12-19", {"A": 1})], [])
        both = snapshot(
            [order("early", "2026-12-18", {"A": 1}), order("late", "2026-12-19", {"A": 1})],
            [],
        )
        receipt = [line("L1", "A", 1, eta="2026-12-12")]
        alone_early = self.build(early, receipt)
        alone_late = self.build(late, receipt)
        joint = self.build(both, receipt)
        self.assertEqual(alone_early["projection"]["recovered_baskets"], 1)
        self.assertEqual(alone_late["projection"]["recovered_baskets"], 1)
        self.assertEqual(joint["projection"]["recovered_order_ids"], ["early"])
        self.assertEqual(joint["waterfall"]["recoverable_inbound"], 1)
        self.assertNotEqual(
            joint["waterfall"]["recoverable_inbound"],
            alone_early["projection"]["recovered_baskets"] + alone_late["projection"]["recovered_baskets"],
        )

    def test_delay_on_the_60_day_scenario_and_the_exact_life_minimum(self):
        # ETA 2026-12-12, ship 2026-12-14, shelf 21: expiry must be after 2027-01-04, so life 24.
        stock = snapshot([order("waiting", "2026-12-14", {"IN": 1})], [])
        result = self.build(stock, [line("L1", "IN", 1, eta="2026-12-12")])
        self.assertEqual(
            [row["baskets_on_time"] for row in result["sensitivity"]],
            [1, 1, 1, 0, 0, 0, 0, 0],
        )
        self.assertEqual(
            [row["reference_baskets_on_time"] for row in result["sensitivity"]],
            [1, 1, 1, 0, 0, 0, 0, 0],
        )
        self.assertEqual([row["baskets_on_time"] for row in result["shelf_life_sensitivity"]], [0, 1, 1, 1, 1])
        self.assertEqual(result["min_life_all_baskets"], 24)
        scenario = result["min_life_scenario"]
        self.assertEqual(scenario["life_days"], 24)
        self.assertEqual(scenario["delay_days"], 0)
        self.assertEqual(scenario["baskets_on_time"], 1)
        self.assertEqual(scenario["total_baskets"], 1)
        self.assertEqual(scenario["previous_life_days"], 23)
        self.assertEqual(scenario["previous_baskets_on_time"], 0)
        self.assertTrue(scenario["shorter_life_ruled_out"])
        self.assertTrue(scenario["stable_for_every_longer_life"])
        self.assertEqual(scenario["proof"], "each integer life from 22 through 120")
        curve = {row["days"]: row["baskets_on_time"] for row in result["projection"]["reference_life_curve"]}
        self.assertEqual(curve[23], 0)
        self.assertEqual(curve[24], 1)
        self.assertEqual(curve[60], 1)
        self.assertEqual(curve[65], 1)
        self.assertEqual(curve[66], 1)
        eta = date(2026, 12, 12)
        for life, delay, expected in ((60, 0, {"waiting"}), (60, 3, set()), (23, 0, set()), (24, 0, {"waiting"})):
            extra = [{
                "id": "independent", "sku": "IN", "quantity": 1,
                "available_on": (eta + timedelta(days=delay)).isoformat(),
                "expires_on": (eta + timedelta(days=life)).isoformat(),
            }]
            served = {row["order_id"] for row in allocate({**stock, "lots": extra})}
            self.assertEqual(served, expected, (life, delay))

    def test_conditional_gain_protects_complete_baskets_and_does_not_add_the_swap(self):
        stock = snapshot(
            [
                order("A", "2026-12-12", {"A": 2}),
                order("B", "2026-12-13", {"A": 1}),
                order("C", "2026-12-14", {"A": 1}),
            ],
            [lot("on-hand", "A", 1, AS_OF, "2027-06-01")],
        )
        result = self.build(stock, [line("L1", "A", 1, eta=AS_OF)])
        self.assertEqual(result["reality"]["protected_order_ids"], ["B"])
        self.assertEqual(result["projection"]["recovered_order_ids"], ["C"])
        self.assertEqual(result["waterfall"]["served_today"], 1)
        self.assertEqual(result["waterfall"]["lost_no_stock"], 1)
        self.assertEqual(result["waterfall"]["lost_competition"], 1)
        self.assertEqual(result["waterfall"]["recoverable_inbound"], 1)
        self.assertEqual(result["waterfall"]["net_on_time"], 2)
        self.assertEqual(result["projection"]["guarded_baskets_on_time"], 2)
        self.assertEqual(result["projection"]["reference_order_ids"], ["A"])
        self.assertEqual(result["projection"]["reference_gained_order_ids"], ["A"])
        self.assertEqual(result["projection"]["reference_lost_order_ids"], ["B"])
        self.assertEqual(result["projection"]["reference_baskets_on_time"], 1)
        self.assertEqual(
            set(result["reality"]["protected_order_ids"]) | set(result["projection"]["recovered_order_ids"]),
            {"B", "C"},
        )
        self.assertNotEqual(
            set(result["projection"]["recovered_order_ids"]),
            set(result["projection"]["reference_gained_order_ids"]),
        )
        curve = {row["days"]: row["baskets_on_time"] for row in result["projection"]["guarded_life_curve"]}
        reference = {row["days"]: row["baskets_on_time"] for row in result["projection"]["reference_life_curve"]}
        self.assertEqual(curve[24], 1)
        self.assertEqual(curve[25], 2)
        self.assertEqual(reference[60], 1)
        self.assertEqual([row["baskets_on_time"] for row in result["sensitivity"]], [2, 2, 2, 2, 1, 1, 1, 1])
        self.assertIsNone(result["min_life_all_baskets"])
        self.assertTrue(result["actions"])
        self.assertTrue(all("release" not in action["target"].casefold() for action in result["actions"]))
        self.assertIn("case=C", result["actions"][0]["case"])

    def test_actions_name_the_receipts_allocated_to_the_recovered_basket(self):
        stock = snapshot([order("recovered", "2027-02-02", {"A": 1, "B": 1})], [])
        rows = [
            line("early-expired", "A", 1, "2026-12-11"),
            line("eligible-a", "A", 1, "2027-01-10", supplier_name=" Primary supplier "),
            line("other-line", "0-EXTRA", 1, "2027-01-10", shipment_id="SHIP-eligible-a"),
            line("same-sku", "A", 1, "2027-01-10", shipment_id="SHIP-eligible-a"),
            line("eligible-b", "B", 1, "2027-01-11", supplier_id="SUP-OTHER"),
            line("late", "B", 1, "2027-02-03"),
        ]
        result = self.build(stock, rows)
        self.assertEqual(result["projection"]["recovered_order_ids"], ["recovered"])
        self.assertEqual(result["actions"], [{
            "kind": "confirm_lot", "target": "SHIP-eligible-a",
            "shipment_ids": ["SHIP-eligible-a", "SHIP-eligible-b"], "case": "/?case=recovered",
            "supplier_id": "SUP-1", "supplier_name": "Primary supplier",
            "eta": "2027-01-10", "skus": ["0-EXTRA", "A"],
            "simulated_baskets_using_shipment": 1,
            "required_expiry_after": "2027-02-23",
        }])

    def test_action_counts_distinct_simulated_baskets_using_the_same_shipment(self):
        stock = snapshot([
            order("first", "2026-12-15", {"A": 1, "B": 1}),
            order("second", "2026-12-16", {"A": 1}),
            order("uncovered", "2026-12-17", {"A": 1, "MISSING": 1}),
        ], [])
        result = self.build(stock, [
            line("ship-a", "A", 2, shipment_id="shared"),
            line("ship-b", "B", 1, shipment_id="shared"),
        ])
        self.assertEqual(result["projection"]["recovered_order_ids"], ["first", "second"])
        self.assertEqual([row["simulated_baskets_using_shipment"] for row in result["actions"]], [2, 2])
        self.assertEqual(result["actions"][0]["required_expiry_after"], "2027-01-05")

    def test_supplier_without_history_does_not_change_the_stock_result(self):
        # Ship three days after ETA, so a two-day historical error and a seven-day error disagree.
        stock = snapshot([order("waiting", "2026-12-15", {"PART": 1})], [])
        receipt = [line("L1", "PART", 1, eta="2026-12-12", supplier_id="SUP-NEW", shipment_id="OPEN-1")]
        history = [{
            "shipment_id": "past", "supplier_id": "SUP-A",
            "eta": "2026-11-01", "delivered_on": "2026-11-03", "committed_on": "2026-11-01",
        }]
        other_history = [{
            "shipment_id": "past", "supplier_id": "SUP-A",
            "eta": "2026-11-01", "delivered_on": "2026-11-08", "committed_on": "2026-11-01",
        }]
        result = self.build(stock, receipt, history)
        other = self.build(stock, receipt, other_history)
        self.assertEqual(result["reality"]["served_baskets"], 0)
        self.assertEqual(result["projection"]["recovered_order_ids"], ["waiting"])
        self.assertEqual(other["projection"]["recovered_baskets"], result["projection"]["recovered_baskets"])
        self.assertEqual(other["protected_baskets"], result["protected_baskets"])
        self.assertEqual(result["arrival_history"], "empirical")
        self.assertEqual(len(result["inbound"]), 1)
        row = result["inbound"][0]
        self.assertEqual(row["supplier_id"], "SUP-NEW")
        self.assertEqual(row["supplier_name"], "SUP-NEW")
        self.assertFalse(row["shelf_life_verified"])
        self.assertEqual((row["deliveries"], row["eligible"], row["rate_low"], row["small_sample"]), (0, 0, None, True))
        expected = ArrivalModel(history).assess(
            {"shipment_id": "OPEN-1", "supplier_id": "SUP-NEW", "eta": "2026-12-12"}, "2026-12-15",
        )
        self.assertEqual(row["p_on_time"], expected["p_on_time"])
        self.assertLessEqual(row["eta_p50"], row["eta_p90"])
        self.assertNotEqual(result["inbound"][0]["p_on_time"], other["inbound"][0]["p_on_time"])
        self.assertEqual(result["min_life_all_baskets"], 25)
        self.assertTrue(result["min_life_scenario"]["shorter_life_ruled_out"])

    def test_empty_inventory_stays_empty_until_the_hypothesis(self):
        stock = snapshot([order("open", "2026-12-18", {"A": 1})], [])
        bare = self.build(stock)
        self.assertEqual(bare["waterfall"], {
            "total": 1, "served_today": 0, "lost_no_stock": 1, "lost_expiry": 0,
            "lost_competition": 0, "recoverable_inbound": 0, "net_on_time": 0,
        })
        self.assertEqual(bare["expiry_cliff"], [])
        self.assertEqual(bare["protected_baskets"], 0)
        self.assertEqual(bare["customers_at_risk"][0]["binding_limits"], ["quantity"])
        recovered = self.build(stock, [line("L1", "A", 1, eta="2026-12-12")])
        self.assertEqual(recovered["reality"]["protected_order_ids"], [])
        self.assertEqual(recovered["projection"]["recovered_order_ids"], ["open"])
        self.assertEqual(stock["lots"], [])
        self.assertEqual(recovered["waterfall"]["lost_no_stock"], 1)
        self.assertEqual(recovered["waterfall"]["recoverable_inbound"], 1)

    def test_ninety_five_stock_baskets_stay_protected_beside_one_hypothesis(self):
        orders = [order(f"b{index:03d}", "2026-12-12", {f"P{index:03d}": 1}) for index in range(95)]
        lots = [lot(f"L{index:03d}", f"P{index:03d}", 1, AS_OF, "2027-06-01") for index in range(95)]
        orders.append(order("extra", "2026-12-20", {"EXTRA": 1}))
        result = self.build(snapshot(orders, lots), [line("IN-1", "EXTRA", 1, eta="2026-12-12")])
        protected = result["reality"]["protected_order_ids"]
        self.assertEqual(len(protected), 95)
        self.assertEqual(protected, sorted(f"b{index:03d}" for index in range(95)))
        self.assertEqual(result["projection"]["recovered_order_ids"], ["extra"])
        self.assertEqual(result["waterfall"]["served_today"], 95)
        self.assertEqual(result["waterfall"]["recoverable_inbound"], 1)
        self.assertEqual(result["waterfall"]["net_on_time"], 96)
        self.assertTrue(set(protected).isdisjoint(result["projection"]["reference_lost_order_ids"]))
        for row in result["shelf_life_sensitivity"]:
            self.assertEqual(row["protected_baskets"], 95)
        self.assertNotIn("hypothesis:shipment:IN-1", {item["id"] for item in lots})

    def test_unusable_history_omits_the_chance_and_still_reads_the_stock(self):
        stock = snapshot([order("open", "2026-12-18", {"A": 1})], [lot("on-hand", "A", 1, AS_OF, "2027-06-01")])
        result = self.build(stock, [line("L1", "A", 1)], [{"supplier_id": "SUP-1"}])
        self.assertEqual(result["arrival_history"], "unavailable")
        self.assertEqual(result["inbound"], [])
        self.assertEqual(result["reality"]["protected_order_ids"], ["open"])
        self.assertEqual(result["projection"]["recovered_baskets"], 0)

    def test_stock_curve_stays_on_order_dates_when_inbound_is_added(self):
        stock = snapshot(
            [
                order("early", "2026-12-12", {"A": 2}),
                order("gap", "2026-12-14", {"A": 2}),
            ],
            [
                lot("short", "A", 2, AS_OF, "2027-01-03"),
                lot("fresh", "A", 1, AS_OF, "2027-06-01"),
            ],
            risk_through="2026-12-16",
        )
        receipt = [line("IN-A", "A", 5, eta="2026-12-15")]
        bare = self.build(stock)
        with_in = self.build(stock, receipt)
        part = bare["critical_parts"][0]
        projected = with_in["critical_parts"][0]
        self.assertEqual(part["sku"], "A")
        self.assertEqual(part["shortage_from"], "2026-12-14")
        self.assertEqual(part["demand_cum"], [
            {"date": "2026-12-12", "units": 2},
            {"date": "2026-12-14", "units": 4},
        ])
        self.assertEqual(part["supply_cum"], [
            {"date": "2026-12-12", "units": 2},
            {"date": "2026-12-14", "units": 3},
        ])
        self.assertEqual(projected["demand_cum"], part["demand_cum"])
        self.assertEqual(projected["supply_cum"], part["supply_cum"])
        self.assertEqual(projected["shortage_from"], part["shortage_from"])
        self.assertEqual(bare["risk_through"], "2026-12-16")
        demand = units_on(projected["projected_demand_cum"])
        supply = units_on(projected["projected_supply_cum"])
        inbound = units_on(projected["projected_inbound_covered_cum"])
        stock_cov = units_on(projected["projected_stock_covered_cum"])
        self.assertEqual(demand["2026-12-11"], 0)
        self.assertEqual(demand["2026-12-13"], 2)
        self.assertEqual(demand["2026-12-14"], 4)
        self.assertEqual(demand["2026-12-16"], 4)
        self.assertEqual(supply["2026-12-12"], 3)
        self.assertEqual(supply["2026-12-14"], 3)
        self.assertEqual(inbound["2026-12-14"], 0)
        self.assertEqual(inbound["2026-12-15"], 0)
        self.assertEqual(stock_cov["2026-12-15"], 3)
        self.assertEqual(supply["2026-12-15"], 8)
        self.assertLess(stock_cov["2026-12-15"] + inbound["2026-12-15"], supply["2026-12-15"])
        self.assertEqual(projected["projected_shortage_from"], "2026-12-14")

    def test_projected_supply_keeps_surplus_then_falls_at_the_strict_expiry_limit(self):
        # Last eligible day is expires_on - 21 - 1. Equality with the cutoff is ineligible.
        stock = snapshot(
            [order("one", "2026-12-11", {"A": 1}), order("later", "2026-12-13", {"A": 10})],
            [lot("short-life", "A", 5, AS_OF, "2027-01-02")],
            risk_through="2026-12-13",
        )
        result = self.build(stock)
        part = result["critical_parts"][0]
        supply = units_on(part["projected_supply_cum"])
        demand = units_on(part["projected_demand_cum"])
        self.assertEqual(demand["2026-12-11"], 1)
        self.assertEqual(demand["2026-12-12"], 1)
        self.assertEqual(demand["2026-12-13"], 11)
        self.assertEqual(supply["2026-12-11"], 5)
        self.assertGreater(supply["2026-12-11"], demand["2026-12-11"])
        self.assertEqual(supply["2026-12-12"], 1)
        self.assertEqual(supply["2026-12-13"], 1)
        self.assertEqual(part["projected_shortage_from"], "2026-12-13")
        self.assertEqual(part["shortage_from"], "2026-12-13")
        self.assertEqual(result["supplier_drafts"], [])

    def test_late_eta_does_not_serve_overdue_demand_and_can_still_raise_later_supply(self):
        stock = snapshot(
            [order("waiting", "2026-12-14", {"A": 1})],
            [],
            risk_through="2026-12-17",
        )
        result = self.build(stock, [line("LATE", "A", 4, eta="2026-12-16")])
        part = result["critical_parts"][0]
        supply = units_on(part["projected_supply_cum"])
        demand = units_on(part["projected_demand_cum"])
        inbound = units_on(part["projected_inbound_covered_cum"])
        stock_cov = units_on(part["projected_stock_covered_cum"])
        self.assertEqual(demand["2026-12-13"], 0)
        self.assertEqual(demand["2026-12-14"], 1)
        self.assertEqual(supply["2026-12-14"], 0)
        self.assertEqual(inbound["2026-12-14"], 0)
        self.assertEqual(part["projected_shortage_from"], "2026-12-14")
        self.assertEqual(inbound["2026-12-16"], 0)
        self.assertEqual(supply["2026-12-16"], 4)
        self.assertEqual(stock_cov["2026-12-16"], 0)
        self.assertGreater(supply["2026-12-16"], demand["2026-12-16"])
        self.assertEqual(result["projection"]["recovered_order_ids"], [])
        self.assertEqual(result["supplier_drafts"], [{
            "supplier_id": "SUP-1",
            "supplier_name": "SUP-1",
            "scenario": "projection",
            "origin": "accepted_announced_lines",
            "items": [{
                "sku": "A",
                "quantity": 1,
                "needed_by": "2026-12-14",
                "affected_order_ids": ["waiting"],
            }],
        }])

    def test_supplier_drafts_keep_unique_baskets_and_name_alternatives_without_repeating_need(self):
        stock = snapshot(
            [
                order("first", "2026-12-13", {"A": 3, "B": 1}),
                order("second", "2026-12-13", {"A": 2}),
                order("other", "2026-12-15", {"C": 4}),
            ],
            [lot("cover-a", "A", 1, AS_OF, "2027-06-01")],
            risk_through="2026-12-16",
        )
        inbound = [
            line("A1", "A", 8, eta="2026-12-12", supplier_id="SUP-A", supplier_name="Alpha"),
            line("A2", "A", 8, eta="2026-12-14", supplier_id="SUP-B", supplier_name="Beta"),
            line("C1", "C", 4, eta="2026-12-12", supplier_id="SUP-C", supplier_name="Cedar"),
        ]
        result = self.build(stock, inbound)
        self.assertEqual(result["supplier_drafts"], [
            {
                "supplier_id": "SUP-A",
                "supplier_name": "Alpha",
                "scenario": "projection",
                "origin": "accepted_announced_lines",
                "items": [{
                    "sku": "A",
                    "quantity": 4,
                    "needed_by": "2026-12-13",
                    "affected_order_ids": ["first", "second"],
                    "alternative_supplier_ids": ["SUP-B"],
                }],
            },
            {
                "supplier_id": "SUP-C",
                "supplier_name": "Cedar",
                "scenario": "projection",
                "origin": "accepted_announced_lines",
                "items": [{
                    "sku": "C",
                    "quantity": 4,
                    "needed_by": "2026-12-15",
                    "affected_order_ids": ["other"],
                }],
            },
        ])
        quantities = [
            item["quantity"]
            for draft in result["supplier_drafts"]
            for item in draft["items"]
            if item["sku"] == "A"
        ]
        self.assertEqual(quantities, [4])
        self.assertEqual(result["supplier_drafts"][0]["items"][0]["alternative_supplier_ids"], ["SUP-B"])
        blob = json.dumps(result["supplier_drafts"])
        self.assertNotIn("mailto", blob)
        self.assertNotIn("mailto:", blob.lower())

    def test_missing_supplier_or_inbound_stays_a_true_empty_draft(self):
        stock = snapshot(
            [order("open", "2026-12-18", {"A": 1})],
            [],
            risk_through="2026-12-18",
        )
        self.assertEqual(self.build(stock)["supplier_drafts"], [])
        other_sku = self.build(stock, [line("B1", "B", 9, supplier_id="SUP-B", supplier_name="Other")])
        self.assertEqual(other_sku["supplier_drafts"], [])
        named = self.build(stock, [line("A1", "A", 1, supplier_id="SUP-A", supplier_name="  ")])
        self.assertEqual(named["supplier_drafts"][0]["supplier_name"], "SUP-A")


if __name__ == "__main__":
    unittest.main()
