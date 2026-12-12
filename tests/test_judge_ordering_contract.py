import json
import unittest
from pathlib import Path

from rushproof.triage import json_sha256
from tools.compare_judge_ordering import check_pair


class OrderingContractTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1] / "judge-demo" / "receipts"
        self.snapshot = {"source": "test"}
        self.strict = json.loads((root / "strict.json").read_text(encoding="utf-8"))
        self.inclusive = json.loads((root / "inclusive.json").read_text(encoding="utf-8"))

        for record, days in [(self.strict, 21), (self.inclusive, 20)]:
            digest = json_sha256({"min_shelf_life_days": days})
            record["planning_snapshot_sha256"] = record["simulation"]["snapshot_sha256"] = digest

    def test_pair_preserves_ids_but_changes_lots(self):
        self.assertNotEqual(self.strict["protected_lot_lines_sha256"],
                            self.inclusive["protected_lot_lines_sha256"])
        check_pair(self.snapshot, self.strict, self.inclusive)

    def test_same_policy_twice_or_reversed(self):
        for a, b in [(self.strict, self.strict), (self.inclusive, self.inclusive),
                     (self.inclusive, self.strict)]:
            with self.subTest(first=a["policy"]["id"], second=b["policy"]["id"]):
                with self.assertRaises(ValueError):
                    check_pair(self.snapshot, a, b)

    def test_wrong_rule_even_with_correct_filename(self):
        for key, value in (("id", "strict"), ("accept_day_21", False),
                           ("minimum_days", 22), ("allocator_rule", "wrong")):
            with self.subTest(key=key), self.assertRaises(ValueError):
                other = {**self.inclusive, "policy": {**self.inclusive["policy"], key: value}}
                check_pair(self.snapshot, self.strict, other)

    def test_mixed_sources_or_changed_orders(self):
        for key in ("source_commit", "case_id", "receipt", "protected_order_ids"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                check_pair(self.snapshot, self.strict, {**self.inclusive, key: None})

    def test_duplicates_in_both_receipts_are_not_one_protected_order(self):
        for record in (self.strict, self.inclusive):
            ids = record["protected_order_ids"]
            ids.append(ids[0])
            record["simulation"]["protected_order_ids"] = ids
        with self.assertRaises(ValueError):
            check_pair(self.snapshot, self.strict, self.inclusive)

    def test_receipt_metadata_must_match_the_simulation(self):
        for key, change in [
            ("kind", "another_receipt"),
            ("simulation", {**self.inclusive["simulation"], "order_id": "wrong"}),
            ("planning_snapshot_sha256", self.strict["planning_snapshot_sha256"]),
            ("totals", {**self.inclusive["totals"], "rushproof": -1}),
        ]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                check_pair(self.snapshot, self.strict, {**self.inclusive, key: change})
