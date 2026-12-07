"""Check source identity against changes, independent roots and path aliases."""
from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from rushproof.reviewer_build import build_manifest, snapshot_identity


class ReviewerBuildTests(unittest.TestCase):
    def test_roots_selection_order_and_metadata_do_not_change_identity(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            left, right = root / "left", root / "right"
            for folder in (left, right):
                folder.mkdir()
                (folder / "a").write_bytes(b"hello")
                (folder / "b").write_bytes(b"warn\r\n")
            os.utime(right / "a", (1, 1))
            expected = build_manifest(left, ["b", "a"])
            self.assertEqual(build_manifest(right, ["a", "b"]), expected)
            self.assertEqual(expected["files"], [
                {"path": "a", "sha256": sha256(b"hello").hexdigest()},
                {"path": "b", "sha256": sha256(b"warn\r\n").hexdigest()},
            ])
            body = {key: value for key, value in expected.items() if key != "sha256"}
            data = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
            self.assertEqual(expected["sha256"], sha256(data).hexdigest())
            (right / "b").write_bytes(b"warn\n")
            self.assertNotEqual(build_manifest(right, ["a", "b"])["sha256"], expected["sha256"])

    def test_reject_escape_alias_duplicate_and_nonfile(self):
        with TemporaryDirectory() as directory:
            parent = Path(directory)
            root = parent / "project"
            root.mkdir()
            (root / "a").write_bytes(b"sample")
            (root / "out").symlink_to(parent)
            for invalid in (
                [], ["a", "A"], ["a", "a"], ["./a"], ["a/../a"],
                ["/etc/hosts"], ["C:/file"], ["a\\file"], ["out"], ["missing"],
            ):
                with self.subTest(invalid=invalid), self.assertRaises((ValueError, FileNotFoundError)):
                    build_manifest(root, invalid)

    def test_snapshot_identity_ignores_only_source_transport(self):
        snapshot = {"source": {"endpoint": "local-a"}, "orders": [{"id": "A"}], "lots": []}
        identical = {**snapshot, "source": {"endpoint": "local-b"}}
        changed = {**snapshot, "orders": [{"id": "B"}]}
        self.assertEqual(snapshot_identity(snapshot), snapshot_identity(identical))
        self.assertNotEqual(snapshot_identity(snapshot), snapshot_identity(changed))


if __name__ == "__main__":
    unittest.main()
