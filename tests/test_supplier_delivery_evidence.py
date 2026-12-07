import copy
import unittest

from rushproof.supplier_delivery_evidence import EvidenceError, build_evidence

WH = "LOC-WARE-001"
AS_OF = "2026-12-11"


def row(ship, sup, committed, delivered, po="PO-1"):
    return {
        "shipment_id": ship,
        "supplier_id": sup,
        "committed_on": committed,
        "delivered_on": delivered,
        "purchase_order_id": po,
    }


def perf(*suppliers, as_of=AS_OF):
    return {
        "as_of": as_of,
        "suppliers": [
            {"supplier_id": s, "eligible": e, "on_time": o, "late": l}
            for s, e, o, l in suppliers
        ],
    }


class BuildEvidenceTests(unittest.TestCase):
    def test_contract_shape_and_days_late(self):
        rows = [
            row("S1", "SUP-1", "2026-12-07", "2026-12-10", "PO-A"),
            row("S2", "SUP-1", "2026-12-07", "2026-12-07"),
        ]
        out = build_evidence(rows, perf(("SUP-1", 2, 1, 1)), WH)
        self.assertEqual(
            out["SUP-1"],
            {
                "status": "ready",
                "supplier_id": "SUP-1",
                "as_of": AS_OF,
                "warehouse_id": WH,
                "counts": {"eligible": 2, "on_time": 1, "late": 1},
                "shipments": [
                    {
                        "shipment_id": "S1",
                        "purchase_order_ids": ["PO-A"],
                        "committed_on": "2026-12-07",
                        "delivered_on": "2026-12-10",
                        "days_late": 3,
                    }
                ],
            },
        )

    def test_multiple_pos_deduplicated_sorted_and_counted_once(self):
        rows = [
            row("S1", "SUP-1", "2026-12-01", "2026-12-03", "PO-B"),
            row("S1", "SUP-1", "2026-12-01", "2026-12-03", "PO-A"),
            row("S1", "SUP-1", "2026-12-01", "2026-12-03", "PO-B"),
        ]
        out = build_evidence(rows, perf(("SUP-1", 1, 0, 1)), WH)["SUP-1"]
        self.assertEqual(out["counts"]["eligible"], 1)
        self.assertEqual(out["shipments"][0]["purchase_order_ids"], ["PO-A", "PO-B"])

    def test_max_five_sorted_by_delivery_desc_then_id_asc(self):
        rows = [
            row("S7", "SUP-1", "2026-12-01", "2026-12-05"),
            row("S3", "SUP-1", "2026-12-01", "2026-12-09"),
            row("S1", "SUP-1", "2026-12-01", "2026-12-09"),
            row("S5", "SUP-1", "2026-12-01", "2026-12-08"),
            row("S2", "SUP-1", "2026-12-01", "2026-12-02"),
            row("S4", "SUP-1", "2026-12-01", "2026-12-07"),
            row("S6", "SUP-1", "2026-12-01", "2026-12-06"),
        ]
        out = build_evidence(rows, perf(("SUP-1", 7, 0, 7)), WH)["SUP-1"]
        self.assertEqual(out["counts"]["late"], 7)  # total não é o tamanho da amostra
        self.assertEqual(
            [s["shipment_id"] for s in out["shipments"]],
            ["S1", "S3", "S5", "S4", "S6"],
        )

    def test_open_shipments_excluded_from_counts_and_sample(self):
        rows = [
            row("S1", "SUP-1", "2026-12-01", None),
            row("S2", "SUP-1", "2026-12-01", "2026-12-04"),
        ]
        out = build_evidence(rows, perf(("SUP-1", 1, 0, 1)), WH)["SUP-1"]
        self.assertEqual(out["counts"], {"eligible": 1, "on_time": 0, "late": 1})
        self.assertEqual([s["shipment_id"] for s in out["shipments"]], ["S2"])

    def test_zero_denominator_supplier(self):
        out = build_evidence([], perf(("SUP-0", 0, 0, 0)), WH)["SUP-0"]
        self.assertEqual(out["counts"], {"eligible": 0, "on_time": 0, "late": 0})
        self.assertEqual(out["shipments"], [])
        self.assertEqual(out["status"], "ready")

    def test_suppliers_do_not_mix(self):
        rows = [
            row("S1", "SUP-1", "2026-12-01", "2026-12-03", "PO-1"),
            row("S2", "SUP-2", "2026-12-01", "2026-12-04", "PO-2"),
        ]
        out = build_evidence(rows, perf(("SUP-1", 1, 0, 1), ("SUP-2", 1, 0, 1)), WH)
        self.assertEqual([s["shipment_id"] for s in out["SUP-1"]["shipments"]], ["S1"])
        self.assertEqual(out["SUP-2"]["shipments"][0]["purchase_order_ids"], ["PO-2"])

    def test_same_po_in_two_shipments_is_kept_per_shipment(self):
        rows = [
            row("S1", "SUP-1", "2026-12-01", "2026-12-03", "PO-X"),
            row("S2", "SUP-1", "2026-12-01", "2026-12-04", "PO-X"),
        ]
        out = build_evidence(rows, perf(("SUP-1", 2, 0, 2)), WH)["SUP-1"]
        self.assertEqual(out["counts"]["eligible"], 2)

    def test_delivery_on_cutoff_day_allowed(self):
        rows = [row("S1", "SUP-1", "2026-12-10", AS_OF)]
        out = build_evidence(rows, perf(("SUP-1", 1, 0, 1)), WH)
        self.assertEqual(out["SUP-1"]["shipments"][0]["days_late"], 1)

    def test_inputs_not_mutated(self):
        rows = [row("S1", "SUP-1", "2026-12-01", "2026-12-03")]
        p = perf(("SUP-1", 1, 0, 1))
        before = copy.deepcopy((rows, p))
        build_evidence(rows, p, WH)
        self.assertEqual((rows, p), before)

    def test_accepts_generator(self):
        gen = (r for r in [row("S1", "SUP-1", "2026-12-01", "2026-12-03")])
        out = build_evidence(gen, perf(("SUP-1", 1, 0, 1)), WH)
        self.assertEqual(out["SUP-1"]["counts"]["late"], 1)


class RejectionTests(unittest.TestCase):
    def fails(self, rows, p=None, wh=WH):
        with self.assertRaises(EvidenceError):
            build_evidence(rows, p if p is not None else perf(("SUP-1", 1, 0, 1)), wh)

    def test_conflicting_supplier_for_same_shipment(self):
        self.fails([
            row("S1", "SUP-1", "2026-12-01", "2026-12-03", "PO-1"),
            row("S1", "SUP-2", "2026-12-01", "2026-12-03", "PO-2"),
        ], perf(("SUP-1", 1, 0, 1), ("SUP-2", 0, 0, 0)))

    def test_conflicting_dates_for_same_shipment(self):
        self.fails([
            row("S1", "SUP-1", "2026-12-01", "2026-12-03", "PO-1"),
            row("S1", "SUP-1", "2026-12-01", "2026-12-04", "PO-2"),
        ])
        self.fails([
            row("S1", "SUP-1", "2026-12-01", "2026-12-03", "PO-1"),
            row("S1", "SUP-1", "2026-12-02", "2026-12-03", "PO-2"),
        ])

    def test_delivered_and_open_mix_for_same_shipment(self):
        self.fails([
            row("S1", "SUP-1", "2026-12-01", "2026-12-03", "PO-1"),
            row("S1", "SUP-1", "2026-12-01", None, "PO-2"),
        ])

    def test_missing_relations(self):
        for field in ("shipment_id", "supplier_id", "purchase_order_id", "committed_on"):
            bad = row("S1", "SUP-1", "2026-12-01", "2026-12-03")
            del bad[field]
            self.fails([bad])
            for empty in (None, "", "  "):
                bad = row("S1", "SUP-1", "2026-12-01", "2026-12-03")
                bad[field] = empty
                self.fails([bad])
        bad = row("S1", "SUP-1", "2026-12-01", "2026-12-03")
        del bad["delivered_on"]
        self.fails([bad])

    def test_invalid_dates(self):
        for bad in ("2026-13-01", "2026-02-30", "20261201", "2026-12-01T00:00:00",
                    "", "1/12/2026", 20261201):
            self.fails([row("S1", "SUP-1", bad, "2026-12-03")])
            self.fails([row("S1", "SUP-1", "2026-12-01", bad)])
        self.fails([row("S1", "SUP-1", "2026-12-01", "2026-12-03")],
                   perf(("SUP-1", 1, 0, 1), as_of="2026-99-99"))

    def test_delivery_after_cutoff(self):
        self.fails([row("S1", "SUP-1", "2026-12-01", "2026-12-12")])

    def test_counts_do_not_reconcile(self):
        r = [row("S1", "SUP-1", "2026-12-01", "2026-12-03")]
        self.fails(r, perf(("SUP-1", 1, 1, 0)))   # atrasada contada como pontual
        self.fails(r, perf(("SUP-1", 2, 0, 2)))   # falta remessa
        self.fails([], perf(("SUP-1", 1, 0, 1)))  # performance sem linhas

    def test_supplier_missing_from_performance(self):
        self.fails([row("S9", "SUP-9", "2026-12-01", "2026-12-03")])

    def test_performance_inconsistencies(self):
        r = [row("S1", "SUP-1", "2026-12-01", "2026-12-03")]
        self.fails(r, perf(("SUP-1", 3, 1, 1)))                      # eligible != soma
        self.fails(r, perf(("SUP-1", 1, 0, 1), ("SUP-1", 1, 0, 1)))  # duplicado
        self.fails(r, {"as_of": AS_OF})                              # sem suppliers
        self.fails(r, {"suppliers": []})                             # sem as_of
        bad = perf(("SUP-1", 1, 0, 1))
        bad["suppliers"][0]["late"] = True                           # bool não é int
        self.fails(r, bad)
        bad = perf(("SUP-1", 1, 0, 1))
        bad["suppliers"][0]["late"] = -1
        self.fails(r, bad)

    def test_bad_warehouse(self):
        r = [row("S1", "SUP-1", "2026-12-01", "2026-12-03")]
        self.fails(r, wh="")
        self.fails(r, wh={})
        self.fails(r, wh=None)

    def test_rows_not_mappings(self):
        self.fails(["not-a-row"])
        self.fails("abc")


if __name__ == "__main__":
    unittest.main()
