"""Synthetic tests for rushproof.inspection_decision. No external files, standard library only."""
import copy
import json
import unittest

from rushproof.inspection_decision import decision

A = "aaaaaaaa-0000-4000-8000-000000000001"
B = "aaaaaaaa-0000-4000-8000-000000000002"      # same 8-character prefix as A
C = "cccccccc-0000-4000-8000-000000000003"
D = "dddddddd-0000-4000-8000-000000000004"
E = "eeeeeeee-0000-4000-8000-000000000005"


def receipt():
    rows = [[A, "2026-12-11", 0, 0, True, True, True],
            [C, "2026-12-14", 2, 0, True, True, True],
            [B, "2026-12-19", 3, 2, False, False, True],      # first shortage, kept only by volume
            [D, "2026-12-20", 1, 1, False, True, False],
            [E, "2026-12-22", 2, 1, True, False, True]]
    return {
        "schema": "inspection-v1", "simulation": True, "release_allowed": False, "physical_expiry_confirmed": False,
        "policy": "strict", "portfolio": "FEFO", "protected_count": 3, "initial": 5,
        "partial": {"first": [B, "2026-12-19", 2], "units": 4, "orders": 3},
        "greedy": {"complete": 3, "kept": sorted([A, C]), "displaced": [D]},
        "protect": {"complete": 3, "kept": sorted([A, C, D]), "displaced": []},
        "volume": {"complete": 4, "kept": sorted([A, C]), "displaced": [D]},
        "rows": rows,
    }


EXPECTED = {
    "policy": "strict", "portfolio": "FEFO", "protected_count": 3,
    "first_id": B, "date": "2026-12-19", "short": 2,
    "greedy": {"complete": 3, "kept": 2, "includes_first": False},
    "protect": {"complete": 3, "kept": 3, "includes_first": False},
    "volume": {"complete": 4, "kept": 2, "includes_first": True},
    "delta_complete": -1, "delta_kept": 1,
}


class Projection(unittest.TestCase):
    def test_exact_contract(self):
        f = decision(receipt())
        self.assertEqual(f, EXPECTED)
        self.assertEqual(list(f), list(EXPECTED))
        self.assertEqual(json.loads(json.dumps(f)), f)

    def test_exact_types(self):
        f = decision(receipt())
        for key in ("protected_count", "short", "delta_complete", "delta_kept"):
            self.assertIs(type(f[key]), int)
        for name in ("greedy", "protect", "volume"):
            self.assertEqual(set(f[name]), {"complete", "kept", "includes_first"})
            self.assertIs(type(f[name]["complete"]), int)
            self.assertIs(type(f[name]["kept"]), int)
            self.assertIs(type(f[name]["includes_first"]), bool)

    def test_same_counts_with_different_original_commitments(self):
        r = receipt()
        r["protect"]["kept"] = [A, C]
        r["protect"]["displaced"] = [E]
        with self.assertRaisesRegex(ValueError, "same original commitments"):
            decision(r)

    def test_shared_prefix_uses_full_id(self):
        self.assertEqual(decision(receipt())["first_id"], B)    # A shares B's prefix and is not chosen

    def test_values_follow_the_receipt(self):
        r = receipt()
        r["policy"], r["portfolio"] = "inclusive", "RushProof"
        r["rows"][2][5] = True
        r["protect"]["complete"] = 4
        f = decision(r)
        self.assertEqual((f["policy"], f["portfolio"]), ("inclusive", "RushProof"))
        self.assertTrue(f["protect"]["includes_first"])
        self.assertEqual((f["delta_complete"], f["delta_kept"]), (0, 1))

    def test_pure(self):
        r = receipt()
        frozen = copy.deepcopy(r)
        self.assertEqual(decision(r), decision(r))
        self.assertEqual(r, frozen)


class Refusals(unittest.TestCase):
    def refuse(self, change):
        r = receipt()
        change(r)
        with self.assertRaises(ValueError):
            decision(r)

    def test_out_of_scope(self):
        def no_first(r):
            r["partial"]["first"] = None
        self.refuse(no_first)

    def test_first_disagrees_with_its_row(self):
        self.refuse(lambda r: r["partial"].update(first=[B, "2026-12-20", 2]))     # date
        self.refuse(lambda r: r["partial"].update(first=[B, "2026-12-19", 1]))     # short
        self.refuse(lambda r: r["partial"].update(first=[D, "2026-12-20", 1]))     # not the earliest shortage
        self.refuse(lambda r: r["partial"].update(first=[C, "2026-12-14", 0]))     # not a shortage
        self.refuse(lambda r: r["partial"].update(first=[B.upper(), "2026-12-19", 2]))

    def test_prefix_is_never_accepted(self):
        self.refuse(lambda r: r["partial"].update(first=[B[:8], "2026-12-19", 2]))  # ambiguous, A and B
        self.refuse(lambda r: r["partial"].update(first=[D[:8], "2026-12-20", 1]))  # unique, still refused

    def test_bad_first_types(self):
        self.refuse(lambda r: r["partial"].update(first=[B, "2026-12-19", True]))
        self.refuse(lambda r: r["partial"].update(first=[B, "2026-12-19", 2.0]))
        self.refuse(lambda r: r["partial"].update(first=(B, "2026-12-19", 2)))
        self.refuse(lambda r: r["partial"].update(first=[B, "2026-12-19"]))
        self.refuse(lambda r: r.pop("partial"))

    def test_rows(self):
        self.refuse(lambda r: r["rows"].append(list(r["rows"][0])))                # repeated ID
        self.refuse(lambda r: r["rows"][1].__setitem__(5, 1))                      # flag not bool
        self.refuse(lambda r: r["rows"][1].__setitem__(1, "2026-12-1"))
        self.refuse(lambda r: r["rows"][1].__setitem__(3, 5))                      # short above demand
        self.refuse(lambda r: r["rows"][1].pop())
        self.refuse(lambda r: r.update(rows=[]))

    def test_modes_disagree_with_rows(self):
        self.refuse(lambda r: r["volume"].update(complete=5))
        self.refuse(lambda r: r["protect"].update(kept=sorted([A, C]), displaced=[D]))
        self.refuse(lambda r: r["greedy"].update(displaced=[]))                    # does not split protected
        self.refuse(lambda r: r["greedy"].update(kept=[A, C, C]))
        self.refuse(lambda r: r["volume"].update(complete=True))
        self.refuse(lambda r: r.pop("protect"))

    def test_header(self):
        self.refuse(lambda r: r.update(policy="Strict"))
        self.refuse(lambda r: r.update(portfolio="fefo"))
        self.refuse(lambda r: r.update(protected_count="3"))
        self.refuse(lambda r: r.update(protected_count=4))
        with self.assertRaises(ValueError):
            decision([receipt()])


if __name__ == "__main__":
    unittest.main()
