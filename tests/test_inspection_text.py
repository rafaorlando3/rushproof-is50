"""Portable unittest suite for rushproof.inspection_text.render.

Standard library only. Zero hardcoded personal paths.
"""

from __future__ import annotations

import copy
import json
import os
from pathlib import Path
import unittest

from rushproof.inspection_text import render


def _make_decision(
    *,
    policy: str = "strict",
    portfolio: str = "RushProof",
    protected_count: int = 96,
    first_id: str = "f892a603-ed25-42f0-b2b4-d19d72673083",
    date_str: str = "2026-12-19",
    short: int = 1,
    greedy: tuple[int, int, bool] = (101, 76, False),
    protect: tuple[int, int, bool] = (102, 86, False),
    volume: tuple[int, int, bool] = (113, 79, True),
) -> dict:
    return {
        "policy": policy,
        "portfolio": portfolio,
        "protected_count": protected_count,
        "first_id": first_id,
        "date": date_str,
        "short": short,
        "greedy": {"complete": greedy[0], "kept": greedy[1], "includes_first": greedy[2]},
        "protect": {"complete": protect[0], "kept": protect[1], "includes_first": protect[2]},
        "volume": {"complete": volume[0], "kept": volume[1], "includes_first": volume[2]},
        "delta_complete": protect[0] - volume[0],
        "delta_kept": protect[1] - volume[1],
    }


def _decision_from_receipt(r: dict) -> dict:
    first_id, date_str, short = r["partial"]["first"]
    row = next(item for item in r["rows"] if item[0] == first_id)
    protect_complete = r["protect"]["complete"]
    protect_kept = len(r["protect"]["kept"])
    volume_complete = r["volume"]["complete"]
    volume_kept = len(r["volume"]["kept"])
    return {
        "policy": r["policy"],
        "portfolio": r["portfolio"],
        "protected_count": r["protected_count"],
        "first_id": first_id,
        "date": date_str,
        "short": short,
        "greedy": {
            "complete": r["greedy"]["complete"],
            "kept": len(r["greedy"]["kept"]),
            "includes_first": row[4],
        },
        "protect": {
            "complete": protect_complete,
            "kept": protect_kept,
            "includes_first": row[5],
        },
        "volume": {
            "complete": volume_complete,
            "kept": volume_kept,
            "includes_first": row[6],
        },
        "delta_complete": protect_complete - volume_complete,
        "delta_kept": protect_kept - volume_kept,
    }


class InspectionTextTests(unittest.TestCase):
    def _assert_contract(self, out: str, f: dict) -> None:
        self.assertIsInstance(out, str)
        self.assertTrue(out.isascii(), "Output must be pure ASCII")
        self.assertNotIn("|", out, "Output must not use table syntax")
        words = out.split()
        self.assertLessEqual(len(words), 85, f"Too many words ({len(words)}): {out}")
        for line in out.splitlines():
            self.assertLessEqual(len(line), 72, f"Line exceeds 72 cols ({len(line)}): {line}")

        lower = out.lower()
        self.assertIn("part004", lower)
        self.assertIn("simulation", lower)
        self.assertIn("release not allowed", lower)
        self.assertIn("hypothetical", lower)
        self.assertIn("unconfirmed", lower)
        self.assertIn("more than 21 days" if f["policy"] == "strict" else "at least 21 days", out)
        self.assertIn(f["portfolio"], out)
        self.assertIn(f["first_id"], out)
        self.assertIn(f["date"], out)
        self.assertIn(f"/{f['protected_count']}", out)

    def test_four_real_control_scenarios(self) -> None:
        controls = [
            _make_decision(
                policy="inclusive",
                portfolio="FEFO",
                first_id="c9929157-74a2-4a07-85c2-b34524b5a281",
                date_str="2026-12-20",
                short=1,
                greedy=(114, 76, False),
                protect=(112, 90, False),
                volume=(125, 82, True),
            ),
            _make_decision(
                policy="inclusive",
                portfolio="RushProof",
                first_id="70f9eb4f-19d8-4b8b-9276-5d42c2a2f53f",
                date_str="2026-12-22",
                short=3,
                greedy=(118, 80, False),
                protect=(112, 90, True),
                volume=(125, 83, True),
            ),
            _make_decision(
                policy="strict",
                portfolio="FEFO",
                first_id="86531c91-d0ba-49f6-997e-64e5eeb5ec9e",
                date_str="2026-12-19",
                short=1,
                greedy=(97, 74, False),
                protect=(102, 86, True),
                volume=(108, 82, True),
            ),
            _make_decision(
                policy="strict",
                portfolio="RushProof",
                first_id="f892a603-ed25-42f0-b2b4-d19d72673083",
                date_str="2026-12-19",
                short=1,
                greedy=(101, 76, False),
                protect=(102, 86, False),
                volume=(113, 79, True),
            ),
        ]

        for f in controls:
            snap = copy.deepcopy(f)
            out = render(f)
            self.assertEqual(f, snap, "render must not mutate input")
            self._assert_contract(out, f)

        # Spot-check pluralization and signed deltas
        out_inc_rp = render(controls[1])
        self.assertIn("(3 units short)", out_inc_rp)
        self.assertIn("By date: dropped, 118 orders, 80/96 originals kept.", out_inc_rp)
        self.assertIn("Commitments first: kept, 112 orders, 90/96 originals kept.", out_inc_rp)
        self.assertIn("Volume first: kept, 125 orders, 83/96 originals kept.", out_inc_rp)
        self.assertIn("Commitments vs volume: -13 complete orders, +7 originals kept.", out_inc_rp)

        out_str_rp = render(controls[3])
        self.assertIn("(1 unit short)", out_str_rp)
        self.assertIn("Commitments vs volume: -11 complete orders, +7 originals kept.", out_str_rp)

    def test_all_delta_sign_combinations_without_monotonic_assumption(self) -> None:
        # Test negative, zero, and positive deltas independently (15 combinations)
        for dc in (-5, -1, 0, 1, 4):
            for dk in (-3, 0, 6):
                p_comp = 100 + max(dc, 0)
                v_comp = 100 + max(-dc, 0)
                p_kept = 80 + max(dk, 0)
                v_kept = 80 + max(-dk, 0)
                f = _make_decision(
                    greedy=(95, 75, True),
                    protect=(p_comp, p_kept, True),
                    volume=(v_comp, v_kept, False),
                )
                out = render(f)
                self._assert_contract(out, f)
                dc_str = f"+{dc}" if dc > 0 else str(dc)
                dk_str = f"+{dk}" if dk > 0 else str(dk)
                word = "order" if abs(dc) == 1 else "orders"
                self.assertIn(
                    f"Commitments vs volume: {dc_str} complete {word}, {dk_str} originals kept.",
                    out,
                )

    def test_invalid_inputs_raise_value_error(self) -> None:
        base = _make_decision()
        bad_cases = [
            "not-a-dict",
            {**base, "policy": "loose"},
            {**base, "portfolio": "Other"},
            {**base, "protected_count": True},
            {**base, "protected_count": 0},
            {**base, "first_id": ""},
            {**base, "first_id": "abc-ç-123"},
            {**base, "date": "2026-02-30"},
            {**base, "short": 0},
            {**base, "short": True},
            {**base, "greedy": {**base["greedy"], "includes_first": 1}},
            {**base, "protect": {**base["protect"], "kept": 97}},
            {**base, "volume": {**base["volume"], "complete": 50, "kept": 60}},
            {**base, "delta_complete": 999},
            {**base, "delta_kept": 999},
            {**base, "delta_complete": False},
        ]
        for bad in bad_cases:
            with self.assertRaises(ValueError):
                render(bad)  # type: ignore[arg-type]

    def test_reference_receipts_if_dir_provided(self) -> None:
        env_dir = os.environ.get("IS50_INSPECTION_RECEIPTS_DIR")
        if not env_dir:
            self.skipTest("IS50_INSPECTION_RECEIPTS_DIR not set")
        receipts_dir = Path(env_dir)
        files = sorted(receipts_dir.glob("*.json"))
        self.assertEqual(len(files), 4)
        for path in files:
            r = json.loads(path.read_text(encoding="utf-8"))
            f = _decision_from_receipt(r)
            out = render(f)
            self._assert_contract(out, f)


if __name__ == "__main__":
    unittest.main()
