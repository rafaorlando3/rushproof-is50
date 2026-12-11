"""Release cross-evidence for the judge expiry study.

Compares judge-demo/case.json, expiry.json and receipts/expiry-evidence.json.
Visible scenario dates are a hypothesis. Physical expiry stays unconfirmed.
Scenario order counts are not the protected-order set.
"""

from __future__ import annotations

import hashlib
import json
import unittest
from datetime import date
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CASE_PATH = ROOT / "judge-demo" / "case.json"
EXPIRY_PATH = CASE_PATH.with_name("expiry.json")
RECEIPT_PATH = CASE_PATH.parent / "receipts" / "expiry-evidence.json"

SCENARIO_KEYS = (
    "expiry",
    "orders",
    "improved",
    "peak",
    "risk_delta_at_horizon",
    "difference_vs_jan13",
)


def _load(path: Path) -> dict:
    with path.open(encoding="utf-8") as handle:
        payload = json.load(handle)
    if not isinstance(payload, dict):
        raise AssertionError("%s must be a JSON object" % path)
    return payload


def _parse_date(value: object, label: str) -> date:
    if not isinstance(value, str):
        raise AssertionError("%s is not a date string: %r" % (label, value))
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise AssertionError("%s is not an ISO date: %r" % (label, value)) from exc


class JudgeExpiryCrossEvidenceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.case = _load(CASE_PATH)
        cls.expiry = _load(EXPIRY_PATH)
        cls.proof = _load(RECEIPT_PATH)

    def test_snapshot_and_commit_agree(self) -> None:
        snapshot = self.case["snapshot_sha256"]
        commit = self.case["source_commit"]
        self.assertEqual(snapshot, self.proof["source"]["planning_sha256"])
        self.assertEqual(commit, self.proof["source"]["code"])
        self.assertEqual(len(snapshot), 64)
        self.assertEqual(len(commit), 40)
        int(snapshot, 16)
        int(commit, 16)

    def test_protected_orders_match_the_cutoff_study(self) -> None:
        protected = self.case["protected_count"]
        self.assertEqual(protected, self.proof["rules"]["protected_orders"])
        self.assertIs(type(protected), int)
        self.assertGreater(protected, 0)

    def test_sku_eta_and_quantity_agree(self) -> None:
        receipt = self.case["receipt"]
        self.assertEqual(receipt["sku"], self.expiry["sku"])
        self.assertIsInstance(receipt["sku"], str)
        self.assertNotEqual(receipt["sku"], "")
        self.assertEqual(receipt["quantity"], self.expiry["announced_units"])
        self.assertIsInstance(receipt["quantity"], int)
        self.assertGreater(receipt["quantity"], 0)
        self.assertEqual(receipt["available_on"], self.expiry["eta"])

    def test_three_visible_results_and_receipt_compare_by_date(self) -> None:
        receipt = self.case["receipt"]
        scenarios = self.expiry["scenarios"]
        available_on = _parse_date(receipt["available_on"], "receipt.available_on")
        self.assertEqual(
            available_on,
            _parse_date(self.expiry["eta"], "expiry.eta"),
        )
        receipt_expiry = _parse_date(receipt["expires_on"], "receipt.expires_on")

        recorded_scenarios = self.proof["scenarios"]
        self.assertEqual(len(scenarios), 3)
        self.assertEqual(len(recorded_scenarios), len(scenarios))
        by_date = {row["expiry"]: row for row in recorded_scenarios}
        self.assertEqual(len(by_date), len(recorded_scenarios))

        seen = set()
        for row in scenarios:
            with self.subTest(expiry=row["expiry"]):
                when = _parse_date(row["expiry"], "scenario expiry")
                self.assertLess(available_on, when)
                self.assertNotIn(when, seen)
                seen.add(when)
                self.assertEqual({key: row[key] for key in SCENARIO_KEYS},
                                 {key: by_date[row["expiry"]][key] for key in SCENARIO_KEYS})

        self.assertEqual(max(seen), receipt_expiry)
        anchor = by_date[receipt["expires_on"]]["orders"]
        for row in scenarios:
            self.assertEqual(anchor - row["orders"], row["difference_vs_jan13"])

        self.assertIs(self.proof["source"]["physical_expiry_confirmed"], False)
        self.assertEqual(self.expiry["status"], "unverified")

    def test_expiry_json_sha256_matches_receipt(self) -> None:
        digest = hashlib.sha256(EXPIRY_PATH.read_bytes()).hexdigest()
        recorded = self.proof["expiry_json_sha256"]
        self.assertIsInstance(recorded, str)
        self.assertEqual(len(recorded), 64)
        int(recorded, 16)
        self.assertEqual(digest, recorded)


if __name__ == "__main__":
    unittest.main()
