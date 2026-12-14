"""Verify stock-plan disclosure with synthetic server responses and pinned inputs."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import scripts.serve_triage as st  # noqa: E402
from rushproof.triage import json_sha256  # noqa: E402

FILL = "11111111-0000-4000-8000-{:012d}"
QUEUE_HELD, PANEL_HELD = sorted(st.ORDER_DELTA_QUEUE_HELD), sorted(st.ORDER_DELTA_PANEL_HELD)


def world():
    """389 orders. 94 common, panel adds 2d98041d (95), queue adds the two smaller orders (96)."""
    others = [FILL.format(i) for i in range(386)]
    ids = others + QUEUE_HELD + PANEL_HELD
    ship = {i: ("2026-12-17" if i in QUEUE_HELD + PANEL_HELD else "2026-12-1" + str(n % 10)) for n, i in enumerate(ids)}
    common = others[:94]
    panel = set(common) | set(QUEUE_HELD)
    queue_complete = set(common) | set(PANEL_HELD)
    snapshot = {"as_of": "2026-12-11", "orders": [{"id": i, "ship_by": ship[i]} for i in ids]}
    snap = json_sha256(snapshot)
    queue = {"snapshot": {"as_of": "2026-12-11", "sha256": snap},
             "orders": [{"order_id": i, "ship_by": ship[i], "cause": "allocation_competition"}
                        for i in ids if i not in queue_complete], "omitted_by_class": {}}
    monday = {"as_of": "2026-12-11", "snapshot_sha256": snap, "mode": "simulation", "release_allowed": False,
              "waterfall": {"total": 389, "served_today": 95, "lost_expiry": 10, "lost_competition": 284},
              "reality": {"basis": "atomic_fefo_on_hand", "served_baskets": 95, "protected_baskets": 95,
                          "protected_order_ids": sorted(panel)},
              "customers_at_risk": [{"order_id": i, "ship_by": ship[i], "cause": "competition",
                                     "case_available": i not in PANEL_HELD} for i in ids if i not in panel]}
    receiving = {"schema_version": 1, "mode": "conditional_receiving_simulation", "dispatch_guarantee": False,
                 "snapshot_sha256": snap, "total_orders": 389, "verified_stock_orders": 96,
                 "optimistic_fefo_orders": 389, "protected_orders": 96, "shipments": [{}], "evidence_sha256": "e" * 64}
    workqueue = {"queue": queue, "cases": {i: {"id": i, "lot_query": {"order_id": i}} for i in ids[:293]}, "suppliers": {}}
    workqueue["monday_forecast"] = copy.deepcopy(monday)
    pins = {"queue": json_sha256(queue), "customers_at_risk": json_sha256(monday["customers_at_risk"]),
            "cases": json_sha256(sorted(workqueue["cases"])), "reality": json_sha256(monday["reality"])}
    return {"snapshot": snapshot, "snap": snap, "workqueue": workqueue, "monday": monday, "receiving": receiving,
            "pins": pins}


def patched(w):
    return mock.patch.multiple(st, ARRIVAL_SNAPSHOT=w["snap"], LOT_RULE_HORIZON="e" * 64, ORDER_DELTA_PINS=w["pins"],
                               snapshot_identity=json_sha256)


def proven(w, monday_status=200, receiving_status=200):
    with patched(w):
        return st.order_delta_proven(w["workqueue"], w["snapshot"], receiving_status, w["receiving"],
                                     monday_status, w["monday"])


class Gate(unittest.TestCase):
    def test_exact_case_is_proven(self):
        self.assertIs(proven(world()), True)

    def test_every_doubt_omits(self):
        def edit(path, value):
            def change(w):
                node = w
                for key in path[:-1]:
                    node = node[key]
                node[path[-1]] = value
            return change

        def drop_at_risk(order_id):
            return lambda w: w["monday"].__setitem__("customers_at_risk", [r for r in w["monday"]["customers_at_risk"]
                                                                            if r["order_id"] != order_id])
        cases = {
            "inconsistent case id": edit(("workqueue", "cases", FILL.format(0), "id"), FILL.format(1)),
            "raw mode": edit(("workqueue", "monday_forecast", "mode"), "other"),
            "raw permit": edit(("workqueue", "monday_forecast", "release_allowed"), True),
            "receiving other plan": edit(("receiving", "evidence_sha256"), "f" * 64),
            "receiving guarantees dispatch": edit(("receiving", "dispatch_guarantee"), True),
            "receiving 390 orders": edit(("receiving", "total_orders"), 390),
            "receiving 96 as text": edit(("receiving", "verified_stock_orders"), "96"),
            "monday other date": edit(("monday", "as_of"), "2026-12-12"),
            "monday not simulation": edit(("monday", "mode"), "live"),
            "monday release allowed": edit(("monday", "release_allowed"), True),
            "queue other date": edit(("workqueue", "queue", "snapshot", "as_of"), "2026-12-12"),
            "marker injected in queue": edit(("workqueue", "queue", "order_delta"), st.ORDER_DELTA),
            "marker injected in monday": edit(("monday", "order_delta"), st.ORDER_DELTA),
            "case available for a panel order": lambda w: w["monday"]["customers_at_risk"][-1].update(case_available=True),
            "reality not 95": edit(("monday", "reality", "served_baskets"), 96),
            "queue order removed": lambda w: w["workqueue"]["queue"]["orders"].pop(),
            "cases changed": lambda w: w["workqueue"]["cases"].pop(next(iter(w["workqueue"]["cases"]))),
            "panel order missing from at risk": drop_at_risk(PANEL_HELD[0]),
            "snapshot ship day moved": lambda w: w["snapshot"]["orders"][-1].update(ship_by="2026-12-18"),
            "queue missing": lambda w: w["workqueue"].pop("queue"),
            "reality malformed": edit(("monday", "reality"), None),
        }
        for name, change in cases.items():
            with self.subTest(name):
                w = world()
                change(w)
                self.assertIs(proven(w), False)
        self.assertIs(proven(world(), monday_status=409), False)
        self.assertIs(proven(world(), receiving_status=404), False)

    def test_recount_is_needed_even_with_matching_pins(self):
        # Rebuild a coherent 2-for-2 world and re-pin it: the recount, not the pins, must refuse it.
        w = world()
        extra = FILL.format(200)
        w["monday"]["reality"]["protected_order_ids"] = sorted(set(w["monday"]["reality"]["protected_order_ids"]) | {extra})
        w["monday"]["reality"]["served_baskets"] = 96
        w["monday"]["customers_at_risk"] = [r for r in w["monday"]["customers_at_risk"] if r["order_id"] != extra]
        w["pins"] = {**w["pins"], "customers_at_risk": json_sha256(w["monday"]["customers_at_risk"]),
                     "reality": json_sha256(w["monday"]["reality"])}
        self.assertIs(proven(w), False)


class Responses(unittest.TestCase):
    def serve(self, w, path, monday_status=200):
        with patched(w), mock.patch.object(st, "receiving_horizon_for", return_value=(200, w["receiving"])), \
                mock.patch.object(st, "monday_forecast_for", return_value=(monday_status, w["monday"])), \
                mock.patch.object(st, "select_reviewer_example", return_value=None), \
                tempfile.TemporaryDirectory() as assets:
            handler = st.handler_for({"scenarios": []}, Path(assets), workqueue=w["workqueue"], stock_snapshot=w["snapshot"])
            sent = []
            h = handler.__new__(handler)
            h.path = path
            h.send_json = lambda status, value: sent.append((status, json.loads(json.dumps(value))))
            h.do_GET()
            return sent[0]

    def test_marker_first_and_everything_else_identical(self):
        w = world()
        before = copy.deepcopy(w)
        for path, source in (("/api/monday", w["monday"]), ("/api/order-queue", w["workqueue"]["queue"])):
            status, body = self.serve(w, path)
            self.assertEqual(status, 200)
            self.assertEqual(next(iter(body)), "order_delta")
            self.assertEqual(body["order_delta"], "strict-stock-95-96-v1")
            self.assertEqual({k: v for k, v in body.items() if k != "order_delta"}, json.loads(json.dumps(source)))
        self.assertEqual(w, before, "source objects untouched")

    def test_without_proof_responses_are_unchanged(self):
        w = world()
        w["receiving"]["evidence_sha256"] = "f" * 64
        for path, source in (("/api/monday", w["monday"]), ("/api/order-queue", w["workqueue"]["queue"])):
            status, body = self.serve(w, path)
            self.assertEqual((status, body), (200, json.loads(json.dumps(source))))

    def test_injected_marker_is_never_served(self):
        w = world()
        w["workqueue"]["queue"]["order_delta"] = "strict-stock-95-96-v1"
        for path in ("/api/monday", "/api/order-queue"):
            status, body = self.serve(w, path)
            self.assertNotIn("order_delta", body)
        self.assertIn("order_delta", w["workqueue"]["queue"], "source left as it was")

    def test_monday_error_status_passes_through(self):
        w = world()
        w["monday"] = {"status": "monday_forecast_unverified"}
        status, body = self.serve(w, "/api/monday", monday_status=409)
        self.assertEqual((status, body), (409, {"status": "monday_forecast_unverified"}))

    def test_query_still_refused(self):
        status, body = self.serve(world(), "/api/monday?x=1")
        self.assertEqual((status, body), (400, {"status": "invalid_monday_query"}))
