"""Aceite da demo pública Holiday Rush, só leitura.

O gerador entrega case.json e receipts/{strict,inclusive}.json sob
IS50_PUBLIC_DEMO_ROOT. Sem essa variável o módulo faz skip explícito.

Primeiro minuto no navegador, no mesmo diretório do pacote: abrir index.html
por um servidor estático local, sem login. Confirmar o aviso de
simulação, PART001 com 117 unidades, disponível em 2026-12-11 e validade em
2027-01-13, a política estrita 131 contra 126 e a inclusiva 144 contra 144, e
abrir os dois links relativos de recibo. Os números da página têm de coincidir
com o JSON. Este módulo não abre navegador e não grava no pacote.
"""

import json
import os
import unittest
from datetime import date
from pathlib import Path


ROOT_ENV = "IS50_PUBLIC_DEMO_ROOT"
SOURCE_COMMIT = "9634c7482c5ac00b9d0f0780a84ae0042c3c28a4"
SNAPSHOT_SHA256 = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734"
PROTECTED_COUNT = 96
RECEIPT_FIELDS = ("sku", "quantity", "available_on", "expires_on")
EXPECTED_RECEIPT = {
    "sku": "PART001",
    "quantity": 117,
    "available_on": "2026-12-11",
    "expires_on": "2027-01-13",
}
# risk_delta é RushProof menos o risco do FEFO no mesmo recibo.
POLICIES = {
    "strict": {
        "minimum_days": 21,
        "accept_day_21": False,
        "rushproof": 131,
        "fefo": 126,
        "risk_delta": -22,
        "rushproof_only": 10,
        "fefo_only": 5,
        "receipt_url": "receipts/strict.json",
        "fefo_ship_from": date(2026, 12, 17),
        "fefo_ship_to": date(2026, 12, 19),
    },
    "inclusive": {
        "minimum_days": 21,
        "accept_day_21": True,
        "rushproof": 144,
        "fefo": 144,
        "risk_delta": 5,
        "rushproof_only": 8,
        "fefo_only": 8,
        "receipt_url": "receipts/inclusive.json",
        "fefo_ship_from": None,
        "fefo_ship_to": None,
    },
}


def is_safe_relative(url):
    """Caminho relativo do pacote, sem esquema, raiz ou componente '..'."""
    if not isinstance(url, str) or url == "" or url.startswith(("/", "\\")):
        return False
    if "\\" in url or ":" in url or url.startswith("~"):
        return False
    parts = url.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return False
    return not Path(url).is_absolute()


def receipt_view(payload):
    """Objeto do contrato. Um recibo pode repetir o envelope com a chave receipt."""
    if isinstance(payload, dict) and isinstance(payload.get("receipt"), dict):
        return payload["receipt"]
    return payload


class TestReceiptPathRules(unittest.TestCase):
    def test_rejects_absolute_and_escape(self):
        rejected = (
            "/etc/passwd",
            "receipts/../../etc/passwd",
            "../receipts/strict.json",
            "receipts/../strict.json",
            "receipts//strict.json",
            "receipts\\strict.json",
            "C:/receipts/strict.json",
            "https://example.test/receipts/strict.json",
            "~/receipts/strict.json",
            "",
        )
        for url in rejected:
            self.assertFalse(is_safe_relative(url), url)

    def test_accepts_contract_receipt_names(self):
        self.assertTrue(is_safe_relative("receipts/strict.json"))
        self.assertTrue(is_safe_relative("receipts/inclusive.json"))


class TestJudgePublicDemo(unittest.TestCase):
    def setUp(self):
        raw = os.environ.get(ROOT_ENV)
        if raw is None or raw.strip() == "":
            self.skipTest(
                "%s não informado; o pacote público não é exigido neste ambiente"
                % ROOT_ENV
            )
        self.root = Path(raw)
        case_path = self.root / "case.json"
        self.assertTrue(case_path.is_file(), "case.json ausente em %s" % self.root)
        self.case = json.loads(case_path.read_text(encoding="utf-8"))

    def test_same_commit_snapshot_receipt_and_protection(self):
        self.assertEqual(self.case["source_commit"], SOURCE_COMMIT)
        self.assertEqual(self.case["snapshot_sha256"], SNAPSHOT_SHA256)
        self.assertEqual(self.case["protected_count"], PROTECTED_COUNT)
        receipt = self.case["receipt"]
        for field in RECEIPT_FIELDS:
            self.assertEqual(receipt[field], EXPECTED_RECEIPT[field], field)
        self.assertIsInstance(self.case["case_id"], str)
        self.assertTrue(self.case["case_id"])

    def test_two_regimes_counts_direction_and_promises(self):
        policies = {item["id"]: item for item in self.case["policies"]}
        self.assertEqual(set(policies), set(POLICIES))
        for policy_id, expected in POLICIES.items():
            policy = policies[policy_id]
            self.assertEqual(policy["minimum_days"], expected["minimum_days"])
            self.assertIs(policy["accept_day_21"], expected["accept_day_21"])
            self.assertEqual(policy["rushproof"], expected["rushproof"])
            self.assertEqual(policy["fefo"], expected["fefo"])
            self.assertEqual(policy["risk_delta"], expected["risk_delta"])
            self.assertEqual(policy["receipt_url"], expected["receipt_url"])
            if expected["rushproof"] == expected["fefo"]:
                self.assertGreater(policy["risk_delta"], 0)
            else:
                self.assertGreater(policy["rushproof"], policy["fefo"])
                self.assertLess(policy["risk_delta"], 0)
            rush = self._promises(policy["rushproof_only"], expected["rushproof_only"])
            fefo = self._promises(
                policy["fefo_only"],
                expected["fefo_only"],
                expected["fefo_ship_from"],
                expected["fefo_ship_to"],
            )
            self.assertTrue(rush.isdisjoint(fefo))

    def test_receipt_files_exist_and_match_contract_fields(self):
        case_receipt = self.case["receipt"]
        seen = set()
        for policy in self.case["policies"]:
            url = policy["receipt_url"]
            self.assertIn(url, {item["receipt_url"] for item in POLICIES.values()})
            path = self._resolve_receipt(url)
            payload = json.loads(path.read_text(encoding="utf-8"))
            view = receipt_view(payload)
            self.assertIsInstance(view, dict)
            for field in RECEIPT_FIELDS:
                self.assertEqual(view[field], case_receipt[field], field)
                self.assertEqual(view[field], EXPECTED_RECEIPT[field], field)
            seen.add(url)
        self.assertEqual(seen, {item["receipt_url"] for item in POLICIES.values()})

    def _promises(self, rows, count, first=None, last=None):
        self.assertIsInstance(rows, list)
        self.assertEqual(len(rows), count)
        identities = set()
        for row in rows:
            self.assertIsInstance(row, dict)
            order_id = row["id"]
            self.assertIsInstance(order_id, str)
            self.assertTrue(order_id)
            self.assertNotIn(order_id, identities)
            identities.add(order_id)
            promised = date.fromisoformat(row["ship_by"])
            if first is not None:
                self.assertGreaterEqual(promised, first)
                self.assertLessEqual(promised, last)
        return identities

    def _resolve_receipt(self, url):
        self.assertTrue(is_safe_relative(url), url)
        path = (self.root / url).resolve()
        path.relative_to(self.root.resolve())
        self.assertTrue(path.is_file(), url)
        return path


if __name__ == "__main__":
    unittest.main()
