"""The apparent pick on the snapshot day must be rechecked at shipment."""
import unittest
from copy import deepcopy

from rushproof.dispatch_lot import trace


def fixture():
    def lot(key, qty, expiry):
        return dict(id=key, sku="K", available_on="2026-12-11", quantity=qty, expires_on=expiry)

    return dict(as_of="2026-12-11", risk_through="2027-01-31", min_shelf_life_days=21,
                orders=[dict(id="order-A", ship_by="2026-12-12", demand={"K": 3})],
                lots=[lot("old", 1, "2027-01-02"), lot("new", 3, "2027-01-09")])


class TestDispatchLot(unittest.TestCase):
    def test_compare_only_net_quantities(self):
        source = fixture()
        original = deepcopy(source)
        change = trace(source, "strict", "order-A")
        self.assertEqual(change, {
            "order_id": "order-A", "ship_by": "2026-12-12", "policy": "strict", "simulation": True,
            "changes": [{"sku": "K",
                         "remove": [{"lot_id": "old", "quantity": 1, "days": 21, "expires_on": "2027-01-02"}],
                         "add": [{"lot_id": "new", "quantity": 1, "days": 28, "expires_on": "2027-01-09"}]}]})
        self.assertEqual(trace(source, "inclusive", "order-A")["changes"], [])
        self.assertEqual(source, original)

    def test_no_replacement_is_not_an_unchanged_pick(self):
        source = fixture()
        source["lots"][1]["quantity"] = 2
        with self.assertRaises(ValueError):
            trace(source, "strict", "order-A")

    def test_invalid_hypotheses(self):
        for policy, key in [("strict", "order"), ("STRICT", "order-A"), ("", "order-A")]:
            with self.subTest(policy=policy, key=key), self.assertRaises(ValueError):
                trace(fixture(), policy, key)
        for table, key, value in [
            (None, "min_shelf_life_days", 21.0), (None, "min_shelf_life_days", 20),
            (None, "risk_through", None), ("orders", "ship_by", None), ("orders", "demand", None),
            ("lots", "sku", None), ("lots", "quantity", True), ("lots", "quantity", None),
            ("lots", "id", " "), ("lots", "available_on", "2026-12-12"),
            ("lots", "expires_on", "20270102"), ("orders", "ship_by", "2026-02-30")
        ]:
            source = fixture()
            row = source if table is None else source[table][0]
            if value is None:
                del row[key]
            else:
                row[key] = value
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                trace(source, "strict", "order-A")

    def test_duplicate_id_rejected(self):
        for table in ("orders", "lots"):
            source = fixture()
            source[table].append(dict(source[table][0]))
            with self.subTest(table=table), self.assertRaises(ValueError):
                trace(source, "strict", "order-A")
