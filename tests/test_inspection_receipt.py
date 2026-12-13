"""Portable unittest suite for rushproof.inspection_receipt.

Standard library only. Zero hardcoded personal paths.
"""

from __future__ import annotations

import copy
import json
import unittest

from rushproof.inspection_receipt import (
    EXPECTED_PROTECTED_COUNT,
    RECEIPT_KEYS,
    SCHEMA_VERSION,
    build,
    verify,
)


def _make_synthetic_case(
    *,
    policy: str = "strict",
    portfolio: str = "RushProof",
    with_shortage: bool = True,
) -> dict:
    rows = []
    protected = []
    for i in range(EXPECTED_PROTECTED_COUNT):
        oid = f"ord-p-{i:03d}"
        protected.append(oid)
        day = f"2026-12-{11 + (i % 10):02d}"
        demand = 2 if i >= 80 else 0
        missing = 1 if (with_shortage and i >= 90) else 0
        kept_greedy = not (with_shortage and i >= 90)
        rows.append([oid, day, demand, missing, kept_greedy])

    extra_ids = []
    for j in range(10):
        oid = f"ord-x-{j:03d}"
        extra_ids.append(oid)
        day = f"2026-12-{15 + (j % 5):02d}"
        demand = 3
        missing = 2 if (with_shortage and j >= 6) else 0
        kept_greedy = not (with_shortage and j >= 6)
        rows.append([oid, day, demand, missing, kept_greedy])

    rows.sort(key=lambda r: (r[1], r[0]))
    protect_ids = protected[:94] + extra_ids[:4] if with_shortage else protected + extra_ids
    volume_ids = protected[:92] + extra_ids[:8] if with_shortage else protected + extra_ids

    return {
        "policy": policy,
        "portfolio": portfolio,
        "lot": {
            "id": "lot-held-001",
            "sku": "PART004",
            "quantity": 60,
            "available_on": "2026-12-11",
            "expires_on": "2027-01-24",
        },
        "receipt": {
            "id": "hypothetical:receipt-001",
            "sku": "PART001",
            "quantity": 117,
            "available_on": "2026-12-11",
            "expires_on": "2027-01-13",
        },
        "rows": rows,
        "protected": protected,
        "protect": protect_ids,
        "volume": volume_ids,
    }


class InspectionReceiptTests(unittest.TestCase):
    def test_build_and_verify_roundtrip_without_mutating_input(self) -> None:
        x = _make_synthetic_case(policy="strict", portfolio="RushProof", with_shortage=True)
        snapshot = copy.deepcopy(x)

        receipt = build(x)
        self.assertEqual(x, snapshot)
        self.assertEqual(tuple(receipt.keys()), RECEIPT_KEYS)
        self.assertEqual(receipt["schema"], SCHEMA_VERSION)
        self.assertIs(receipt["simulation"], True)
        self.assertIs(receipt["release_allowed"], False)
        self.assertIs(receipt["physical_expiry_confirmed"], False)
        self.assertEqual(receipt["protected_count"], EXPECTED_PROTECTED_COUNT)
        self.assertEqual(receipt["initial"], len(x["rows"]))
        self.assertEqual(len(receipt["rows"]), len(x["rows"]))
        self.assertTrue(all(len(r) == 7 for r in receipt["rows"]))

        self.assertTrue(verify(x, receipt))
        roundtripped = json.loads(json.dumps(receipt, allow_nan=False))
        self.assertTrue(verify(x, roundtripped))

    def test_zero_shortage_sets_partial_first_to_none(self) -> None:
        x = _make_synthetic_case(policy="inclusive", portfolio="FEFO", with_shortage=False)
        receipt = build(x)
        self.assertIsNone(receipt["partial"]["first"])
        self.assertEqual(receipt["partial"]["units"], 0)
        self.assertEqual(receipt["partial"]["orders"], 0)
        self.assertTrue(verify(x, receipt))

    def test_rejects_id_swap_with_identical_counts(self) -> None:
        x = _make_synthetic_case(with_shortage=True)
        good = build(x)

        # 1. Swap one ID between kept and displaced in protect (counts unchanged)
        swapped_plan = copy.deepcopy(good)
        kept_id = swapped_plan["protect"]["kept"][0]
        disp_id = swapped_plan["protect"]["displaced"][0]
        swapped_plan["protect"]["kept"] = sorted(
            [oid for oid in swapped_plan["protect"]["kept"] if oid != kept_id] + [disp_id]
        )
        swapped_plan["protect"]["displaced"] = sorted(
            [oid for oid in swapped_plan["protect"]["displaced"] if oid != disp_id] + [kept_id]
        )
        self.assertEqual(len(swapped_plan["protect"]["kept"]), len(good["protect"]["kept"]))
        self.assertEqual(
            len(swapped_plan["protect"]["displaced"]), len(good["protect"]["displaced"])
        )
        self.assertFalse(verify(x, swapped_plan))

        # 2. Flip in_protect booleans on two rows (complete count unchanged)
        flipped_rows = copy.deepcopy(good)
        idx_true = next(i for i, r in enumerate(flipped_rows["rows"]) if r[5] is True)
        idx_false = next(i for i, r in enumerate(flipped_rows["rows"]) if r[5] is False)
        flipped_rows["rows"][idx_true][5] = False
        flipped_rows["rows"][idx_false][5] = True
        self.assertFalse(verify(x, flipped_rows))

        # 3. Swap two row IDs in place
        swapped_ids = copy.deepcopy(good)
        swapped_ids["rows"][0][0], swapped_ids["rows"][1][0] = (
            swapped_ids["rows"][1][0],
            swapped_ids["rows"][0][0],
        )
        self.assertFalse(verify(x, swapped_ids))

    def test_rejects_bool_int_confusion_and_wrong_types(self) -> None:
        x = _make_synthetic_case(with_shortage=True)
        good = build(x)

        mutations = [
            lambda r: r.__setitem__("simulation", 1),
            lambda r: r.__setitem__("release_allowed", 0),
            lambda r: r.__setitem__("physical_expiry_confirmed", 0),
            lambda r: r.__setitem__("initial", float(r["initial"])),
            lambda r: r.__setitem__("protected_count", True),
            lambda r: r["partial"].__setitem__("first", tuple(r["partial"]["first"])),
            lambda r: r["rows"][0].__setitem__(4, int(r["rows"][0][4])),
            lambda r: r["rows"][0].__setitem__(5, int(r["rows"][0][5])),
            lambda r: r["rows"][0].__setitem__(6, int(r["rows"][0][6])),
            lambda r: r["partial"].__setitem__("units", float("nan")),
        ]
        for mutate in mutations:
            bad = copy.deepcopy(good)
            mutate(bad)
            self.assertFalse(verify(x, bad))

        self.assertFalse(verify(x, [good]))
        self.assertFalse(verify(x, None))

    def test_rejects_extra_keys_missing_keys_and_flag_tampering(self) -> None:
        x = _make_synthetic_case(with_shortage=True)
        good = build(x)

        mutations = [
            lambda r: r.__setitem__("extra", "nope"),
            lambda r: r["partial"].__setitem__("extra", 1),
            lambda r: r["protect"].__setitem__("extra", []),
            lambda r: r["lot"].__setitem__("extra", True),
            lambda r: r.pop("volume"),
            lambda r: r.__setitem__("schema", "inspection-v2"),
            lambda r: r.__setitem__("release_allowed", True),
            lambda r: r.__setitem__("physical_expiry_confirmed", True),
            lambda r: r.__setitem__("source_sha256", "0" * 64),
            lambda r: r["protect"]["kept"].reverse(),
            lambda r: r["rows"].reverse(),
            lambda r: r["rows"][0].append(True),
            lambda r: r["lot"].__setitem__("quantity", 59),
            lambda r: r["receipt"].__setitem__("expires_on", "2027-01-14"),
        ]
        for mutate in mutations:
            bad = copy.deepcopy(good)
            mutate(bad)
            self.assertFalse(verify(x, bad))

    def test_malformed_anchor_raises_value_error(self) -> None:
        x = _make_synthetic_case(with_shortage=True)
        good = build(x)

        bad_anchors = [
            {**x, "policy": "other"},
            {**x, "portfolio": "Other"},
            {**x, "rows": list(reversed(x["rows"]))},
            {**x, "protected": x["protected"][:-1]},
            {**x, "protect": x["protect"] + ["unknown-id"]},
            {**x, "lot": {**x["lot"], "quantity": True}},
            {**x, "receipt": {**x["receipt"], "expires_on": "2027-02-30"}},
            {
                **x,
                "rows": [
                    [x["rows"][0][0], x["rows"][0][1], 0, 1, True],
                    *x["rows"][1:],
                ],
            },
            {
                **x,
                "rows": [
                    [x["rows"][0][0], x["rows"][0][1], True, 0, True],
                    *x["rows"][1:],
                ],
            },
        ]
        for bad_x in bad_anchors:
            with self.assertRaises(ValueError):
                build(bad_x)
            with self.assertRaises(ValueError):
                verify(bad_x, good)

if __name__ == "__main__":
    unittest.main()
