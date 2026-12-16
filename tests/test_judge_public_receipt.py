"""Public judge demo data: case.json and the strict and inclusive receipts.

The pure checks run everywhere. The end-to-end build needs the verified planning snapshot and the receipt
context; point IS50_JUDGE_SNAPSHOT and IS50_JUDGE_CONTEXT at them or the test is skipped with that reason.
"""

from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
import io
import json
import os
from pathlib import Path
import tempfile
import unittest

from rushproof.triage import json_sha256
from scripts import build_judge_public_demo as demo


SNAPSHOT = os.environ.get("IS50_JUDGE_SNAPSHOT")
CONTEXT = os.environ.get("IS50_JUDGE_CONTEXT")


def fake_pair():
    """A minimal case.json with receipts that satisfy check(); tests then break one thing at a time."""
    lot = {"id": "hypothetical:x", "sku": "PART001", "quantity": 117, "available_on": "2026-12-11",
           "expires_on": "2027-01-13"}
    receipts, entries = {}, []
    for policy_id, after, fefo, only, fefo_rows in (
        ("strict", (3, 10), (2, 12), [{"id": "c", "ship_by": "2026-12-20"}], []),
        ("inclusive", (3, 15), (3, 10), [{"id": "d", "ship_by": "2026-12-22"}], [{"id": "e", "ship_by": "2026-12-17"}]),
    ):
        simulation = {"after": {"complete_orders": after[0], "remaining_at_risk": after[1]},
                      "same_input_fefo": {"complete_orders": fefo[0], "remaining_at_risk": fefo[1]},
                      "covered_by_candidate_only": [row["id"] for row in only],
                      "covered_by_same_input_fefo_only": [row["id"] for row in fefo_rows]}
        receipt = {"source_commit": demo.SOURCE_COMMIT, "snapshot_sha256": "s", "receipt": lot,
                   "protected_order_ids": ["a", "b"], "simulation": simulation,
                   "totals": {"rushproof": after[0], "fefo": fefo[0], "risk_delta": after[1] - fefo[1]}}
        inclusive = policy_id == "inclusive"
        rule = {"id": policy_id, "minimum_days": 21, "accept_day_21": inclusive}
        receipt["policy"] = {**rule, "allocator_rule": f"expires_on > ship_by + {20 if inclusive else 21} days"}
        receipt["receipt_sha256"] = json_sha256(receipt)
        receipts[policy_id] = receipt
        entries.append({**rule, "rushproof": after[0], "fefo": fefo[0], "risk_delta": after[1] - fefo[1],
                        "rushproof_only": only, "fefo_only": fefo_rows, "receipt_url": f"receipts/{policy_id}.json",
                        "receipt_sha256": receipt["receipt_sha256"]})
    case = {"case_id": "x", "source_commit": demo.SOURCE_COMMIT, "snapshot_sha256": "s", "protected_count": 2,
            "policies": entries}
    return case, receipts


def reseal(receipt):
    receipt["receipt_sha256"] = json_sha256({k: v for k, v in receipt.items() if k != "receipt_sha256"})


class PureTests(unittest.TestCase):
    def test_case_cannot_swap_policy_ids(self):
        case, receipts = fake_pair()
        case["policies"][0]["id"] = "inclusive"
        with self.assertRaisesRegex(ValueError, "strict: inconsistent shelf-life policy in case"):
            demo.check(case, receipts)

    def test_rule_must_agree_even_with_recomputed_digest(self):
        for i, name in enumerate(("strict", "inclusive")):
            for key, value in (("minimum_days", 20), ("minimum_days", 21.0),
                               ("accept_day_21", not bool(i)), ("accept_day_21", i)):
                for target in ("case", "receipt"):
                    with self.subTest(name=name, key=key, value=value, target=target):
                        case, receipts = fake_pair()
                        entry, receipt = case["policies"][i], receipts[name]
                        (entry if target == "case" else receipt["policy"])[key] = value
                        reseal(receipt)
                        entry["receipt_sha256"] = receipt["receipt_sha256"]
                        with self.assertRaises(ValueError):
                            demo.check(case, receipts)
            for key in ("allocator_rule", "id"):
                with self.subTest(name=name, key=key):
                    case, receipts = fake_pair()
                    receipt = receipts[name]
                    receipt["policy"][key] = "wrong"
                    reseal(receipt)
                    case["policies"][i]["receipt_sha256"] = receipt["receipt_sha256"]
                    with self.assertRaises(ValueError):
                        demo.check(case, receipts)

    def test_exclusive_orders_start_with_the_earliest_promise(self):
        ship_by = {"b": "2026-12-19", "a": "2026-12-19", "c": "2026-12-17"}
        self.assertEqual(demo.promises({"a", "b", "c"}, ship_by),
                         [{"id": "c", "ship_by": "2026-12-17"}, {"id": "a", "ship_by": "2026-12-19"},
                          {"id": "b", "ship_by": "2026-12-19"}])

    def test_earlier_fefo_only_counts_promises_before_the_first_rushproof_only_order(self):
        fefo = [{"ship_by": "2026-12-17"}, {"ship_by": "2026-12-20"}, {"ship_by": "2026-12-21"}]
        self.assertEqual(demo.earlier_fefo_only(fefo, [{"ship_by": "2026-12-20"}]), 1)
        self.assertEqual(demo.earlier_fefo_only(fefo, []), 3)
        self.assertEqual(demo.earlier_fefo_only([], [{"ship_by": "2026-12-20"}]), 0)

    def test_consistent_pair_passes(self):
        self.assertTrue(demo.check(*fake_pair()))

    def test_every_tampering_is_rejected_with_its_reason(self):
        def total(case, receipts):
            case["policies"][0]["rushproof"] += 1

        def receipt_total(case, receipts):
            receipts["strict"]["totals"]["fefo"] += 1
            reseal(receipts["strict"])
            case["policies"][0]["receipt_sha256"] = receipts["strict"]["receipt_sha256"]

        def unsealed(case, receipts):
            receipts["inclusive"]["simulation"]["after"]["complete_orders"] = 4

        def unsorted(case, receipts):
            rows = case["policies"][1]
            rows["fefo_only"] = [{"id": "f", "ship_by": "2026-12-19"}, {"id": "e", "ship_by": "2026-12-17"}]
            receipts["inclusive"]["simulation"]["covered_by_same_input_fefo_only"] = ["f", "e"]
            rows["rushproof_only"] = rows["rushproof_only"] + [{"id": "g", "ship_by": "2026-12-23"}]
            receipts["inclusive"]["simulation"]["covered_by_candidate_only"] = ["d", "g"]
            reseal(receipts["inclusive"])
            rows["receipt_sha256"] = receipts["inclusive"]["receipt_sha256"]

        def other_receipt(case, receipts):
            receipts["inclusive"]["receipt"] = {**receipts["inclusive"]["receipt"], "quantity": 58}
            reseal(receipts["inclusive"])
            case["policies"][1]["receipt_sha256"] = receipts["inclusive"]["receipt_sha256"]

        def other_protected(case, receipts):
            receipts["inclusive"]["protected_order_ids"] = ["a"]
            reseal(receipts["inclusive"])
            case["policies"][1]["receipt_sha256"] = receipts["inclusive"]["receipt_sha256"]

        def escaping_path(case, receipts):
            case["policies"][0]["receipt_url"] = "../strict.json"

        def unreconciled(case, receipts):
            case["policies"][0]["rushproof_only"] = []
            receipts["strict"]["simulation"]["covered_by_candidate_only"] = []
            reseal(receipts["strict"])
            case["policies"][0]["receipt_sha256"] = receipts["strict"]["receipt_sha256"]

        for change, reason in (
            (total, "rushproof differs"), (receipt_total, "fefo differs"), (unsealed, "fingerprint"),
            (unsorted, "earliest promise"), (other_receipt, "same hypothetical receipt"),
            (other_protected, "same order IDs"), (escaping_path, "receipt path"), (unreconciled, "do not reconcile"),
        ):
            with self.subTest(change=change.__name__):
                case, receipts = fake_pair()
                change(case, receipts)
                with self.assertRaisesRegex(ValueError, reason):
                    demo.check(case, receipts)

    def test_read_refuses_receipt_paths_outside_the_folder(self):
        with tempfile.TemporaryDirectory() as folder:
            case, _ = fake_pair()
            case["policies"][0]["receipt_url"] = "../outside.json"
            Path(folder, "case.json").write_text(json.dumps(case))
            with self.assertRaisesRegex(ValueError, "escapes"):
                demo.read(folder)

    def test_missing_inputs_fail_with_a_reason(self):
        error = io.StringIO()
        with redirect_stderr(error):
            code = demo.main(["--snapshot", "/nonexistent/snapshot.json", "--context", "/nonexistent/context.json",
                              "--output", "/nonexistent/out"])
        self.assertEqual(code, 1)
        self.assertIn("Judge demo data not built", error.getvalue())


@unittest.skipUnless(SNAPSHOT and CONTEXT, "set IS50_JUDGE_SNAPSHOT and IS50_JUDGE_CONTEXT to the verified inputs")
class VerifiedSnapshotTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.snapshot = json.loads(Path(SNAPSHOT).read_text())
        cls.case, cls.receipts = demo.build(cls.snapshot, demo.load_context(CONTEXT, demo.CASE_PREFIX))

    def test_identity_receipt_and_protected_orders_are_shared(self):
        self.assertEqual(self.case["snapshot_sha256"], "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734")
        self.assertEqual(self.case["source_commit"], "9634c7482c5ac00b9d0f0780a84ae0042c3c28a4")
        self.assertEqual(self.case["receipt"], {"sku": "PART001", "quantity": 117, "available_on": "2026-12-11",
                                                "expires_on": "2027-01-13"})
        self.assertEqual(self.case["protected_count"], 96)
        strict, inclusive = self.receipts["strict"], self.receipts["inclusive"]
        self.assertEqual(strict["protected_order_ids"], inclusive["protected_order_ids"])
        self.assertNotEqual(strict["protected_lot_lines_sha256"], inclusive["protected_lot_lines_sha256"],
                            "the lot lines kept for the same 96 orders change with the rule")
        self.assertTrue(demo.check(self.case, self.receipts))

    def test_published_totals_and_promises_per_policy(self):
        strict, inclusive = self.case["policies"]
        self.assertEqual((strict["rushproof"], strict["fefo"], strict["risk_delta"]), (131, 126, -22))
        self.assertEqual((len(strict["rushproof_only"]), len(strict["fefo_only"]), strict["earlier_fefo_only"]), (10, 5, 5))
        self.assertEqual([row["ship_by"] for row in strict["fefo_only"]],
                         ["2026-12-17", "2026-12-18", "2026-12-18", "2026-12-19", "2026-12-19"])
        self.assertEqual(strict["rushproof_only"][0]["ship_by"], "2026-12-20")
        self.assertEqual((inclusive["rushproof"], inclusive["fefo"], inclusive["risk_delta"]), (144, 144, 5))
        self.assertEqual((len(inclusive["rushproof_only"]), len(inclusive["fefo_only"])), (8, 8))
        self.assertEqual(inclusive["earlier_fefo_only"], 8, "a tie in volume still trades earlier promises")
        self.assertFalse(strict["accept_day_21"])
        self.assertTrue(inclusive["accept_day_21"])

    def test_written_files_verify_and_a_tampered_file_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            args = ["--snapshot", SNAPSHOT, "--context", CONTEXT, "--output", folder]
            with redirect_stdout(io.StringIO()):
                self.assertEqual(demo.main(args), 0)
                self.assertEqual(demo.main(args + ["--verify"]), 0)
            self.assertEqual(sorted(p.name for p in Path(folder, "receipts").iterdir()), ["inclusive.json", "strict.json"])
            case = json.loads(Path(folder, "case.json").read_text())
            changed = deepcopy(case)
            changed["policies"][0]["rushproof"] = 132
            Path(folder, "case.json").write_text(json.dumps(changed))
            with redirect_stderr(io.StringIO()) as error:
                self.assertEqual(demo.main(args + ["--verify"]), 1)
            self.assertIn("rushproof differs", error.getvalue())


if __name__ == "__main__":
    unittest.main()
