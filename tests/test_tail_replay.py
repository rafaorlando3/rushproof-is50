"""tail_replay.solve: exact, checked against brute force on small cases and on the embedded Monday tail."""
from itertools import permutations
import json
import random
import unittest

from rushproof.tail_replay import TailRefused, _split, solve

TAIL = json.loads('{"rows":[{"10":1,"11":1,"12":1,"16":1},{"01":2,"02":1,"09":1,"16":1},{"01":4,"02":1,"09":1,"16":2,"03":1,"07":1,"12":1,"13":1,"05":1},{"03":4,"07":1,"01":3,"12":1,"13":1,"05":2,"16":3,"04":4,"08":4,"15":2},{"13":1,"14":2,"15":1,"09":1,"16":2,"10":1,"11":1,"12":1},{"03":3,"04":4,"08":4,"15":2,"16":3,"01":3,"02":1,"09":1,"05":1},{"01":2,"02":1,"09":1,"16":2,"10":1,"11":1,"12":1},{"13":1,"14":2,"15":1,"09":1,"16":1},{"03":1,"07":1,"01":2,"12":2,"13":1,"05":1,"16":2,"10":1,"11":1},{"01":3,"02":1,"09":1,"16":3,"10":1,"11":1,"12":1,"05":1,"04":1},{"03":3,"04":3,"08":4,"15":2,"16":1},{"13":1,"14":2,"15":1,"09":2,"16":2,"03":2,"04":1,"06":1},{"03":2,"04":1,"06":1,"09":1,"16":2,"07":2,"08":3,"15":1,"02":1}],"lots":{"01":[3,10,10,10,10,10,10,10],"02":[831,1530],"03":[2837,2960,3480],"04":[43,30],"05":[178,110,160],"06":[768,250,670,480,480],"07":[1813,2090,4608,2990],"08":[98,60,70],"09":[229,1462],"10":[366,750],"11":[176,510,160],"12":[777,1677,1030,430],"13":[317,910,770],"14":[902,1010],"15":[1562,3399,2700,810],"16":[1119,1010]},"customers":["CUST007","CUST005","CUST009","CUST009","CUST003","CUST010","CUST009","CUST004","CUST001","CUST007","CUST007","CUST005","CUST009"]}')


def splits(rows, lots, order):
    pos, out = {}, {}
    for i in order:
        out[i] = tuple(sorted((s, _split(lots[s], pos.get(s, 0), q)) for s, q in rows[i].items()))
        for s, q in rows[i].items():
            pos[s] = pos.get(s, 0) + q
    return out


def brute(rows, lots, customers, sku):
    n = len(rows)
    initial = splits(rows, lots, range(n))
    first = [i for i in range(n) if sku not in rows[i]]
    last = [i for i in range(n) if sku in rows[i]]
    best = None
    for a in permutations(first):
        for b in permutations(last):
            order = list(a) + list(b)
            got = splits(rows, lots, order)
            changed = [i for i in order if got[i] != initial[i]]
            key = (len(changed), len({customers[i] for i in changed}), order)
            if best is None or key < best:
                best = key
    return best


class TailTests(unittest.TestCase):
    def test_monday_tail(self):
        r = solve(TAIL["rows"], TAIL["lots"], TAIL["customers"])
        self.assertEqual(r["ready_before_stop"], 7)
        self.assertNotIn("shipped_before_stop", r)
        self.assertEqual(r["changed"], [3, 6, 8])
        self.assertEqual(r["waiting"], [i for i in r["order"] if "04" in TAIL["rows"][i]])
        self.assertTrue(all("04" not in TAIL["rows"][i] for i in r["order"][:7]))
        self.assertEqual(len(r["waiting"]), 6)
        # Brute force split by phase: the consumers' splits depend only on the set placed before them.
        n = len(TAIL["rows"])
        initial = splits(TAIL["rows"], TAIL["lots"], range(n))
        first = [i for i in range(n) if "04" not in TAIL["rows"][i]]
        last = [i for i in range(n) if "04" in TAIL["rows"][i]]
        phase = []
        for group, prefix in ((first, []), (last, first)):
            options = []
            for p in permutations(group):
                got = splits(TAIL["rows"], TAIL["lots"], list(prefix) + list(p))
                options.append(([i for i in p if got[i] != initial[i]], list(p)))
            phase.append(options)
        best = min((len(a) + len(b), len({TAIL["customers"][i] for i in a + b}), pa + pb)
                   for a, pa in phase[0] for b, pb in phase[1])
        self.assertEqual((r["counts"]["changed"], r["counts"]["changed_customers"], r["order"]), best)

    def test_matches_brute_force_on_random_small_cases(self):
        rng = random.Random(1005)
        for _ in range(120):
            n = rng.randint(1, 6)
            skus = ["01", "02", "04"]
            rows = []
            for _ in range(n):
                row = {s: rng.randint(1, 3) for s in skus if rng.random() < 0.6} or {"01": 1}
                rows.append(row)
            lots = {s: [rng.randint(0, 4) for _ in range(rng.randint(1, 4))] for s in skus}
            for s in skus:
                lots[s].append(sum(r.get(s, 0) for r in rows))   # always enough stock
            customers = [rng.choice("ABC") for _ in rows]
            r = solve(rows, lots, customers, "04")
            self.assertEqual((r["counts"]["changed"], r["counts"]["changed_customers"], r["order"]),
                             brute(rows, lots, customers, "04"))

    def test_state_cap_refuses_without_partial_result(self):
        args = (TAIL["rows"], TAIL["lots"], TAIL["customers"])
        explored = solve(*args)["explored_states"]
        self.assertGreater(explored, 0)
        out = None
        with self.assertRaises(TailRefused) as ctx:
            out = solve(*args, max_states=explored - 1)
        self.assertIsNone(out)
        self.assertIn("no result returned", str(ctx.exception))
        self.assertEqual(solve(*args, max_states=explored)["order"], solve(*args)["order"])
        for bad in (0, -1, True, 1.5):
            with self.subTest(max_states=bad), self.assertRaises(TailRefused):
                solve(*args, max_states=bad)

    def test_state_limit_can_only_be_lowered(self):
        from rushproof.tail_replay import MAX_STATES
        with self.assertRaises(TailRefused):
            solve(**TAIL, max_states=MAX_STATES + 1)

    def test_valid_partition_returns_at_once(self):
        rows = [{"01": 2}, {"02": 1}, {"01": 1, "04": 1}, {"04": 2}]
        lots = {"01": [1, 5], "02": [3], "04": [1, 4]}
        r = solve(rows, lots, ["A", "B", "A", "C"], "04", max_states=1)
        self.assertEqual((r["order"], r["changed"], r["explored_states"]), ([0, 1, 2, 3], [], 0))
        self.assertEqual((r["waiting"], r["ready_before_stop"], r["waiting_customers"]), ([2, 3], 2, ["A", "C"]))
        self.assertEqual((0, 0, [0, 1, 2, 3]), brute(rows, lots, ["A", "B", "A", "C"], "04"))

    def test_customer_breaks_tie_before_index_order(self):
        # [1, 2, 0] and [2, 1, 0] both change two baskets. The first is smaller by index but touches A and B.
        rows, lots = [{"01": 2, "04": 1}, {"01": 1}, {"01": 1}], {"01": [1, 3, 3, 4], "04": [3, 2, 1, 1]}
        r = solve(rows, lots, ["B", "A", "B"], "04")
        self.assertEqual((r["order"], r["changed"], r["changed_customers"]), ([2, 1, 0], [0, 2], ["B"]))
        self.assertEqual((2, 1, [2, 1, 0]), brute(rows, lots, ["B", "A", "B"], "04"))
        # Same rows with distinct customers: the customer count ties at 2 and the index order decides.
        r = solve(rows, lots, ["B", "A", "C"], "04")
        self.assertEqual((r["order"], r["counts"]["changed"], r["counts"]["changed_customers"]), ([1, 2, 0], 2, 2))

    def test_refusals(self):
        rows, lots, cust = TAIL["rows"], TAIL["lots"], TAIL["customers"]
        bad = [
            ([], lots, [], "04"), (rows, lots, cust[:-1], "04"), (rows, {}, cust, "04"),
            ([{"01": True}], {"01": [1]}, ["A"], "04"), ([{"01": 0}], {"01": [1]}, ["A"], "04"),
            ([{"01": 2}], {"01": [1]}, ["A"], "04"), ([{"99": 1}], {"01": [1]}, ["A"], "04"),
            ([{"01": 1}], {"01": [-1, 3]}, ["A"], "04"), ([{"01": 1}], {"01": [1]}, [" "], "04"),
            ([{"01": 1}] * 17, {"01": [17]}, ["A"] * 17, "04"), ([{"01": 1}], {"01": [1]}, ["A"], ""),
            ([{}], {"01": [1]}, ["A"], "04"),
        ]
        for args in bad:
            with self.subTest(args=str(args)[:60]), self.assertRaises(TailRefused):
                solve(*args)


if __name__ == "__main__":
    unittest.main()
