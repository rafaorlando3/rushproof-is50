import json
import tempfile
import unittest
from pathlib import Path
from scripts.monday_decisions import main
from tests.test_monday_decisions import SNAPSHOT, dataset


class MondayInboundIdentityTest(unittest.TestCase):
    def test_ambiguous_inbound_keeps_the_previous_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            dataset(folder)
            snap, out = folder / "snap.json", folder / "out.json"
            snap.write_text(json.dumps(SNAPSHOT), encoding="utf-8")
            ships, lines = folder / "supplyShipments.csv", folder / "supplyShipmentLines.csv"
            ship, line = ships.read_text(encoding="utf-8"), lines.read_text(encoding="utf-8")
            rows = ship.splitlines()
            self.assertTrue(rows[0].startswith("ID") and "s-b" in rows[1] and "2026-12-14" in rows[1])
            self.assertEqual(ship.count("2026-12-14"), 1)
            known = "s-b-10,s-b,10,x,x,10,B,5,Each"
            self.assertEqual(line.splitlines()[0], "ID,ShipmentId,lineNumber,OrderLineId,OrderId,OrderLineNumber,ProductId,Quantity,UoM")
            self.assertEqual(line.count(known), 1)
            self.assertNotIn("s-orphan", ship)
            argv = [str(snap), str(folder), str(out)]
            self.assertEqual(main(argv), 0)
            good = out.read_bytes()
            self.assertIsInstance(json.loads(good)["decisions"], list)

            def reject(path, text, token):
                with self.subTest(file=path.name, token=token, at=text.find(token)):
                    dataset(folder)
                    out.write_bytes(good)
                    path.write_text(text, encoding="utf-8")
                    with self.assertRaises(ValueError) as caught:
                        main(argv)
                    self.assertEqual(out.read_bytes(), good)
                    self.assertNotIn(token.lower(), str(caught.exception).lower())

            other = rows[1].replace("2026-12-14", "2026-12-24")
            self.assertNotEqual(other, rows[1])
            for body in ((rows[1], other), (other, rows[1])):
                reject(ships, "\n".join((rows[0], *body, *rows[2:])) + "\n", "2026-12-24")
            name, tail = rows[0].split(",", 1)
            padded = [name + "," + name + "," + tail]
            for item in rows[1:]:
                value, item_tail = item.split(",", 1)
                padded.append(value + "," + value + "," + item_tail)
            reject(ships, "\n".join(padded) + "\n", "ID,ID")
            reject(lines, line.replace(known, known.replace("Each", "Case"), 1), "5,Case")
            reject(lines, line.replace(known, "s-b-10,s-orphan,10,x,x,10,B,5,Each", 1), "s-orphan")
