"""The Pack card shelf: every lot of the part in the warehouse, days left on the switch day, refused when it disagrees."""
import json
from pathlib import Path
import tempfile
import unittest

from scripts.build_sam_monday import BuildRefused, shelf_lots

ROOT = Path(__file__).resolve().parents[1]
HEAD = "id,LocationId,ProductId,Quantity,UoM,ExpirationDate\n"


def csv(rows):
    d = tempfile.mkdtemp()
    (Path(d) / "productInventory.csv").write_text(HEAD + "".join(rows), encoding="utf-8")
    return d


class ShelfTests(unittest.TestCase):
    def test_lots_sorted_with_days_left_and_other_parts_ignored(self):
        d = csv(["bbbbbbbb-1,LOC-WARE-001,PART004,50.0,Each,2027-01-14 13:52:00\n",
                 "aaaaaaaa-1,LOC-WARE-001,PART004,93,Each,2027-01-04 16:46:00\n",
                 "cccccccc-1,LOC-WARE-002,PART004,9,Each,2027-01-01 00:00:00\n",
                 "dddddddd-1,LOC-WARE-001,PART001,9,Each,2027-01-01 00:00:00\n"])
        out = shelf_lots("PART004", "LOC-WARE-001", "2026-12-14", d)
        self.assertEqual([(l["id"], l["units"], l["days_left"]) for l in out["lots"]],
                         [("aaaaaaaa", 93, 21), ("bbbbbbbb", 50, 31)])
        self.assertEqual(len(out["sha256"]), 64)

    def test_fractional_quantity_is_refused(self):
        with self.assertRaisesRegex(BuildRefused, "quantity"):
            shelf_lots("PART004", "LOC-WARE-001", "2026-12-14", csv(["aaaaaaaa-1,LOC-WARE-001,PART004,2.5,Each,2027-01-04 0:00\n"]))

    def test_missing_part_is_refused(self):
        with self.assertRaisesRegex(BuildRefused, "no PART004"):
            shelf_lots("PART004", "LOC-WARE-001", "2026-12-14", csv([]))

    def test_published_shelf_matches_the_switch(self):
        data = json.loads((ROOT / "judge-demo" / "receipts" / "sam-monday.json").read_text())
        pack = data["pack"]
        by_id = {l["id"]: l for l in pack["lots"]}
        self.assertEqual(len(pack["lots"]), 9)
        self.assertEqual(by_id[pack["from"]["id"]]["days_left"], pack["from"]["days_left"])
        self.assertEqual(by_id[pack["to"]["id"]]["days_left"], pack["to"]["days_left"])
        self.assertEqual([l["expires"] for l in pack["lots"]], sorted(l["expires"] for l in pack["lots"]))
        ship = [l for l in pack["lots"] if l["days_left"] > pack["rule_days"]]
        self.assertEqual(ship[0]["id"], pack["to"]["id"], "the first lot past the rule is the one Sam switches to")


if __name__ == "__main__":
    unittest.main()
