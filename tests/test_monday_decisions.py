"""Full-list decision report (Claude, IS50 Monday panel item 8)."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from scripts.monday_decisions import main, protected_joint, run

SNAPSHOT = {
    "as_of": "2026-12-11", "risk_through": "2027-01-31", "min_shelf_life_days": 21,
    "lots": [{"id": "a-fresh", "sku": "A", "quantity": 2, "available_on": "2026-12-11", "expires_on": "2027-03-01"}],
    "orders": [
        {"id": "today", "ship_by": "2026-12-12", "demand": {"A": 2}},
        {"id": "needs-b", "ship_by": "2026-12-20", "demand": {"B": 1}},
        {"id": "needs-c-early", "ship_by": "2026-12-12", "demand": {"C": 1}},
    ],
}


def dataset(folder):
    (folder / "supplyShipments.csv").write_text(
        "ID,SupplierId,Status,CarrierID,OriginId,DestinationId,ShipDate,ETA,DeliveryDate,RequestedDeliveryDate,"
        "CommittedDeliveryDate,TransportMode,LatestCoordinate\n"
        "s-b,SUP-1,Shipped,C,SUP-1,LOC-WARE-001,2026-12-10 09:00:00,2026-12-14 09:00:00,,,,,\n"
        "s-c,SUP-1,Shipped,C,SUP-1,LOC-WARE-001,2026-12-10 09:00:00,2026-12-15 09:00:00,,,,,\n"
        "s-old,SUP-1,Delivered,C,SUP-1,LOC-WARE-001,2026-11-01 09:00:00,2026-11-02 09:00:00,2026-11-02 09:00:00,,,,\n")
    (folder / "supplyShipmentLines.csv").write_text(
        "ID,ShipmentId,lineNumber,OrderLineId,OrderId,OrderLineNumber,ProductId,Quantity,UoM\n"
        "s-b-10,s-b,10,x,x,10,B,5,Each\n"
        "s-c-10,s-c,10,y,y,10,C,5,Each\n"
        "s-old-10,s-old,10,z,z,10,B,99,Each\n")


class MondayDecisionTests(unittest.TestCase):
    def test_each_basket_gets_one_decision_and_both_plans_are_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            dataset(folder)
            result = run(SNAPSHOT, folder, 40)
        decisions = {d["order_id"]: d["decision"] for d in result["decisions"]}
        # C arrives on 15/12, after the 12/12 ship date: still held even with good shelf life.
        self.assertEqual(decisions, {"today": "complete_today", "needs-b": "conditional", "needs-c-early": "held"})
        self.assertEqual(result["counts"], {"complete_today": 1, "conditional": 1, "held": 1})
        self.assertEqual(result["violations"], {"today": [], "hypothesis": []})

    def test_short_shelf_life_keeps_the_basket_held_and_the_minimum_is_found_day_by_day(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            dataset(folder)
            short = run(SNAPSHOT, folder, 22)
            # Lot from B arrives 14/12 and must expire after 20/12 + 21 = 10/01: 27 days is the first that works.
            self.assertEqual({d["order_id"]: d["decision"] for d in short["decisions"]}["needs-b"], "held")
            self.assertIsNone(short["min_life_all_baskets"], "one basket can never be served in time")
            self.assertEqual([p["baskets"] for p in short["shelf_life_curve"] if p["days"] in (27, 28)], [1, 2])

    def test_the_report_is_repeatable_and_marked_as_a_simulation(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            dataset(folder)
            snap = folder / "snapshot.json"
            snap.write_text(json.dumps(SNAPSHOT))
            first, second = folder / "a.json", folder / "b.json"
            self.assertEqual(main([str(snap), str(folder), str(first), "--life", "40"]), 0)
            self.assertEqual(main([str(snap), str(folder), str(second), "--life", "40"]), 0)
            a, b = json.loads(first.read_text()), json.loads(second.read_text())
            self.assertEqual(a["report_sha256"], b["report_sha256"])
            self.assertEqual(a["mode"], "simulation")
            self.assertIn("stay on hold", a["statement"])
            self.assertNotIn("released", a["statement"].replace("are released", ""))

    def test_replacement_during_calculation_cannot_relabel_the_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dataset(root)
            snap = root / "stock.json"
            snap.write_text(json.dumps(SNAPSHOT))
            out = root / "report.json"
            argv = [str(snap), str(root), str(out)]
            self.assertEqual(main(argv), 0)
            previous = out.read_bytes()
            out.unlink()
            changed = False

            def change_after_first_plan(*args, **kwargs):
                nonlocal changed
                result = protected_joint(*args, **kwargs)
                if not changed:
                    changed = True
                    snap.write_bytes(snap.read_bytes().replace(b"needs-b", b"changed"))
                    ships = root / "supplyShipments.csv"
                    ships.write_bytes(ships.read_bytes().replace(b"2026-12-14", b"2026-12-24"))
                    lines = root / "supplyShipmentLines.csv"
                    lines.write_bytes(lines.read_bytes().replace(b",B,5,Each", b",Z,5,Each"))
                return result

            with mock.patch("scripts.monday_decisions.protected_joint", change_after_first_plan):
                self.assertEqual(main(argv), 0)
            self.assertTrue(changed)
            self.assertEqual(out.read_bytes(), previous)
            self.assertEqual(main(argv), 0)
            self.assertNotEqual(out.read_bytes(), previous)

    def test_main_reads_each_input_once_even_across_shelf_life_curve(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            dataset(folder)
            snap = folder / "snapshot.json"
            snap.write_text(json.dumps(SNAPSHOT))
            out = folder / "report.json"

            reads = []
            real_read_bytes = Path.read_bytes

            def tracked(self_path):
                reads.append(self_path.name)
                return real_read_bytes(self_path)

            with mock.patch.object(Path, "read_bytes", tracked):
                self.assertEqual(main([str(snap), str(folder), str(out), "--life", "40"]), 0)

            self.assertEqual(reads.count("snapshot.json"), 1)
            self.assertEqual(reads.count("supplyShipments.csv"), 1)
            self.assertEqual(reads.count("supplyShipmentLines.csv"), 1)

    def test_main_rejects_output_colliding_with_any_input_including_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            dataset(folder)
            snap = folder / "snapshot.json"
            snap_bytes = json.dumps(SNAPSHOT).encode("utf-8")
            snap.write_bytes(snap_bytes)
            ships = folder / "supplyShipments.csv"
            ships_bytes = ships.read_bytes()
            lines = folder / "supplyShipmentLines.csv"
            lines_bytes = lines.read_bytes()

            sym = folder / "snap-symlink.json"
            hard = folder / "ships-hardlink.csv"
            outputs = [snap, ships, lines]
            for make_link, src, dest in ((os.symlink, snap, sym), (os.link, ships, hard)):
                try:
                    make_link(src, dest)
                except (NotImplementedError, OSError):
                    # Windows may require extra permission to create a symlink.
                    continue
                outputs.append(dest)
            for bad_out in outputs:
                with self.subTest(bad_out=bad_out.name):
                    with self.assertRaises(ValueError) as ctx:
                        main([str(snap), str(folder), str(bad_out), "--life", "40"])
                    self.assertNotIn("needs-b", str(ctx.exception))
                    self.assertNotIn("LOC-WARE-001", str(ctx.exception))

            self.assertEqual(snap.read_bytes(), snap_bytes)
            self.assertEqual(ships.read_bytes(), ships_bytes)
            self.assertEqual(lines.read_bytes(), lines_bytes)

    def test_accepts_multiple_distinct_lines_for_same_shipment_and_normalized_each(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            dataset(folder)
            lines_path = folder / "supplyShipmentLines.csv"
            lines_path.write_text(
                lines_path.read_text().replace(",B,5,Each", ",B,2.00,  each ")
                + "s-b-20,s-b,20,x2,x,20,B,3,EACH\n"
            )
            result = run(SNAPSHOT, folder, 40)
            self.assertEqual(
                {d["order_id"]: d["decision"] for d in result["decisions"]}["needs-b"],
                "conditional",
            )

    def test_rejects_ambiguous_csv_before_write_and_preserves_prior_report(self):
        mutations = [
            ("missing_ship_col", "supplyShipments.csv", lambda s: s.replace(",ETA,", ",NOETA,", 1), "NOETA"),
            ("dup_ship_col", "supplyShipments.csv", lambda s: s.replace(",Status,", ",ID,", 1), "s-b"),
            ("irregular_ship_row", "supplyShipments.csv", lambda s: s + "s-extra,SUP-1,Shipped\n", "s-extra"),
            ("empty_ship_id", "supplyShipments.csv", lambda s: s.replace("s-old,", ",", 1), "s-old"),
            ("dup_ship_id", "supplyShipments.csv", lambda s: s + "s-b,SUP-1,Shipped,C,SUP-1,LOC-WARE-001,2026-12-10 09:00:00,2026-12-24 09:00:00,,,,,\n", "2026-12-24"),
            ("missing_line_col", "supplyShipmentLines.csv", lambda s: s.replace(",UoM\n", ",Unit\n", 1), "Unit"),
            ("dup_line_col", "supplyShipmentLines.csv", lambda s: s.replace(",lineNumber,", ",ID,", 1), "s-b-10"),
            ("irregular_line_row", "supplyShipmentLines.csv", lambda s: s + "s-bad-10,s-b,10,x\n", "s-bad-10"),
            ("empty_line_id", "supplyShipmentLines.csv", lambda s: s.replace("s-old-10,", ",", 1), "s-old-10"),
            ("dup_line_id", "supplyShipmentLines.csv", lambda s: s + "s-b-10,s-b,20,x2,x,20,B,1,Each\n", "s-b-10"),
            ("orphan_shipment_id", "supplyShipmentLines.csv", lambda s: s + "s-orph-10,s-missing,10,x,x,10,B,1,Each\n", "s-missing"),
            ("empty_sku", "supplyShipmentLines.csv", lambda s: s.replace(",10,B,5,Each", ",10,  ,5,Each", 1), "s-b-10"),
            ("case_uom", "supplyShipmentLines.csv", lambda s: s.replace(",10,B,5,Each", ",10,B,5,Case", 1), "Case"),
            ("zero_qty", "supplyShipmentLines.csv", lambda s: s.replace(",10,B,5,Each", ",10,B,0,Each", 1), "s-b-10"),
            ("neg_qty", "supplyShipmentLines.csv", lambda s: s.replace(",10,B,5,Each", ",10,B,-5,Each", 1), "-5"),
            ("float_qty", "supplyShipmentLines.csv", lambda s: s.replace(",10,B,5,Each", ",10,B,5.5,Each", 1), "5.5"),
            ("bad_separator", "supplyShipmentLines.csv", lambda s: s.replace(",B,5,Each", ",B,5_0,Each"), "5_0"),
            ("open_quote", "supplyShipmentLines.csv", lambda s: s.rstrip()[:-4] + '"Each', "s-old-10"),
            ("non_num_qty", "supplyShipmentLines.csv", lambda s: s.replace(",10,B,5,Each", ",10,B,five,Each", 1), "five"),
        ]
        for label, fname, mutate, secret_token in mutations:
            with self.subTest(label=label):
                with tempfile.TemporaryDirectory() as tmp:
                    folder = Path(tmp)
                    dataset(folder)
                    snap = folder / "snapshot.json"
                    snap.write_text(json.dumps(SNAPSHOT))
                    out = folder / "report.json"
                    prior = b'{"prior":"keep-me"}'
                    out.write_bytes(prior)

                    target = folder / fname
                    target.write_text(mutate(target.read_text()))

                    with self.assertRaises(ValueError) as ctx:
                        main([str(snap), str(folder), str(out), "--life", "40"])
                    self.assertNotIn(secret_token, str(ctx.exception))
                    self.assertEqual(out.read_bytes(), prior)

    def test_partial_write_preserves_previous_proof(self):
        def interrupted(report, stream, **kwargs):
            stream.write('{"partial":')
            raise OSError("Interrupted")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dataset(root)
            snap = root / "stock.json"
            snap.write_text(json.dumps(SNAPSHOT))
            out = root / "proof.json"
            out.write_bytes(b'{"previous":true}')
            originals = {p: p.read_bytes() for p in root.iterdir()}
            with mock.patch("scripts.monday_decisions.json.dump", interrupted):
                with self.assertRaisesRegex(OSError, "Interrupted"):
                    main([str(snap), str(root), str(out)])
            self.assertEqual({p: p.read_bytes() for p in root.iterdir()}, originals)


if __name__ == "__main__":
    unittest.main()
