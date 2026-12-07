"""Audit of the versioned public simulation derived from the Grok draft."""

from copy import deepcopy
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from urllib.request import urlopen

from rushproof.public_case_audit import audit_public_cases
from rushproof.triage import json_sha256
from scripts.replay_public_cases import replay
from scripts.serve_triage import handler_for, read_public_cases


ASSETS = Path(__file__).resolve().parents[1] / "operator"


def payload():
    return json.loads((ASSETS / "public-cases.json").read_text(encoding="utf-8"))


def reseal(data):
    data["evidence_sha256"] = json_sha256({key: value for key, value in data.items() if key != "evidence_sha256"})


def alter_one_negative_control(data):
    row = next(case for case in data["cases"] if case["results"]["expiry_boundary"]["fefo"] > 0)
    row["results"]["expiry_boundary"]["fefo"] -= 1
    data["totals"]["expiry_boundary"]["fefo"] -= 1


class PublicCaseAuditTests(unittest.TestCase):
    def test_bundled_case_totals_reconcile(self):
        data = payload()
        result = audit_public_cases(data)
        self.assertEqual(result["eligible_arrival"], {"fefo": 434, "rushproof": 440, "exact_ceiling": 440})
        self.assertEqual(result["arrives_late"], {"fefo": 30, "rushproof": 30, "exact_ceiling": 30})
        self.assertEqual(data["sample"], {"baskets": 1626, "days": 24, "outlets": 3, "excluded_days": 3})
        self.assertEqual(read_public_cases(ASSETS), (200, data))

    def test_raw_replay_rejects_a_different_dataset_before_needing_a_solver(self):
        with self.assertRaisesRegex(ValueError, "differs from the pinned dataset"):
            replay(b"ReceiptNumber,Date,Outlet,Items,TotalItem\n", payload())

    def test_resealed_changes_fail_semantic_checks(self):
        source = payload()
        for description, mutate in (
            ("claims historical replay", lambda x: x.update(kind="historical_replay")),
            ("wrong denominator", lambda x: x["sample"].update(baskets=1627)),
            ("wrong outlets", lambda x: x["sample"].update(outlets=4)),
            ("duplicate dates", lambda x: x["cases"][1].update(date=x["cases"][0]["date"], outlet=x["cases"][0]["outlet"])),
            ("inconsistent controls", alter_one_negative_control),
            ("above ceiling", lambda x: x["cases"][0]["results"]["eligible_arrival"].update(rushproof=10_000)),
            ("invalid counts", lambda x: x["cases"][0].update(baskets=True)),
            ("relabelled totals", lambda x: x["totals"]["eligible_arrival"].update(fefo=435)),
        ):
            with self.subTest(description=description):
                data = deepcopy(source)
                mutate(data)
                reseal(data)
                with self.assertRaises(ValueError):
                    audit_public_cases(data)

    def test_missing_and_invalid_evidence_do_not_serve_comparison(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            self.assertEqual(read_public_cases(root)[0], 404)
            destination = root / "public-cases.json"
            data = payload()
            data["evidence_sha256"] = "0" * 64
            destination.write_text(json.dumps(data), encoding="utf-8")
            self.assertEqual(read_public_cases(root)[0], 409)
            destination.write_text("{", encoding="utf-8")
            self.assertEqual(read_public_cases(root)[0], 409)

    def test_public_evidence_download_uses_the_audited_filename(self):
        data = payload()
        handler = handler_for({"scenarios": []}, ASSETS)
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
            thread.start()
            try:
                with urlopen(f"http://127.0.0.1:{server.server_port}/api/public-cases", timeout=5) as response:
                    filename = f'holiday-rush-public-cases-{data["evidence_sha256"][:12]}.json'
                    self.assertEqual(response.headers["Content-Disposition"], f'attachment; filename="{filename}"')
                    self.assertEqual(response.headers["Cache-Control"], "no-store")
                    self.assertEqual(json.load(response), data)
            finally:
                server.shutdown()
                thread.join(timeout=2)
