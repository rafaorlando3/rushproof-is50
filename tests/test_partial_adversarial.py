# Risco: ganho forjado na estrita de 21 dias, atraso ou falta como chegada,
# adiamento sem autorização, ou simulação vendida como entrega pontual.
# Limite de prova: contrato de plan() no dataset público de IS50_DATASET.
# Sem dados pessoais, sem IDs fixos e sem colocação oficial. 21 dias civis
# = 2026-12-14 a 2027-01-04. Não afirma execução nem observa o armazém.
import os
import unittest
from pathlib import Path
from rushproof.partial_frontier import plan


def _plan(units, policy, expiry, available="2026-12-14", allow_deferral=False):
    ds = Path(os.environ["IS50_DATASET"])
    return plan(ds, units=units, policy=policy, expiry=expiry, available=available, allow_deferral=allow_deferral)


class PartialFrontierAdversarial(unittest.TestCase):
    def _shape(self, got):
        need = (
            "simulation", "orders", "original_kept", "added", "deferred",
            "baskets", "cents", "frozen_without", "replay_without", "exposed",
        )
        self.assertTrue(set(need) <= set(got))
        self.assertIs(got["simulation"], True)
        self.assertFalse({"on_time", "entrega_pontual", "pontual"} & set(got))
        for key in ("orders", "original_kept", "frozen_without", "replay_without"):
            self.assertIsInstance(got[key], int)
            self.assertNotIsInstance(got[key], bool)
        for key in ("added", "deferred", "exposed"):
            self.assertEqual(got[key], sorted(set(got[key])))
        self.assertFalse(set(got["added"]) & set(got["deferred"]))

    def test_rejects_invalid_inputs(self):
        # Risco: bool como unidade, ou data ambígua, escolhe outro lote.
        ghost = Path("synthetic-invalid-no-personal-data")
        rows = (
            (True, "strict", "2027-01-05", "2026-12-14"), (False, "inclusive", "2027-01-05", "2026-12-14"),
            (-1, "strict", "2027-01-05", "2026-12-14"), (8, "strict", "2027-01-05", "2026-12-14"),
            (1.5, "strict", "2027-01-05", "2026-12-14"), ("6", "strict", "2027-01-05", "2026-12-14"),
            (1, "loose", "2027-01-05", "2026-12-14"), (1, "strict", "04/01/2026", "2026-12-14"),
            (1, "strict", "2026-13-01", "2026-12-14"), (1, "strict", "2027-01-05", "16-12-2026"),
        )
        for units, policy, expiry, available in rows:
            with self.assertRaises(ValueError):
                plan(ghost, units=units, policy=policy, expiry=expiry, available=available)
        with self.assertRaises(ValueError):
            plan("not-a-path", units=0, policy="inclusive", expiry="2027-01-05")

    @unittest.skipUnless(os.environ.get("IS50_DATASET"), "requires the pinned public dataset")
    def test_policy_shortage_and_delay(self):
        # Risco: estrita em 04/01 ou chegada 16/12 com validade 05/01 contam ganho.
        # Com zero unidades simuladas não há destinatários expostos.
        base = None
        for n in (0, 1, 7):
            got = _plan(n, "inclusive", "2027-01-04")
            self._shape(got)
            if n == 0:
                base = got
                self.assertEqual(got["frozen_without"], got["replay_without"])
                naked = plan(Path(os.environ["IS50_DATASET"]), units=0, policy="inclusive", expiry="2027-01-04")
                self.assertEqual(naked, got)
            self.assertEqual(got["orders"], base["orders"] + n)
            self.assertEqual((len(got["added"]), got["deferred"], got["original_kept"]), (n, [], base["original_kept"]))
            self.assertEqual(len(got["exposed"]) > 0, n > 0)
            self.assertLessEqual(got["orders"], 82 + n)
            self.assertEqual(got["frozen_without"], got["orders"] - len(got["exposed"]))
            self.assertEqual(got["replay_without"], base["orders"])
        fields = (
            "orders", "original_kept", "added", "deferred", "exposed",
            "baskets", "cents", "frozen_without", "replay_without",
        )
        blocked = (
            dict(units=6, policy="strict", expiry="2027-01-04"),
            dict(units=6, policy="inclusive", expiry="2027-01-05", available="2026-12-16"),
            dict(units=6, policy="strict", expiry="2027-01-05", available="2026-12-16"),
        )
        for kw in blocked:
            got, zero = _plan(**kw), _plan(**{**kw, "units": 0})
            self._shape(got)
            self.assertTrue(all(got[k] == zero[k] for k in fields))
            self.assertEqual(zero["added"], [])
            self.assertEqual(zero["frozen_without"], zero["replay_without"])

    @unittest.skipUnless(os.environ.get("IS50_DATASET"), "requires the pinned public dataset")
    def test_deferral_needs_explicit_authorization(self):
        # Risco: adiar sem pedido ou ultrapassar 82+n+3. Seis unidades em 14/12
        # com validade 05/01 conservam os mesmos 81 originais; o teto é 91.
        off = _plan(6, "inclusive", "2027-01-05")
        on = _plan(6, "inclusive", "2027-01-05", allow_deferral=True)
        mid = _plan(5, "inclusive", "2027-01-05", allow_deferral=True)
        zero = _plan(0, "inclusive", "2027-01-05")
        for got in (off, on, mid):
            self._shape(got)
        self.assertEqual((off["orders"] - zero["orders"], len(off["added"]), off["deferred"]), (6, 6, []))
        self.assertLessEqual(off["orders"], 82 + 6)
        self.assertEqual((len(on["deferred"]), on["original_kept"], mid["original_kept"]), (1, 81, 81))
        self.assertEqual(mid["deferred"], on["deferred"])
        self.assertEqual((on["orders"], mid["orders"]), (91, 90))
        self.assertFalse(set(on["deferred"]) & set(on["added"]))
        self.assertEqual(_plan(6, "inclusive", "2027-01-05", allow_deferral=False), off)
        self.assertEqual(_plan(6, "inclusive", "2027-01-05", allow_deferral=True), on)

    @unittest.skipUnless(os.environ.get("IS50_DATASET"), "requires the pinned public dataset")
    def test_logical_adulteration(self):
        # Risco: colar a mesma contagem nos dois ramos esconde a estrita sem ganho.
        z_s, strict = _plan(0, "strict", "2027-01-04"), _plan(6, "strict", "2027-01-04")
        z_i, wide = _plan(0, "inclusive", "2027-01-04"), _plan(6, "inclusive", "2027-01-04")
        def check_counts(a, b):
            self.assertEqual((a["orders"] - z_s["orders"], b["orders"] - z_i["orders"]), (0, 6))

        check_counts(strict, wide)
        with self.assertRaises(AssertionError):
            check_counts({**strict, "orders": wide["orders"]}, wide)
        self.assertIs(strict["simulation"], True)
        self.assertIs(wide["simulation"], True)
        self.assertEqual((strict["orders"] - z_s["orders"], strict["added"], strict["exposed"], strict["deferred"]), (0, [], [], []))
        self.assertEqual((wide["orders"] - z_i["orders"], len(wide["added"]), wide["deferred"]), (6, 6, []))
        self.assertLessEqual(wide["orders"], 82 + 6)
        self.assertEqual(strict, _plan(6, "strict", "2027-01-04"))


if __name__ == "__main__":
    unittest.main()
