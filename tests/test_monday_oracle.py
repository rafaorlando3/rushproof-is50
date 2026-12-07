"""The Monday panel oracle recomputes figures from the snapshot (Claude, IS50 Monday panel)."""

import unittest

from rushproof.baseline import allocate
from rushproof.monday_oracle import check, recompute


def snapshot():
    return {
        "as_of": "2026-12-11", "min_shelf_life_days": 21,
        "lots": [
            {"id": "fresh", "sku": "A", "quantity": 3, "available_on": "2026-12-11", "expires_on": "2027-03-01"},
            {"id": "old", "sku": "A", "quantity": 50, "available_on": "2026-12-11", "expires_on": "2026-12-25"},
            {"id": "b", "sku": "B", "quantity": 5, "available_on": "2026-12-11", "expires_on": "2027-03-01"},
        ],
        "orders": [
            {"id": "o1", "ship_by": "2026-12-12", "demand": {"A": 2, "B": 1}},  # served
            {"id": "o2", "ship_by": "2026-12-13", "demand": {"A": 2}},          # 1 fresh left: competition
            {"id": "o3", "ship_by": "2026-12-14", "demand": {"A": 4}},          # only 3 eligible ever: expiry
        ],
    }


GOOD = {
    "waterfall": {"total": 3, "served_today": 1, "lost_no_stock": 0, "lost_expiry": 1, "lost_competition": 1,
                  "recoverable_inbound": 1, "net_on_time": 2},
    "expiry_cliff": [{"last_ship_date": "2027-02-07", "units": 8}],
    "inbound": [{"shipment_id": "s", "p_on_time": 0.7, "rate_low": 0.5, "rate_high": 0.6,
                 "eta_p50": "2026-12-12", "eta_p90": "2026-12-14"}],
    "sensitivity": [{"delay_days": 0, "baskets_on_time": 2}, {"delay_days": 3, "baskets_on_time": 1}],
    "critical_parts": [{"sku": "A", "demand_cum": [{"units": 1}, {"units": 4}], "supply_cum": [{"units": 3}, {"units": 3}]}],
    "actions": [{"kind": "confirm_lot", "target": "Shipment s", "case": "/?case=o2#guided-receiving"}],
}


class MondayOracleTests(unittest.TestCase):
    def test_recompute_matches_the_baseline_allocator(self):
        truth = recompute(snapshot())
        self.assertEqual(truth["waterfall"], {"total": 3, "served_today": 1, "lost_no_stock": 0, "lost_expiry": 1,
                                              "lost_competition": 1})
        served = {line["order_id"] for line in allocate(snapshot())}
        self.assertEqual(len(served), truth["waterfall"]["served_today"])
        self.assertEqual(truth["expiry_cliff"], {"2027-02-07": 8})

    def test_a_consistent_payload_has_no_problems(self):
        self.assertEqual(check(GOOD, snapshot()), [])

    def test_each_kind_of_error_is_reported_with_its_reason(self):
        cases = {
            "waterfall.served_today": {"waterfall": {**GOOD["waterfall"], "served_today": 2}},
            "net_on_time": {"waterfall": {**GOOD["waterfall"], "net_on_time": 3}},
            "expiry_cliff": {"expiry_cliff": [{"last_ship_date": "2027-02-07", "units": 9}]},
            "p_on_time": {"inbound": [{**GOOD["inbound"][0], "p_on_time": 1.2}]},
            "P50": {"inbound": [{**GOOD["inbound"][0], "eta_p50": "2026-12-20"}]},
            "sensitivity": {"sensitivity": [{"delay_days": 0, "baskets_on_time": 1}, {"delay_days": 2, "baskets_on_time": 2}]},
            "decreases": {"critical_parts": [{"sku": "A", "demand_cum": [{"units": 4}, {"units": 1}]}]},
            "does not open a case": {"actions": [{"target": "x", "case": "https://example.com/?case=o2"}]},
            "release wording": {"actions": [{"target": "Release basket o2", "case": "/?case=o2"}]},
        }
        for expected, change in cases.items():
            problems = check({**GOOD, **change}, snapshot())
            self.assertTrue(any(expected in p for p in problems), (expected, problems))


    def test_codex_counterproofs_are_rejected(self):
        # Codex review of b7097ec: these three mutations used to pass.
        without_net = {**GOOD, "waterfall": {k: v for k, v in GOOD["waterfall"].items() if k != "net_on_time"}}
        self.assertTrue(any("net_on_time is missing" in p for p in check(without_net, snapshot())))
        without_cliff = {k: v for k, v in GOOD.items() if k != "expiry_cliff"}
        self.assertTrue(any("expiry_cliff is missing" in p for p in check(without_cliff, snapshot())))
        partial_cliff = {**GOOD, "expiry_cliff": []}
        self.assertTrue(any("expiry_cliff differs" in p for p in check(partial_cliff, snapshot())))
        ghost = {**GOOD, "actions": [{"kind": "confirm_lot", "target": "x", "case": "/?case=not-in-snapshot"}]}
        self.assertTrue(any("does not open a case" in p for p in check(ghost, snapshot())))
        valid = {**GOOD, "actions": [{"kind": "confirm_lot", "target": "x", "case": "/?case=o3#guided-receiving"}]}
        self.assertEqual(check(valid, snapshot()), [])

    def test_no_stock_at_all_is_not_called_an_expiry_problem(self):
        empty = {**snapshot(), "lots": []}
        truth = recompute(empty)
        self.assertEqual(truth["waterfall"], {"total": 3, "served_today": 0, "lost_no_stock": 3, "lost_expiry": 0,
                                              "lost_competition": 0})
        self.assertEqual(truth["expiry_cliff"], {})


if __name__ == "__main__":
    unittest.main()


# Item 3: projected cumulative curves -----------------------------------------------------------------------

import copy  # noqa: E402

from rushproof.monday_oracle import accepted_inbound, check_projected, projected_curve  # noqa: E402


def curve_snapshot():
    """Four-day horizon for SKU P: 11/12 to 14/12 inclusive, no order on 12/12."""
    return {
        "as_of": "2026-12-11", "risk_through": "2026-12-14", "min_shelf_life_days": 21,
        "lots": [
            {"id": "s1", "sku": "P", "quantity": 3, "available_on": "2026-12-11", "expires_on": "2027-03-01"},
            # Expires exactly at 13/12 + 21 days: eligible on 11/12 and 12/12, never from 13/12 on.
            {"id": "edge", "sku": "P", "quantity": 4, "available_on": "2026-12-11", "expires_on": "2027-01-03"},
            {"id": "q", "sku": "Q", "quantity": 9, "available_on": "2026-12-11", "expires_on": "2027-03-01"},
        ],
        "orders": [
            {"id": "o1", "ship_by": "2026-12-11", "demand": {"P": 2, "Q": 1}},
            {"id": "o3", "ship_by": "2026-12-13", "demand": {"P": 3}},
            {"id": "o4", "ship_by": "2026-12-14", "demand": {"P": 4}},
        ],
    }


def line(ident, eta, quantity, sku="P"):
    return {"shipment_line_id": ident, "shipment_id": "S-" + ident, "supplier_id": "SUP-1", "sku": sku,
            "eta": eta, "quantity": quantity}


def units(curve, field):
    return [point["units"] for point in curve[field]]


class ProjectedCurveTests(unittest.TestCase):
    def test_grid_is_daily_and_inclusive_with_a_day_without_orders(self):
        curve = projected_curve(curve_snapshot(), "P", (), 60)
        self.assertEqual([p["date"] for p in curve["projected_supply_cum"]],
                         ["2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"])
        self.assertEqual(units(curve, "projected_demand_cum"), [2, 2, 5, 9])

    def test_validity_equality_is_not_eligible_and_supply_drops_with_it(self):
        curve = projected_curve(curve_snapshot(), "P", (), 60)
        # 11/12: 3 + 4 eligible. 12/12: 2 served (FEFO takes "edge" first) + 5 left. 13/12: "edge" expires
        # exactly at 13/12 + 21, so only s1 counts: 2 served + 3.
        self.assertEqual(units(curve, "projected_supply_cum"), [7, 7, 5, 5])
        self.assertEqual(units(curve, "eligible_stock"), [7, 5, 3, 0])

    def test_true_shortage_and_unmet_demand_is_not_served_later(self):
        curve = projected_curve(curve_snapshot(), "P", (), 60)
        self.assertEqual(curve["projected_shortage_from"], "2026-12-14")
        self.assertEqual(curve["units_unmet_at_end"], 4)
        self.assertEqual(units(curve, "projected_stock_covered_cum"), [2, 2, 5, 5])

    def test_eta_cut_counts_a_line_from_its_eta_only_and_a_late_eta_never(self):
        rows = [line("on-time", "2026-12-14", 4), line("late", "2026-12-15", 50), line("before", "2026-12-10", 50)]
        inbound = accepted_inbound(rows, "2026-12-11")
        self.assertEqual([l["id"] for l in inbound], ["hypothesis:shipment:on-time", "hypothesis:shipment:late"])
        curve = projected_curve(curve_snapshot(), "P", inbound, 60)
        self.assertEqual(units(curve, "eligible_inbound"), [0, 0, 0, 4])
        self.assertIsNone(curve["projected_shortage_from"])
        self.assertEqual(units(curve, "projected_inbound_covered_cum"), [0, 0, 0, 4])
        self.assertEqual(curve["units_unmet_at_end"], 0)

    def test_stock_above_demand_has_no_shortage(self):
        snap = curve_snapshot()
        snap["lots"][0]["quantity"] = 30
        curve = projected_curve(snap, "P", (), 60)
        self.assertIsNone(curve["projected_shortage_from"])
        self.assertTrue(all(s >= d for s, d in zip(units(curve, "projected_supply_cum"), units(curve, "projected_demand_cum"))))
        self.assertEqual(units(curve, "projected_supply_cum")[-1], 32)

    def test_no_double_use_and_the_snapshot_is_preserved(self):
        snap = curve_snapshot()
        original = copy.deepcopy(snap)
        rows = [line("a", "2026-12-12", 5), line("a", "2026-12-12", 5)]
        inbound = accepted_inbound(rows, snap["as_of"])
        self.assertEqual(len(inbound), 1)
        with self.assertRaises(ValueError):
            accepted_inbound([line("a", "2026-12-12", 5), line("a", "2026-12-12", 6)], snap["as_of"])
        curve = projected_curve(snap, "P", inbound, 60)
        stock = units(curve, "projected_stock_covered_cum")[-1]
        incoming = units(curve, "projected_inbound_covered_cum")[-1]
        self.assertLessEqual(stock, curve["stock_units"])
        self.assertLessEqual(incoming, curve["inbound_units"])
        self.assertEqual(stock + incoming + curve["units_unmet_at_end"], units(curve, "projected_demand_cum")[-1])
        self.assertEqual(snap, original)

    def test_check_accepts_old_payloads_and_its_own_curve(self):
        snap = curve_snapshot()
        old = {"critical_parts": [{"sku": "P", "shortage_from": "2026-12-14"}]}
        self.assertEqual(check_projected(old, snap, []), [])
        rows = [line("on-time", "2026-12-14", 4)]
        curve = projected_curve(snap, "P", accepted_inbound(rows, snap["as_of"]), 60)
        part = {"sku": "P", "shortage_from": "2026-12-14",
                **{k: curve[k] for k in ("projected_demand_cum", "projected_supply_cum", "projected_shortage_from",
                                         "projected_stock_covered_cum", "projected_inbound_covered_cum")}}
        good = {"risk_through": "2026-12-14", "assumed_life_days": 60, "critical_parts": [part]}
        self.assertEqual(check_projected(good, snap, rows), [])

    def test_check_reports_each_broken_projection(self):
        snap = curve_snapshot()
        rows = [line("on-time", "2026-12-14", 4)]
        curve = projected_curve(snap, "P", accepted_inbound(rows, snap["as_of"]), 60)
        base = {"risk_through": "2026-12-14", "assumed_life_days": 60, "critical_parts": [
            {"sku": "P", **{k: curve[k] for k in ("projected_demand_cum", "projected_supply_cum", "projected_shortage_from")}}]}

        def broken(change):
            payload = copy.deepcopy(base)
            change(payload, payload["critical_parts"][0])
            return " ".join(check_projected(payload, snap, rows))

        self.assertIn("daily grid", broken(lambda p, part: part["projected_supply_cum"].pop(1)))
        self.assertIn("differs from the oracle", broken(lambda p, part: part["projected_supply_cum"][3].update(units=99)))
        self.assertIn("projected_shortage_from", broken(lambda p, part: part.update(projected_shortage_from="2026-12-14")))
        self.assertIn("risk_through", broken(lambda p, part: p.pop("risk_through")))
        self.assertIn("missing projected_supply_cum", broken(lambda p, part: part.pop("projected_supply_cum")))
        self.assertIn("assumed_life_days", broken(lambda p, part: p.pop("assumed_life_days")))
        self.assertIn("shortage_from (stock only)", broken(lambda p, part: part.update(shortage_from="2026-12-13")))
        # Announced lines counted twice would raise the supply: the oracle reads each line once.
        self.assertEqual(check_projected(base, snap, rows + rows), [])
