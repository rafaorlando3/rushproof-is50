"""AI suggestions for steps 2 and 3 stay inside verified candidates (Claude, IS50 UX v2 p5)."""

import json
from http.server import ThreadingHTTPServer
from pathlib import Path
import sys
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from rushproof.step_suggestion import receiving_scenario, recovery_scenario
from rushproof.triage_ai import prioritize
from scripts.serve_triage import handler_for

# A stand-in model: reads the payload and picks the second allowed intent (or a forged one).
PICK_SECOND = (
    "import json,sys;p=json.load(sys.stdin);c=p['allowed_intents'][1];"
    "print(json.dumps({'action_id':c['action_id'],'evidence_ids':c['required_evidence_ids']}))"
)
FORGE = "print('{\"action_id\": \"release-now\", \"evidence_ids\": [\"hold\"]}')"
LEAVE_OUT_HOLD = (
    "import json,sys;p=json.load(sys.stdin);c=p['allowed_intents'][1];"
    "print(json.dumps({'action_id':c['action_id'],'evidence_ids':[e for e in c['required_evidence_ids'] if e!='hold']}))"
)


def shipment(sid, supplier, eta, quantity, verified=False):
    return {"shipment_id": sid, "purchase_order_id": "PO-" + sid, "supplier_id": supplier,
            "supplier_name": supplier.title(), "eta": eta, "quantity": quantity, "shelf_life_verified": verified}


def coverage(order_id="order-a"):
    return {
        "as_of": "2026-12-11",
        "case": {"order_id": order_id, "ship_by": "2026-12-20", "required_units": 5, "release_allowed": False},
        "shipments": [
            shipment("early-less-punctual", "sup-a", "2026-12-12", 10),
            shipment("later-punctual", "sup-b", "2026-12-14", 10),
            shipment("same-supplier-earlier", "sup-b", "2026-12-13", 10),
            shipment("too-few", "sup-b", "2026-12-12", 4),
            shipment("after-ship-date", "sup-b", "2026-12-21", 10),
            shipment("already-overdue", "sup-b", "2026-12-10", 10),
            shipment("no-history", "sup-c", "2026-12-11", 10),
            shipment("verified-lot", "sup-b", "2026-12-12", 10, verified=True),
        ],
    }


PERFORMANCE = {"suppliers": [
    {"supplier_id": "sup-a", "eligible": 100, "on_time": 50},
    {"supplier_id": "sup-b", "eligible": 100, "on_time": 70},
]}


def deck(order_id="order-a"):
    def sim(status, gain):
        return {"mode": "simulation", "status": status, "reason": "Checked.",
                "coverage_change_vs_same_input_fefo": gain}
    return {"order_id": order_id, "scenarios": [
        {"id": "minimum_receipt", "title": "Minimum", "simulation": sim("recoverable", 0)},
        {"id": "expiry_boundary", "title": "Boundary", "simulation": sim("blocked", None)},
        {"id": "coverage_repair", "title": "Verified alternative", "simulation": sim("recoverable", 5)},
        {"id": "not_simulated", "title": "Bad", "simulation": {"mode": "live", "status": "recoverable"}},
    ]}


class BuilderTests(unittest.TestCase):
    def test_receiving_candidates_follow_the_rule_shown_on_the_suppliers_panel(self):
        scenario = receiving_scenario(coverage(), PERFORMANCE)
        self.assertEqual([c["id"] for c in scenario["candidates"]],
                         ["same-supplier-earlier", "later-punctual", "early-less-punctual", "no-history"])
        first = scenario["candidates"][0]
        self.assertEqual(first["evidence_ids"],
                         ["hold", "eta:same-supplier-earlier", "qty:same-supplier-earlier", "rate:sup-b"])
        self.assertEqual(scenario["candidates"][-1]["evidence_ids"], ["hold", "eta:no-history", "qty:no-history"])
        evidence = [e["id"] for e in scenario["evidence"]]
        self.assertEqual(len(evidence), len(set(evidence)))
        self.assertNotIn("release", json.dumps(scenario["candidates"]).lower())

    def test_receiving_has_no_scenario_without_a_held_basket_or_candidates(self):
        released = coverage()
        released["case"]["release_allowed"] = True
        self.assertIsNone(receiving_scenario(released, PERFORMANCE))
        empty = coverage()
        empty["shipments"] = [shipment("too-few", "sup-a", "2026-12-12", 1)]
        self.assertIsNone(receiving_scenario(empty, PERFORMANCE))
        self.assertIsNone(receiving_scenario(None, PERFORMANCE))

    def test_recovery_puts_completing_scenarios_with_larger_gain_first(self):
        scenario = recovery_scenario(deck())
        self.assertEqual([c["id"] for c in scenario["candidates"]],
                         ["coverage_repair", "minimum_receipt", "expiry_boundary"])
        self.assertIsNone(recovery_scenario({"scenarios": []}))

    def test_without_a_model_the_fixed_rule_answers(self):
        result = prioritize(receiving_scenario(coverage(), PERFORMANCE))
        self.assertEqual((result["mode"], result["action_id"]), ("deterministic", "same-supplier-earlier"))

    def test_a_model_may_pick_another_verified_candidate(self):
        result = prioritize(recovery_scenario(deck()), [sys.executable, "-c", PICK_SECOND])
        self.assertEqual((result["mode"], result["action_id"]), ("live", "minimum_receipt"))

    def test_forged_or_incomplete_answers_fall_back_to_the_fixed_rule(self):
        for script in (FORGE, LEAVE_OUT_HOLD):
            result = prioritize(receiving_scenario(coverage(), PERFORMANCE), [sys.executable, "-c", script])
            self.assertEqual((result["mode"], result["action_id"]), ("fallback", "same-supplier-earlier"))


class StepSuggestionHTTPTests(unittest.TestCase):
    def serve(self, model_command=None, live_budget=16):
        workqueue = {
            "queue": {"snapshot": {"as_of": "2026-12-11", "sha256": "a" * 64}, "orders": []},
            "cases": {},
            "suppliers": {"order-a": coverage(), "order-b": {**coverage("order-b"), "shipments": []}},
            "inbound_recovery": {},
            "supplier_performance": PERFORMANCE,
        }
        routes = handler_for({"scenarios": []}, Path(__file__).resolve().parents[1] / "operator",
                             model_command, live_budget=live_budget, workqueue=workqueue)
        # The recovery deck is not validated by handler_for; the route reads it lazily.
        server = ThreadingHTTPServer(("127.0.0.1", 0), routes)
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        worker.start()
        self.addCleanup(worker.join, 2)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def post(self, origin, body, expected=200, content_type="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        request = Request(origin + "/api/step-suggestion", data=data, headers={"Content-Type": content_type})
        try:
            response = urlopen(request, timeout=10)
        except HTTPError as exc:
            response = exc
        with response:
            self.assertEqual(response.status, expected, body)
            return json.loads(response.read())

    def test_deterministic_and_unconfigured_live_requests_use_the_fixed_rule(self):
        origin = self.serve()
        for mode, expected_mode in (("deterministic", "deterministic"), ("live", "fallback")):
            answer = self.post(origin, {"step": "receiving", "order_id": "order-a", "mode": mode})
            self.assertEqual((answer["mode"], answer["action_id"]), (expected_mode, "same-supplier-earlier"))
            self.assertEqual(answer["candidate_ids"][0], "same-supplier-earlier")

    def test_live_answers_are_checked_and_budgeted(self):
        origin = self.serve([sys.executable, "-c", PICK_SECOND], live_budget=1)
        first = self.post(origin, {"step": "receiving", "order_id": "order-a", "mode": "live"})
        self.assertEqual((first["mode"], first["action_id"]), ("live", "later-punctual"))
        second = self.post(origin, {"step": "receiving", "order_id": "order-a", "mode": "live"})
        self.assertEqual((second["mode"], second["action_id"]), ("fallback", "same-supplier-earlier"))

    def test_invalid_or_unknown_requests_are_refused(self):
        origin = self.serve()
        for body in ({"step": "basket", "order_id": "order-a", "mode": "live"},
                     {"step": "receiving", "order_id": " ", "mode": "live"},
                     {"step": "receiving", "order_id": "order-a", "mode": "live", "extra": 1},
                     {"step": "receiving", "order_id": "order-a", "mode": "paid"}):
            self.assertEqual(self.post(origin, body, 400), {"status": "invalid_request"})
        self.post(origin, b"x" * 600, 400)
        self.post(origin, {"step": "receiving", "order_id": "order-a", "mode": "live"}, 400, "text/plain")
        for body in ({"step": "receiving", "order_id": "missing", "mode": "live"},
                     {"step": "receiving", "order_id": "order-b", "mode": "live"},
                     {"step": "recovery", "order_id": "order-a", "mode": "live"}):
            self.assertEqual(self.post(origin, body, 404), {"status": "no_suggestion_candidates"})


if __name__ == "__main__":
    unittest.main()
