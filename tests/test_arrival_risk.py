"""Arrival chance for announced shipments (Claude, IS50 Monday panel item 2)."""

import unittest

from rushproof.arrival_risk import ArrivalModel, wilson_interval


def delivered(supplier, eta, delivered_on, committed_on=None):
    return {"supplier_id": supplier, "eta": eta, "delivered_on": delivered_on,
            "committed_on": committed_on or eta}


# Supplier A: always exactly on its ETA. Supplier B: always 3 days late. 40 each, so shrinkage is mild.
HISTORY = ([delivered("A", "2026-11-01", "2026-11-01") for _ in range(40)]
           + [delivered("B", "2026-11-01", "2026-11-04") for _ in range(40)])


class WilsonTests(unittest.TestCase):
    def test_known_values_and_edges(self):
        low, high = wilson_interval(153, 267)
        self.assertAlmostEqual(low, 0.5131, places=3)
        self.assertAlmostEqual(high, 0.6310, places=3)
        self.assertEqual(wilson_interval(0, 10)[0], 0.0)
        self.assertEqual(wilson_interval(10, 10)[1], 1.0)
        for bad in ((1, 0), (5, 3), (-1, 3), (1.0, 3)):
            self.assertIsNone(wilson_interval(*bad))


class ArrivalModelTests(unittest.TestCase):
    def setUp(self):
        self.model = ArrivalModel(HISTORY)

    def test_chance_follows_the_supplier_history(self):
        # Ship date equal to the ETA: A is on time, B (3 days late) almost never.
        self.assertGreater(self.model.chance_by("A", "2026-12-10", "2026-12-10"), 0.8)
        self.assertLess(self.model.chance_by("B", "2026-12-10", "2026-12-10"), 0.25)
        # With 3 days of slack, B arrives in time too.
        self.assertGreater(self.model.chance_by("B", "2026-12-10", "2026-12-13"), 0.99)

    def test_chance_never_decreases_with_more_slack_and_stays_in_bounds(self):
        for supplier in ("A", "B", "unknown"):
            previous = -1.0
            for slack in range(-6, 10):
                ship_by = f"2026-12-{10 + slack:02d}" if slack >= 0 else f"2026-12-0{10 + slack}"
                p = self.model.chance_by(supplier, "2026-12-10", ship_by)
                self.assertGreaterEqual(p, previous - 1e-12, (supplier, slack))
                self.assertTrue(0.0 <= p <= 1.0)
                previous = p

    def test_unknown_supplier_uses_the_pooled_warehouse_history(self):
        p = self.model.chance_by("unknown", "2026-12-10", "2026-12-10")
        self.assertAlmostEqual(p, 0.5, places=6)

    def test_window_and_assessment(self):
        self.assertEqual(self.model.window("B", "2026-12-10"), ("2026-12-13", "2026-12-13"))
        view = self.model.assess({"shipment_id": "s1", "supplier_id": "A", "eta": "2026-12-10"}, "2026-12-22")
        self.assertEqual(view["p_on_time"], 1.0)
        self.assertEqual((view["on_time"], view["eligible"], view["small_sample"]), (40, 40, False))
        self.assertEqual(view["rate_high"], 1.0)

    def test_incomplete_rows_are_counted_not_guessed(self):
        model = ArrivalModel(HISTORY + [{"supplier_id": "A", "eta": None, "delivered_on": "2026-11-02"},
                                        {"supplier_id": None}, "not a row"])
        self.assertEqual(model.skipped, 3)
        with self.assertRaises(ValueError):
            ArrivalModel([{"supplier_id": "A", "eta": "x", "delivered_on": "y"}])

    def test_zero_prior_is_refused_and_a_supplier_without_history_gets_the_pooled_answer(self):
        for prior in (0, -1, True, "20"):
            with self.assertRaises(ValueError):
                ArrivalModel(HISTORY, prior=prior)
        view = self.model.assess({"shipment_id": "s", "supplier_id": "never-delivered", "eta": "2026-12-10"}, "2026-12-10")
        self.assertAlmostEqual(view["p_on_time"], 0.5, places=4)
        self.assertEqual((view["deliveries"], view["eligible"], view["rate_low"], view["small_sample"]), (0, 0, None, True))

    def test_certainty_in_the_history_is_flagged_as_empirical(self):
        view = self.model.assess({"shipment_id": "s", "supplier_id": "A", "eta": "2026-12-10"}, "2026-12-22")
        self.assertTrue(view["empirical_cap"])
        view = self.model.assess({"shipment_id": "s", "supplier_id": "B", "eta": "2026-12-10"}, "2026-12-10")
        self.assertFalse(view["empirical_cap"])


if __name__ == "__main__":
    unittest.main()
