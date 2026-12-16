import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path

from scripts.monday_decisions import main
from tests.test_monday_decisions import SNAPSHOT, dataset


def needs_b(report):
    rows = [row["decision"] for row in report["decisions"] if row["order_id"] == "needs-b"]
    if len(rows) != 1:
        raise AssertionError("needs-b")
    return rows[0]


def hashes(snapshot, folder):
    return {
        "snapshot_sha256": hashlib.sha256(snapshot.read_bytes()).hexdigest(),
        **{name: hashlib.sha256((folder / name).read_bytes()).hexdigest()
           for name in ("supplyShipments.csv", "supplyShipmentLines.csv")},
    }


class ReplayIdentityTest(unittest.TestCase):
    def test_same_process_rebinds_each_csv(self):
        changes = (
            ("supplyShipments.csv", b"2026-12-14", b"2026-12-24"),
            ("supplyShipmentLines.csv", b",B,5,Each", b",Z,5,Each"),
        )
        with tempfile.TemporaryDirectory() as tmp:
            root, folder = Path(tmp), Path(tmp) / "in"
            folder.mkdir()
            dataset(folder)
            snapshot, output = root / "snapshot.json", root / "out.json"
            snapshot.write_text(json.dumps(SNAPSHOT), encoding="utf-8")
            argv = [str(snapshot), str(folder), str(output)]
            for name, old, new in changes:
                with self.subTest(name=name):
                    path = folder / name
                    original = path.read_bytes()
                    self.assertEqual((original.count(old), len(old)), (1, len(new)))
                    stamp, size = path.stat().st_mtime_ns, path.stat().st_size
                    seen, marks = [], []
                    for raw in (original, original.replace(old, new, 1), original):
                        path.write_bytes(raw)
                        os.utime(path, ns=(stamp, stamp))
                        self.assertEqual((path.stat().st_size, path.stat().st_mtime_ns), (size, stamp))
                        self.assertEqual(main(argv), 0)
                        report = json.loads(output.read_text(encoding="utf-8"))
                        seen.append(needs_b(report))
                        self.assertEqual(report["inputs"], hashes(snapshot, folder))
                        marks.append(report["report_sha256"])
                    self.assertEqual(seen, ["conditional", "held", "conditional"])
                    self.assertEqual(marks[0], marks[2])
                    self.assertNotEqual(marks[0], marks[1])


if __name__ == "__main__":
    unittest.main()
