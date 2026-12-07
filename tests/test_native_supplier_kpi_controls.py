import copy
import unittest

from scripts.native_supplier_kpi import reconcile_counts


KPI = "RushProofSupplierPunctuality"


def score(label, raw, base):
    return {
        "label": label,
        "value": round(100 * raw / base) if base else None,
        "details": {"rawValue": raw, "baseValue": base},
    }


class SupplierKPIControls(unittest.TestCase):
    def setUp(self):
        counts = [
            ("SUP-0001", 169, 304), ("SUP-0002", 165, 292), ("SUP-0003", 185, 276),
            ("SUP-0004", 160, 259), ("SUP-0005", 153, 267), ("SUP-0006", 162, 269),
        ]
        self.reference = {
            "suppliers": [{"supplier_id": key, "on_time": raw, "eligible": base} for key, raw, base in counts],
            "overall": {"on_time": 994, "eligible": 1667},
        }
        self.overall = {"kpiName": KPI, "values": [score("kpi", 994, 1667)]}
        self.expanded = {"kpiName": KPI, "expandDimension": "supplier",
                         "values": [score(*row) for row in counts]}

    def verify(self):
        return reconcile_counts(self.reference, self.overall, self.expanded, KPI)

    def test_matches_official_snapshot_totals(self):
        self.assertEqual(self.verify(), 6)

    def test_same_display_percentage_cannot_mask_count_divergence(self):
        changed = score("kpi", 1000, 1667)
        self.assertEqual(changed["value"], self.overall["values"][0]["value"])
        self.overall["values"][0] = changed
        with self.assertRaisesRegex(ValueError, "overall counts differ"):
            self.verify()

    def test_repeated_supplier_on_either_side(self):
        self.expanded["values"].append(copy.deepcopy(self.expanded["values"][0]))
        with self.assertRaisesRegex(ValueError, "repeated supplier"):
            self.verify()
        self.expanded["values"].pop()
        self.reference["suppliers"].append(copy.deepcopy(self.reference["suppliers"][0]))
        with self.assertRaisesRegex(ValueError, "repeated supplier"):
            self.verify()

    def test_numerator_cannot_exceed_denominator(self):
        self.expanded["values"][0]["details"]["rawValue"] = 305
        with self.assertRaisesRegex(ValueError, "valid pair of exact counts"):
            self.verify()

    def test_zero_denominator_is_distinct_from_zero_rate_and_may_be_omitted(self):
        self.reference["suppliers"].append({"supplier_id": "SUP-Z", "on_time": 0, "eligible": 0})
        self.assertEqual(self.verify(), 6)
        self.expanded["values"].append(score("SUP-Z", 0, 0))
        self.assertEqual(self.verify(), 6)
        self.expanded["values"][-1]["details"]["rawValue"] = 1
        with self.assertRaisesRegex(ValueError, "valid pair of exact counts"):
            self.verify()

    def test_eligible_supplier_may_not_be_omitted(self):
        self.expanded["values"].pop()
        with self.assertRaisesRegex(ValueError, "omitted an eligible supplier"):
            self.verify()

    def test_supplier_counts_verified_even_when_overall_matches(self):
        original = self.expanded["values"][1]
        changed = score("SUP-0002", 166, 292)
        self.assertEqual(original["value"], changed["value"])
        self.expanded["values"][1] = changed
        with self.assertRaisesRegex(ValueError, "supplier counts differ"):
            self.verify()
