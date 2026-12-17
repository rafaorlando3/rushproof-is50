"""build_sam_monday.check_recorded: a recorded SCO run is shown only when every field is bound to the inputs.

Cases from Sol's review (equipe-central QUADRO, 17/12 15h36; E/competitive-20261217/fechamento-1526/qa/check_build.py):
the earlier checks let edited runs through. The fixtures are the two clean-install runs (option 1 and option 2).
"""
from copy import deepcopy
import json
from pathlib import Path
import unittest

from scripts.build_sam_monday import BuildRefused, check_recorded

ROOT = Path(__file__).resolve().parents[1]
FIX = ROOT / "tests" / "fixtures" / "sam"
read = lambda p: json.loads(p.read_text(encoding="utf-8"))
TASKS = read(ROOT / "judge-demo" / "receipts" / "sco-tasks-snapshot.json")
CONTEXT = read(ROOT / "judge-demo" / "context.json")
PAIRED = read(ROOT / "sco" / "receipts" / "paired-promises.json")
OPENED = read(FIX / "opened.json")
RUNS = {1: read(FIX / "decided-1.json"), 2: read(FIX / "decided-2.json")}

# (argument, path, value): 0 tasks, 1 context, 2 paired, 3 opened, 4 decided
CASES = [(3, "issue.status", "closed"), (3, "option", 1), (4, "option", 2), (4, "option", True), (4, "option", 1.0),
         (4, "issue.resolutionNote", "Option 1: unrelated"), (4, "facts.waiting", []), (4, "facts.plan.orders", 132),
         (4, "scenarios.0.revenue", 0), (4, "shipped", True), (3, "reserved", True), (0, "snapshot_sha256", "0" * 64),
         (0, "lot.strict_over_days", 20), (1, "native_lead.quantity", 118), (4, "analysis.status", "pending"),
         (4, "facts.sources.paired_receipt_sha256", "wrong"), (4, "issue.resolutionUser", "Other"),
         (4, "issue.uid", "different"), (0, "live", True), (2, "physical_expiry_confirmed", True),
         (2, "policy.minimum_days", 20), (3, "scenarios.1.name", "Keep FEFO: 127 orders"), (1, "sku", "PART002"),
         (4, "step", "status"), (4, "option", "1"), (4, "facts.as_of", "2026-12-12"), (0, "as_of", "2026-12-12")]


def mutate(args, at, path, value):
    target = args[at]
    keys = path.split(".")
    for k in keys[:-1]:
        target = target[int(k) if k.isdigit() else k]
    target[keys[-1]] = value


class RecordedRunTests(unittest.TestCase):
    def test_both_clean_runs_pass(self):
        for option, run in RUNS.items():
            with self.subTest(option=option):
                check_recorded(TASKS, CONTEXT, PAIRED, OPENED, run)

    def test_every_edited_run_is_refused(self):
        for at, path, value in CASES:
            with self.subTest(at=at, path=path, value=value):
                args = deepcopy([TASKS, CONTEXT, PAIRED, OPENED, RUNS[1]])
                mutate(args, at, path, value)
                with self.assertRaises(BuildRefused):
                    check_recorded(*args)

    def test_option_2_with_the_option_1_note_is_refused(self):
        run = deepcopy(RUNS[2])
        run["issue"]["resolutionNote"] = RUNS[1]["issue"]["resolutionNote"]
        with self.assertRaisesRegex(BuildRefused, "resolution note"):
            check_recorded(TASKS, CONTEXT, PAIRED, OPENED, run)


if __name__ == "__main__":
    unittest.main()
