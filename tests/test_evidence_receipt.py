from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from rushproof import baseline
from rushproof.triage import classify_open_orders
from scripts import build_triage_scenarios


class EvidenceFingerprintTests(TestCase):
    def setUp(self):
        data = Path(__file__).parent / "fixtures" / "triage.json"
        self.snapshot = json.loads(data.read_text())

    def report(self, snapshot):
        return classify_open_orders(snapshot, baseline.allocate(snapshot))

    def test_snapshot_fingerprint_is_independent_of_source_metadata(self):
        report = self.report(self.snapshot)
        planning_data = dict(self.snapshot)
        planning_data.pop("source")
        expected = sha256(
            json.dumps(planning_data, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        copy = dict(reversed(list(self.snapshot.items())))
        copy["source"] = {"mode": "fixture", "private_endpoint": "private.example"}
        self.assertEqual(report["snapshot"], {"as_of": "2027-02-01", "sha256": expected})
        self.assertEqual(self.report(copy)["snapshot"], report["snapshot"])

    def test_snapshot_fingerprint_changes_when_eligibility_changes(self):
        changed = deepcopy(self.snapshot)
        changed["lots"][1]["expires_on"] = "2027-02-25"
        self.assertNotEqual(self.report(changed)["snapshot"], self.report(self.snapshot)["snapshot"])

    def test_catalog_passes_fingerprints_and_accepts_older_reports(self):
        report = self.report(self.snapshot)
        with patch.object(
            build_triage_scenarios,
            "CASES",
            (("expiry", "shelf-life-boundary", "bark", "Stock fails the date rule"),),
        ):
            catalog = build_triage_scenarios.build(report)
            old_catalog = build_triage_scenarios.build(
                {key: value for key, value in report.items() if key != "snapshot"}
            )

        case = dict(catalog["scenarios"][0])
        digest = case.pop("sha256")
        expected = sha256(
            json.dumps(case, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        self.assertEqual(digest, expected)
        self.assertEqual(case["certificate"]["order_id"], "shelf-life-boundary")
        self.assertEqual(case["lot_query"]["sku"], "bark")
        self.assertEqual(catalog["snapshot"], report["snapshot"])
        self.assertIsNone(old_catalog["snapshot"])
        self.assertEqual(catalog["scenarios"], old_catalog["scenarios"])
