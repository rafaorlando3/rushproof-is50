"""Conservative tie-break for the editable receipt: deadline-first only when it is no worse."""

from copy import deepcopy
import json
import os
from pathlib import Path
import unittest
from unittest import mock

from rushproof.operator_receipt import OperatorReceiptRehearsal, simulate_operator_receipt
from rushproof.recovery import PreparedRecovery
from rushproof.triage import json_sha256

TARGET = "5dd8951b-60b0-4d25-847c-741a3a5fadbe"
FEFO17 = "2d98041d-b803-43e1-8d59-f73a29ee86b4"
FEFO19 = "846732b0-95a5-4b89-ad8b-8547934c195b"
ALT20 = "3865e46e-7cdd-48ec-a91c-442ef2a08940"
LATE22 = "50e1fd5c-cc22-4c90-be89-cb95d2ae6820"
SHIP_BY = {TARGET: "2026-12-17", FEFO17: "2026-12-17", FEFO19: "2026-12-19", ALT20: "2026-12-20",
           LATE22: "2026-12-22"}
PROPOSAL = {"kind": "confirmed_receipt", "lot": {"id": "hypothetical:x", "sku": "PART001", "quantity": 3,
                                                 "available_on": "2026-12-11", "expires_on": "2027-01-13"}}


def sim(recovered, fefo_only, risk, total=98, **override):
    body = {
        "schema_version": 1, "mode": "simulation", "status": "recoverable", "order_id": TARGET,
        "proposal_kind": "confirmed_receipt", "reason": "ok",
        "before": {"complete_orders": 96, "remaining_at_risk": 116453, "target_complete": False},
        "after": {"complete_orders": total, "remaining_at_risk": risk, "target_complete": True},
        "same_input_fefo": {"complete_orders": 98, "remaining_at_risk": 116428, "target_complete": False},
        "coverage_change_from_scenario": 2, "coverage_change_vs_same_input_fefo": total - 98,
        "covered_by_same_input_fefo_only": sorted(fefo_only), "covered_by_candidate_only": sorted(recovered),
        "recovered_order_ids": sorted(recovered), "displaced_order_ids": [], "would_displace_order_ids": [],
        "protected_order_ids": ["P1", "P2"], "violations": [], "snapshot_sha256": "a" * 64,
        "proposal": deepcopy(PROPOSAL), "reference_plan_sha256": "b" * 64, "result_plan_sha256": "c" * 64,
    }
    for key, value in override.items():
        if value is ...:
            body.pop(key)
        else:
            body[key] = value
    return {**body, "simulation_sha256": json_sha256(body)}


CURRENT = sim([TARGET, ALT20], [FEFO17, FEFO19], 116430)
DEADLINE = sim([TARGET, FEFO19], [FEFO17], 116424)


class FakePrepared:
    def __init__(self, current, deadline):
        self.results = {True: current, False: deadline}
        self.calls = []

    def simulate(self, *, order_id, proposal, alternate_coverage=False):
        self.calls.append(alternate_coverage)
        return self.results[alternate_coverage]


def choose(current=CURRENT, deadline=DEADLINE, ship_by=SHIP_BY):
    prepared = FakePrepared(current, deadline)
    return simulate_operator_receipt(prepared, TARGET, PROPOSAL, ship_by), prepared


class TieBreakRuleTests(unittest.TestCase):
    def test_switches_to_the_deadline_plan_when_it_is_no_worse(self):
        chosen, prepared = choose()
        self.assertIs(chosen, DEADLINE)
        self.assertEqual(prepared.calls, [True, False])
        self.assertNotIn("allocation_strategy", chosen)
        same_risk = sim([TARGET, FEFO19], [FEFO17], 116430)
        self.assertIs(choose(deadline=same_risk)[0], same_risk, "equal risk is allowed")

    def test_keeps_the_current_simulation_unchanged_otherwise(self):
        cases = {
            "same FEFO losses": sim([TARGET, FEFO19], [FEFO17, FEFO19], 116424),
            "a new FEFO loss": sim([TARGET, FEFO19], [FEFO17, LATE22], 116424),
            "more risk": sim([TARGET, FEFO19], [FEFO17], 116431),
            "fewer orders": sim([TARGET], [FEFO17], 116424, total=97),
            "more orders is not a tie": sim([TARGET, FEFO19, LATE22], [FEFO17], 116420, total=99),
            "fewer recovered by a date": sim([TARGET, LATE22], [FEFO17], 116424),
            "target not recovered": sim([FEFO19], [FEFO17], 116424),
            "violations": sim([TARGET, FEFO19], [FEFO17], 116424, violations=["x"]),
            "blocked": sim([TARGET, FEFO19], [FEFO17], 116424, status="blocked"),
            "target incomplete": sim([TARGET, FEFO19], [FEFO17], 116424,
                                     after={"complete_orders": 98, "remaining_at_risk": 116424, "target_complete": False}),
            "displaced order": sim([TARGET, FEFO19], [FEFO17], 116424, displaced_order_ids=["P1"]),
            "other snapshot": sim([TARGET, FEFO19], [FEFO17], 116424, snapshot_sha256="d" * 64),
            "other reference": sim([TARGET, FEFO19], [FEFO17], 116424, reference_plan_sha256="e" * 64),
            "other reservations": sim([TARGET, FEFO19], [FEFO17], 116424, protected_order_ids=["P1"]),
            "other FEFO": sim([TARGET, FEFO19], [FEFO17], 116424,
                              same_input_fefo={"complete_orders": 98, "remaining_at_risk": 1, "target_complete": False}),
            "other proposal": sim([TARGET, FEFO19], [FEFO17], 116424, proposal={"kind": "reallocate"}),
            "strategy mark": sim([TARGET, FEFO19], [FEFO17], 116424, allocation_strategy="guarded_capacity"),
        }
        tampered = deepcopy(DEADLINE)
        tampered["after"]["remaining_at_risk"] = 1
        cases["stale hash"] = tampered
        for name, deadline in cases.items():
            with self.subTest(name):
                chosen, _ = choose(deadline=deadline)
                self.assertIs(chosen, CURRENT)
                self.assertEqual(chosen["simulation_sha256"], CURRENT["simulation_sha256"])

    def test_dates_must_be_known_and_current_must_be_sound(self):
        self.assertIs(choose(ship_by={k: v for k, v in SHIP_BY.items() if k != FEFO19})[0], CURRENT)
        self.assertIs(choose(ship_by=None)[0], CURRENT)
        blocked = sim([], [], 116453, status="blocked")
        chosen, prepared = choose(current=blocked)
        self.assertIs(chosen, blocked)
        self.assertEqual(prepared.calls, [True], "no second simulation when the current one is not recoverable")

    def test_rehearse_uses_the_rule_with_snapshot_dates(self):
        from tests.test_editable_receipt import INPUTS, NATIVE_SNAPSHOT
        from tests.test_inbound_recovery import build, supplier
        rehearsal = OperatorReceiptRehearsal(NATIVE_SNAPSHOT, {"B": build()}, {"B": supplier()})
        with mock.patch("rushproof.operator_receipt.simulate_operator_receipt",
                        wraps=simulate_operator_receipt) as spy:
            receipt = rehearsal.rehearse("B", INPUTS)
        prepared, order_id, _, ship_by = spy.call_args.args
        self.assertEqual(order_id, "B")
        self.assertEqual(ship_by, {row["id"]: row["ship_by"] for row in NATIVE_SNAPSHOT["orders"]})
        self.assertEqual(receipt["scenario"]["simulation"]["order_id"], "B")


DATA = Path(os.environ["IS50_TIE_DATA"]) if os.environ.get("IS50_TIE_DATA") else None


@unittest.skipUnless(DATA is not None and (DATA / "21.json").is_file() and (DATA / "20.json").is_file(),
                     "set IS50_TIE_DATA to the directory containing the captured 21.json and 20.json fixtures")
class CapturedTieTests(unittest.TestCase):
    """Snapshot c8b3f84a, 3 PART001 on 11/12 with a hypothetical 13/01 expiry."""

    def check(self, name, total, risk):
        data = json.loads((DATA / name).read_text())
        snapshot = data["original"]
        prepared = PreparedRecovery(snapshot, priority_sku="PART001", protected_order_ids=None)
        ship_by = {row["id"]: row["ship_by"] for row in snapshot["orders"]}
        current = prepared.simulate(order_id=TARGET, proposal=data["proposal"], alternate_coverage=True)
        self.assertEqual(current["simulation_sha256"], data["simulation"]["simulation_sha256"],
                         "same context as the recorded receipt")
        chosen = simulate_operator_receipt(prepared, TARGET, data["proposal"], ship_by)
        self.assertEqual(chosen["after"], {"complete_orders": total, "remaining_at_risk": risk, "target_complete": True})
        self.assertEqual(chosen["recovered_order_ids"], sorted([TARGET, FEFO19]))
        self.assertEqual(chosen["covered_by_same_input_fefo_only"], [FEFO17], "17/12 is not presented as kept")
        self.assertEqual(chosen["covered_by_candidate_only"], [TARGET])
        self.assertEqual(chosen["same_input_fefo"], current["same_input_fefo"])
        self.assertEqual(chosen["protected_order_ids"], current["protected_order_ids"])
        self.assertNotIn("allocation_strategy", chosen)
        body = {key: value for key, value in chosen.items() if key != "simulation_sha256"}
        self.assertEqual(chosen["simulation_sha256"], json_sha256(body))
        return current, chosen

    def test_strict(self):
        current, _ = self.check("21.json", 98, 116424)
        self.assertEqual(current["after"]["remaining_at_risk"], 116430)

    def test_inclusive(self):
        current, _ = self.check("20.json", 103, 116341)
        self.assertEqual(current["after"]["remaining_at_risk"], 116347)


if __name__ == "__main__":
    unittest.main()
