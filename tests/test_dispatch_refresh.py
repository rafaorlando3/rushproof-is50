"""Independent contract tests for rushproof.dispatch_source.checked_dispatch_many (IS50-LEITURA-0203).

Uses synthetic SQLite clients and PINS from tests.test_dispatch_source and
checked_dispatch as the unitary oracle. Never alters dispatch_source.py.
"""

from __future__ import annotations

from copy import deepcopy
import unittest
from unittest import mock

from rushproof import dispatch_source as S
from tests.test_dispatch_source import AS_OF, NAMES, Sql, WH, pins_for, synthetic


def _call_many(*args, **kwargs):
    fn = getattr(S, "checked_dispatch_many", None)
    if fn is None:
        raise AttributeError("rushproof.dispatch_source.checked_dispatch_many is not implemented")
    return fn(*args, **kwargs)


class TestCheckedDispatchManyContract(unittest.TestCase):
    def setUp(self) -> None:
        self.pins = mock.patch.dict(S.PINS, pins_for(Sql(synthetic())))
        self.pins.start()
        self.addCleanup(self.pins.stop)

    def _oracle(self, sku: str) -> dict:
        return S.checked_dispatch(Sql(synthetic()), WH, AS_OF, sku, NAMES)

    def test_single_read_two_queries_matches_oracle_and_preserves_order(self) -> None:
        for seq_type, skus in (
            ("list_forward", ["PART001", "PART014", "PART003"]),
            ("tuple_reverse", ("PART003", "PART014", "PART001")),
        ):
            with self.subTest(seq_type):
                client = Sql(synthetic())
                got = _call_many(client, WH, AS_OF, skus, NAMES)
                self.assertEqual(client.calls, 2, "Must read SCO once (2 queries total, not 2*len(skus))")
                self.assertIsInstance(got, dict)
                self.assertEqual(list(got.keys()), list(skus), "Output keys must preserve input order")
                for sku in skus:
                    self.assertEqual(got[sku], self._oracle(sku))

    def test_single_pass_iterator_client_works_in_two_queries(self) -> None:
        client = Sql(synthetic())
        proxy = mock.Mock(query=lambda sql, params: iter(client.query(sql, params)))
        skus = ("PART001", "PART011", "PART003")
        got = _call_many(proxy, WH, AS_OF, skus, NAMES)
        self.assertEqual(client.calls, 2)
        for sku in skus:
            self.assertEqual(got[sku], self._oracle(sku))

    def test_unmatched_sku_preserves_unitary_result(self) -> None:
        client = Sql(synthetic())
        got = _call_many(client, WH, AS_OF, ["PART003", "PART999"], NAMES)
        self.assertEqual(client.calls, 2)
        for sku in ("PART003", "PART999"):
            expected = self._oracle(sku)
            self.assertEqual(got[sku], expected)
            self.assertEqual(got[sku]["sku"], sku)
            self.assertEqual(got[sku]["trace"], [])

    def test_deep_mutation_does_not_contaminate_sibling_receipts(self) -> None:
        client = Sql(synthetic())
        got = _call_many(client, WH, AS_OF, ["PART001", "PART011", "PART003"], NAMES)
        snap_p11 = deepcopy(got["PART011"])
        snap_p03 = deepcopy(got["PART003"])

        # Deeply mutate PART001 receipt (unlinked, nested lines, trace)
        got["PART001"]["mode"] = "mutated"
        got["PART001"]["unlinked"][0]["po"] = "CORRUPTED-PO"
        got["PART001"]["unlinked"][0]["lines"][0]["missing"] = 999999
        got["PART001"]["trace"].append({"po": "FAKE"})

        self.assertEqual(got["PART011"], snap_p11, "Shared mutable alias leaked into PART011")
        self.assertEqual(got["PART003"], snap_p03, "Shared mutable alias leaked into PART003")

    def test_interruption_on_second_read_after_success_and_clean_recovery(self) -> None:
        # 1. Initial successful read
        ok_client_1 = Sql(synthetic())
        first = _call_many(ok_client_1, WH, AS_OF, ["PART001", "PART011"], NAMES)
        self.assertEqual(ok_client_1.calls, 2)

        # 2. Failure on second query of a subsequent call must propagate (no stale/global cache)
        inner = Sql(synthetic())
        def fail_on_second(sql, params):
            if inner.calls == 1:
                raise RuntimeError("transport interrupted on query 2")
            return inner.query(sql, params)

        with self.assertRaisesRegex(RuntimeError, "interrupted"):
            _call_many(mock.Mock(query=fail_on_second), WH, AS_OF, ["PART001", "PART011"], NAMES)

        # 3. Source corruption on subsequent call must also raise ValueError (not serve cached first result)
        corrupt = Sql(synthetic())
        corrupt.db.execute("DELETE FROM SC_Data.SupplyShipmentLine WHERE uid = 'SH-10'")
        with self.assertRaisesRegex(ValueError, "legs differ"):
            _call_many(corrupt, WH, AS_OF, ["PART001", "PART011"], NAMES)

        # 4. Recovery with a fresh clean client succeeds cleanly in 2 queries
        ok_client_2 = Sql(synthetic())
        recovered = _call_many(ok_client_2, WH, AS_OF, ["PART001", "PART011"], NAMES)
        self.assertEqual(ok_client_2.calls, 2)
        self.assertEqual(recovered, first)

    def test_invalid_skus_raise_value_error_before_first_query(self) -> None:
        bad_inputs = [
            ("empty_list", []),
            ("empty_tuple", ()),
            ("bare_string", "PART001"),
            ("set_collection", {"PART001"}),
            ("none", None),
            ("int_val", 123),
            ("empty_sku", [""]),
            ("whitespace_only", ["   "]),
            ("leading_space", [" PART001"]),
            ("trailing_space", ["PART001 "]),
            ("non_string_item", ["PART001", 123]),
            ("none_item", ["PART001", None]),
            ("duplicate_list", ["PART001", "PART001"]),
            ("duplicate_tuple", ("PART001", "PART011", "PART001")),
        ]
        for label, bad_skus in bad_inputs:
            with self.subTest(label):
                client = Sql(synthetic())
                with self.assertRaises(ValueError):
                    _call_many(client, WH, AS_OF, bad_skus, NAMES)
                self.assertEqual(client.calls, 0, f"Invalid skus ({label}) must fail before querying DB")

    def test_unpinned_scope_fails_before_first_query(self) -> None:
        client = Sql(synthetic())
        with self.assertRaisesRegex(ValueError, "no pinned source"):
            _call_many(client, WH, "2026-12-10", ["PART001"], NAMES)
        self.assertEqual(client.calls, 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
