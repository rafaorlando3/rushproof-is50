"""Claude-owned tests for rushproof.triage_ai (IS50-V1).

Every "model" here is a local Python stub run with sys.executable; no provider
is ever contacted. Run: python3 -m unittest tests.test_triage_ai -v
"""

import copy
import json
import os
import shlex
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from rushproof.triage_ai import prioritize  # noqa: E402

SCENARIO = {
    "id": "basket-42",
    "title": "Basket 42 blocked on PART001",
    "focus": "Which condition unblocks the basket?",
    "evidence": [
        {"id": "ev-res", "label": "Physical reservation", "detail": "Lot L7 reserved for order 17"},
        {"id": "ev-exp", "label": "Shelf life", "detail": "Lot L9 expires on the cutoff day"},
        {"id": "ev-po", "label": "Inbound", "detail": "PO 88 lands 2026-12-18"},
    ],
    "candidates": [
        {"id": "release-reservation", "label": "Release reservation on L7", "evidence_ids": ["ev-res"], "priority": 2},
        {"id": "expedite-po", "label": "Expedite PO 88", "evidence_ids": ["ev-po", "ev-exp"], "priority": 1},
        {"id": "accept-shorter-life", "label": "Ask customer to accept L9", "evidence_ids": ["ev-exp"], "priority": 3},
    ],
}
BASELINE = ("expedite-po", ["ev-po", "ev-exp"])


class Stubs:
    """Writes throwaway model stubs into a private temp directory."""

    def __init__(self):
        self.dir = tempfile.TemporaryDirectory()

    def command(self, body):
        path = os.path.join(self.dir.name, f"stub{len(os.listdir(self.dir.name))}.py")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write("import json, sys, time\npayload = json.load(sys.stdin)\n" + body)
        return [sys.executable, "-I", path]

    def replying(self, answer):
        return self.command(f"print(json.dumps({answer!r}))\n")


class DeterministicTests(unittest.TestCase):
    def test_lowest_priority_wins_and_carries_its_evidence(self):
        out = prioritize(SCENARIO)
        self.assertEqual(set(out), {"mode", "action_id", "evidence_ids", "latency_ms"})
        self.assertEqual((out["mode"], out["action_id"], out["evidence_ids"]), ("deterministic",) + BASELINE)
        self.assertIsInstance(out["latency_ms"], int)

    def test_tie_breaks_by_id(self):
        s = copy.deepcopy(SCENARIO)
        for c in s["candidates"]:
            c["priority"] = 1
        self.assertEqual(prioritize(s)["action_id"], "accept-shorter-life")

    def test_input_is_not_mutated(self):
        s = copy.deepcopy(SCENARIO)
        prioritize(s)
        self.assertEqual(s, SCENARIO)

    def test_invalid_scenarios_raise(self):
        broken = []
        s = copy.deepcopy(SCENARIO); s["candidates"] = []; broken.append(s)
        s = copy.deepcopy(SCENARIO); s["candidates"][0]["evidence_ids"] = ["ev-ghost"]; broken.append(s)
        s = copy.deepcopy(SCENARIO); s["candidates"][1]["id"] = "release-reservation"; broken.append(s)
        s = copy.deepcopy(SCENARIO); s["candidates"][0]["priority"] = True; broken.append(s)
        s = copy.deepcopy(SCENARIO); s["candidates"][0]["priority"] = float("nan"); broken.append(s)
        s = copy.deepcopy(SCENARIO); s["candidates"][0]["evidence_ids"] = ["ev-res", "ev-res"]; broken.append(s)
        s = copy.deepcopy(SCENARIO); s["evidence"].append(dict(s["evidence"][0])); broken.append(s)
        for scenario in broken:
            with self.subTest(scenario=scenario):
                with self.assertRaises(ValueError):
                    prioritize(scenario)

    def test_bad_timeout_and_command_raise(self):
        for timeout in (0, -1, float("inf"), True):
            with self.assertRaises(ValueError):
                prioritize(SCENARIO, [sys.executable, "-c", "pass"], timeout)
        for command in ("", [], [1, 2]):
            with self.assertRaises(ValueError):
                prioritize(SCENARIO, command)


class LiveModelTests(unittest.TestCase):
    def setUp(self):
        self.stubs = Stubs()
        self.addCleanup(self.stubs.dir.cleanup)

    def test_valid_choice_is_live_and_may_differ_from_rule(self):
        cmd = self.stubs.replying({"action_id": "release-reservation", "evidence_ids": ["ev-res"]})
        out = prioritize(SCENARIO, cmd)
        self.assertEqual((out["mode"], out["action_id"], out["evidence_ids"]),
                         ("live", "release-reservation", ["ev-res"]))

    def test_evidence_order_is_normalised(self):
        cmd = self.stubs.replying({"action_id": "expedite-po", "evidence_ids": ["ev-exp", "ev-po"]})
        out = prioritize(SCENARIO, cmd)
        self.assertEqual((out["mode"], out["evidence_ids"]), ("live", ["ev-po", "ev-exp"]))

    def test_duplicate_json_fields_never_override_earlier_claims(self):
        cases = (
            '{"action_id":"ship-anyway","action_id":"release-reservation","evidence_ids":["ev-res"]}',
            '{"action_id":"release-reservation","evidence_ids":["ev-exp"],"evidence_ids":["ev-res"]}',
        )
        for raw in cases:
            with self.subTest(raw=raw):
                out = prioritize(SCENARIO, self.stubs.command(f"print({raw!r})\n"))
                self.assertEqual((out["mode"], out["action_id"], out["evidence_ids"]), ("fallback",) + BASELINE)

    def test_string_command_is_split_without_shell(self):
        cmd = self.stubs.replying({"action_id": "accept-shorter-life", "evidence_ids": ["ev-exp"]})
        out = prioritize(SCENARIO, " ".join(shlex.quote(a) for a in cmd))
        self.assertEqual((out["mode"], out["action_id"]), ("live", "accept-shorter-life"))
        marker = os.path.join(self.stubs.dir.name, "pwned")
        injected = " ".join(shlex.quote(a) for a in cmd) + f" ; touch {shlex.quote(marker)}"
        prioritize(SCENARIO, injected)
        self.assertFalse(os.path.exists(marker))

    def test_payload_carries_evidence_and_allowed_intents_only(self):
        dump = os.path.join(self.stubs.dir.name, "payload.json")
        cmd = self.stubs.command(
            f"open({dump!r}, 'w').write(json.dumps(payload))\n"
            "print(json.dumps({'action_id': 'expedite-po', 'evidence_ids': ['ev-po', 'ev-exp']}))\n"
        )
        self.assertEqual(prioritize(SCENARIO, cmd)["mode"], "live")
        with open(dump, encoding="utf-8") as handle:
            payload = json.load(handle)
        self.assertEqual(set(payload), {"scenario_id", "title", "focus", "evidence", "allowed_intents", "response_format"})
        self.assertEqual([i["action_id"] for i in payload["allowed_intents"]],
                         [c["id"] for c in SCENARIO["candidates"]])
        self.assertNotIn("priority", json.dumps(payload["allowed_intents"]))

    def test_every_failure_falls_back_to_the_rule(self):
        cases = {
            "unknown_action": self.stubs.replying({"action_id": "ship-anyway", "evidence_ids": ["ev-res"]}),
            "missing_evidence": self.stubs.replying({"action_id": "expedite-po", "evidence_ids": ["ev-po"]}),
            "extra_evidence": self.stubs.replying({"action_id": "release-reservation", "evidence_ids": ["ev-res", "ev-po"]}),
            "other_candidates_evidence": self.stubs.replying({"action_id": "release-reservation", "evidence_ids": ["ev-exp"]}),
            "duplicate_evidence": self.stubs.replying({"action_id": "accept-shorter-life", "evidence_ids": ["ev-exp", "ev-exp"]}),
            "extra_key": self.stubs.replying({"action_id": "expedite-po", "evidence_ids": ["ev-po", "ev-exp"], "why": "x"}),
            "not_an_object": self.stubs.replying(["expedite-po"]),
            "non_string_evidence": self.stubs.replying({"action_id": "expedite-po", "evidence_ids": [1, 2]}),
            "not_json": self.stubs.command("print('sure, expedite the PO')\n"),
            "empty_output": self.stubs.command("pass\n"),
            "nonzero_exit": self.stubs.command(
                "print(json.dumps({'action_id': 'release-reservation', 'evidence_ids': ['ev-res']}))\nsys.exit(3)\n"),
            "oversized": self.stubs.command("print(' ' * 70000 + '{}')\n"),
            "unavailable": [os.path.join(self.stubs.dir.name, "no-such-model")],
        }
        for name, cmd in cases.items():
            with self.subTest(name):
                out = prioritize(SCENARIO, cmd)
                self.assertEqual((out["mode"], out["action_id"], out["evidence_ids"]), ("fallback",) + BASELINE)

    def test_timeout_falls_back_promptly(self):
        cmd = self.stubs.command("time.sleep(30)\n")
        out = prioritize(SCENARIO, cmd, timeout_seconds=0.5)
        self.assertEqual((out["mode"], out["action_id"]), ("fallback", BASELINE[0]))
        self.assertLess(out["latency_ms"], 5000)


class CliTests(unittest.TestCase):
    def run_cli(self, *extra):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "scenario.json")
            with open(path, "w", encoding="utf-8") as handle:
                json.dump(SCENARIO, handle)
            done = subprocess.run(
                [sys.executable, "-m", "rushproof.triage_ai", path, *extra],
                cwd=ROOT, capture_output=True, text=True, timeout=30,
            )
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)

    def test_cli_deterministic(self):
        out = self.run_cli()
        self.assertEqual((out["mode"], out["action_id"], out["evidence_ids"]), ("deterministic",) + BASELINE)

    def test_cli_with_model_command(self):
        stubs = Stubs()
        self.addCleanup(stubs.dir.cleanup)
        cmd = stubs.replying({"action_id": "release-reservation", "evidence_ids": ["ev-res"]})
        out = self.run_cli("--model-command", " ".join(shlex.quote(a) for a in cmd))
        self.assertEqual((out["mode"], out["action_id"]), ("live", "release-reservation"))


if __name__ == "__main__":
    unittest.main()
