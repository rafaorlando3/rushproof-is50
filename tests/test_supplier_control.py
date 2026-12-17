"""Supplier p-chart by committed day (rushproof.supplier_control). Real data via IS50_DOCK_DATASET."""
import csv
import os
from pathlib import Path
import unittest

from rushproof.supplier_control import control_chart

DATASET = os.environ.get("IS50_DOCK_DATASET")


def ship(committed, delivered):
    return {"CommittedDeliveryDate": committed + " 09:00:00", "DeliveryDate": delivered and delivered + " 10:00:00"}


class ControlChartTests(unittest.TestCase):
    def test_undelivered_past_commitment_counts_as_late(self):
        chart = control_chart([ship("2026-12-10", ""), ship("2026-12-10", "2026-12-09")], "2026-12-11", days=2)
        self.assertEqual(chart["points"][0]["n"], 2)
        self.assertEqual(chart["points"][0]["on_time"], 1)

    def test_future_commitments_and_late_arrivals_after_as_of_are_handled(self):
        rows = [ship("2026-12-20", "2026-12-09"), ship("2026-12-10", "2026-12-12")]
        chart = control_chart(rows, "2026-12-11", days=3)
        self.assertEqual(chart["commitments"], 1, "a commitment after as-of is not yet measurable")
        self.assertEqual(chart["points"][0]["on_time"], 0, "an arrival after as-of was late at as-of")

    def test_slump_is_flagged_only_below_the_lower_limit(self):
        steady = [ship("2026-12-0%d" % d, "2026-12-0%d" % d) for d in range(1, 9) for _ in range(6)]
        steady += [ship("2026-12-0%d" % d, "") for d in range(1, 9) for _ in range(4)]
        slump = [ship("2026-12-09", "") for _ in range(10)]
        chart = control_chart(steady + slump, "2026-12-09", days=9)
        self.assertEqual(chart["slumps"], ["2026-12-09"])
        self.assertTrue(all(pt["signal"] is None for pt in chart["points"][:-1]))

    def test_no_data_is_refused(self):
        with self.assertRaises(ValueError):
            control_chart([], "2026-12-11")


@unittest.skipUnless(DATASET, "set IS50_DOCK_DATASET")
class OfficialDataTests(unittest.TestCase):
    def test_no_slump_and_the_naive_view_would_cry_wolf(self):
        with (Path(DATASET) / "supplyShipments.csv").open(newline="", encoding="utf-8-sig") as stream:
            rows = list(csv.DictReader(stream))
        chart = control_chart(rows, "2026-12-11")
        self.assertEqual(chart["slumps"], [])
        self.assertAlmostEqual(chart["centre"], 0.587, places=3)
        late_view = [r for r in rows if r["DeliveryDate"] and "2026-12-08" <= r["DeliveryDate"][:10] <= "2026-12-10"]
        on_time = sum(r["DeliveryDate"][:10] <= r["CommittedDeliveryDate"][:10] for r in late_view)
        self.assertLess(on_time / len(late_view), 0.2, "by delivery day the same data looks like a collapse")


if __name__ == "__main__":
    unittest.main()
