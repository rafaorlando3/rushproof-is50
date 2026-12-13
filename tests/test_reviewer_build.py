"""Check source identity against changes, independent roots and path aliases."""
from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from rushproof.reviewer_build import ROUTE_DATA, asset_identities, build_manifest, reviewer_manifest, snapshot_identity

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = "operator/arrival-example.json"
DOCK = "operator/dock-example.json"
IDENTITY = "operator/dock-identity.json"
ROUTES = {
    "/triage.js": ("triage.js", "text/javascript"),
    "/arrival-example.js": ("arrival-example.js", "text/javascript"),
    "/arrival-example.css": ("arrival-example.css", "text/css"),
}
OLD_ROUTES = {"/triage.js": ROUTES["/triage.js"]}


def lean_source(root, *, example=True, route=True):
    """A minimal legitimate tree: empty SCO source directory and no optional weather or public-case fixtures."""
    (root / "operator").mkdir(parents=True)
    (root / "rushproof").mkdir()
    (root / "scripts").mkdir()
    (root / "sco" / "iris").mkdir(parents=True)
    (root / "operator" / "triage.js").write_bytes(b"triage")
    (root / "rushproof" / "plan.py").write_bytes(b"PLAN = 1\n")
    (root / "scripts" / "verify_arrival_example.py").write_bytes(b"print('ok')\n")
    if route:
        (root / DOCK).write_bytes(b'{"simulation_only":true}\n')
        (root / IDENTITY).write_bytes(b'{"simulation_only":true,"release_allowed":false}\n')
        (root / "operator" / "arrival-example.js").write_bytes(b"example")
        (root / "operator" / "arrival-example.css").write_bytes(b"style")
    if example:
        (root / EXAMPLE).write_bytes(b'{"simulation":true}\n')
    return root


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


class ArrivalExampleIdentityTests(unittest.TestCase):
    def manifest(self, root, routes=ROUTES):
        return reviewer_manifest(root, routes)

    def test_repository_identity_covers_the_pinned_example_served_by_the_route(self):
        from scripts.serve_triage import ARRIVAL_EXAMPLE_SHA256, ASSETS
        self.assertIn(EXAMPLE, ROUTE_DATA["/arrival-example.js"])
        self.assertIn("/arrival-example.js", ASSETS)
        manifest = reviewer_manifest(ROOT, ASSETS)
        by_path = {entry["path"]: entry["sha256"] for entry in manifest["files"]}
        self.assertEqual(by_path[EXAMPLE], ARRIVAL_EXAMPLE_SHA256)
        self.assertNotIn("absent", manifest)
        # The public asset map stays keyed by served routes only.
        self.assertEqual(set(asset_identities(manifest, ASSETS)), set(ASSETS))

    def test_dock_data_belongs_to_arrival_script_and_changes_identity(self):
        from scripts.serve_triage import ASSETS, DOCK_EXAMPLE_SHA256

        source = reviewer_manifest(ROOT, ASSETS)
        by_path = {entry["path"]: entry["sha256"] for entry in source["files"]}
        self.assertEqual(by_path[DOCK], DOCK_EXAMPLE_SHA256)
        with TemporaryDirectory() as directory:
            root = lean_source(Path(directory))
            complete = self.manifest(root)
            (root / DOCK).write_bytes(b"{}")
            changed = self.manifest(root)
            (root / DOCK).unlink()
            missing = self.manifest(root)
            self.assertEqual(missing["absent"], [DOCK])
            self.assertEqual(len({x["sha256"] for x in (complete, changed, missing)}), 3)
            self.assertNotIn("absent", self.manifest(root, OLD_ROUTES))

    def test_dock_identity_data_belongs_to_arrival_script_and_changes_identity(self):
        from scripts.serve_triage import ASSETS, DOCK_IDENTITY_SHA256

        self.assertIn(IDENTITY, ROUTE_DATA["/arrival-example.js"])
        source = reviewer_manifest(ROOT, ASSETS)
        by_path = {entry["path"]: entry["sha256"] for entry in source["files"]}
        self.assertEqual(by_path[IDENTITY], DOCK_IDENTITY_SHA256)
        self.assertNotIn("absent", source)
        with TemporaryDirectory() as directory:
            root = lean_source(Path(directory))
            complete = self.manifest(root)
            (root / IDENTITY).write_bytes(b'{"simulation_only":true,"release_allowed":true}\n')
            changed = self.manifest(root)
            self.assertEqual([a["path"] for a, b in zip(complete["files"], changed["files"]) if a != b], [IDENTITY])
            (root / IDENTITY).unlink()
            missing = self.manifest(root)
            self.assertEqual(missing["absent"], [IDENTITY])
            self.assertEqual(len({x["sha256"] for x in (complete, changed, missing)}), 3)
            # Served asset identities do not move: only the startup identity names the missing data.
            self.assertEqual(asset_identities(missing, ROUTES), asset_identities(complete, ROUTES))
            self.assertNotIn("absent", self.manifest(root, OLD_ROUTES))

    def test_tampered_or_removed_example_changes_identity_without_failing(self):
        with TemporaryDirectory() as directory:
            root = lean_source(Path(directory))
            complete = self.manifest(root)
            self.assertIn(EXAMPLE, [entry["path"] for entry in complete["files"]])
            (root / EXAMPLE).write_bytes(b'{"simulation":true} \n')
            tampered = self.manifest(root)
            self.assertNotEqual(tampered["sha256"], complete["sha256"])
            changed = [a["path"] for a, b in zip(complete["files"], tampered["files"]) if a != b]
            self.assertEqual(changed, [EXAMPLE])
            (root / EXAMPLE).unlink()
            removed = self.manifest(root)
            self.assertEqual(removed["absent"], [EXAMPLE])
            self.assertNotIn(EXAMPLE, [entry["path"] for entry in removed["files"]])
            self.assertNotIn(removed["sha256"], {complete["sha256"], tampered["sha256"]})
            self.assertEqual(asset_identities(removed, ROUTES), asset_identities(complete, ROUTES))

    def test_directory_or_escaping_link_counts_as_missing(self):
        with TemporaryDirectory() as directory:
            parent = Path(directory)
            outside = parent / "outside.json"
            outside.write_bytes(b'{"simulation":true}\n')
            root = lean_source(parent / "zip", example=False)
            missing = self.manifest(root)
            (root / EXAMPLE).symlink_to(outside)
            self.assertEqual(self.manifest(root), missing)
            (root / EXAMPLE).unlink()
            (root / EXAMPLE).mkdir()
            self.assertEqual(self.manifest(root), missing)

    def test_complete_incomplete_and_older_packages_are_distinct(self):
        with TemporaryDirectory() as directory:
            parent = Path(directory)
            complete = self.manifest(lean_source(parent / "complete"))
            incomplete = self.manifest(lean_source(parent / "incomplete", example=False))
            older = self.manifest(lean_source(parent / "older", example=False, route=False), OLD_ROUTES)
            self.assertEqual(len({complete["sha256"], incomplete["sha256"], older["sha256"]}), 3)
            self.assertNotIn("absent", older)
            # An older package keeps exactly the identity the previous selection produced.
            legacy = build_manifest(parent / "older", ["operator/triage.js", "rushproof/plan.py",
                                                       "scripts/verify_arrival_example.py"])
            self.assertEqual(older, legacy)

    def test_partial_route_map_does_not_require_or_select_the_example(self):
        with TemporaryDirectory() as directory:
            root = lean_source(Path(directory))
            partial = self.manifest(root, OLD_ROUTES)
            self.assertNotIn(EXAMPLE, [entry["path"] for entry in partial["files"]])
            self.assertNotIn("absent", partial)
            (root / EXAMPLE).unlink()
            self.assertEqual(self.manifest(root, OLD_ROUTES), partial)

    def test_missing_sco_source_directory_is_still_rejected(self):
        with TemporaryDirectory() as directory:
            root = lean_source(Path(directory))
            (root / "sco" / "iris").rmdir()
            with self.assertRaises(FileNotFoundError):
                self.manifest(root)

    def test_cli_sources_change_identity(self):
        with TemporaryDirectory() as directory:
            root = lean_source(Path(directory))
            before = self.manifest(root)["sha256"]
            (root / "scripts" / "verify_arrival_example.py").write_bytes(b"print('changed')\n")
            edited = self.manifest(root)["sha256"]
            (root / "scripts" / "new_check.py").write_bytes(b"")
            added = self.manifest(root)["sha256"]
            self.assertEqual(len({before, edited, added}), 3)

    def test_absent_entries_are_validated(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "a").write_bytes(b"x")
            self.assertEqual(build_manifest(root, ["a"], absent=["b", "b"])["absent"], ["b"])
            self.assertEqual(build_manifest(root, ["a"], absent=[]), build_manifest(root, ["a"]))
            for absent in (["a"], ["A"], ["../b"], ["/b"], "b"):
                with self.subTest(absent=absent), self.assertRaises(ValueError):
                    build_manifest(root, ["a"], absent=absent)


if __name__ == "__main__":
    unittest.main()
