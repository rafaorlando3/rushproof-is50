"""Exercise offline launch policy without contacting an external Docker engine."""

from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts import review_start


ROOT = Path(__file__).resolve().parents[1]
DOCKER = ["docker", "--context", "reviewer test"]


@unittest.skipUnless(os.name == "posix", "fake executable tests use POSIX paths")
class OfflineEntryTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.log = self.root / "commands.jsonl"
        self.dataset = self.root / "dataset"
        self.dataset.mkdir()
        # Run the executable shims under the same interpreter as the launcher.
        (self.root / "python3").symlink_to(sys.executable)
        program = """#!/usr/bin/env python3
import json
import os
from pathlib import Path
import sys

name = Path(sys.argv[0]).name
with open(os.environ["IS50_TEST_COMMAND_LOG"], "a", encoding="utf-8") as stream:
    stream.write(json.dumps([name, *sys.argv[1:]]) + "\\n")
if name == "docker" and sys.argv[3:4] == ["version"]:
    print("24.0")
    raise SystemExit(0)
raise SystemExit(99)
"""
        for name in ("docker", "git"):
            path = self.root / name
            path.write_text(program)
            path.chmod(0o700)

    def launch(self, *args):
        env = os.environ | {
            "PATH": str(self.root) + os.pathsep + os.environ.get("PATH", ""),
            "IS50_TEST_COMMAND_LOG": str(self.log),
        }
        return subprocess.run(
            [sys.executable, "-m", "scripts.review_start", "--docker-context", DOCKER[-1], *args],
            cwd=ROOT, env=env, capture_output=True, text=True, timeout=15,
        )

    def test_requires_explicit_dataset_before_any_external_command(self):
        result = self.launch("--offline")
        self.assertEqual(result.returncode, 2)
        self.assertIn("--offline requires --dataset", result.stderr)
        self.assertFalse(self.log.exists())

    def test_missing_image_only_checks_engine_and_pinned_image(self):
        result = self.launch("--offline", "--dataset", str(self.dataset))
        self.assertEqual(result.returncode, 1)
        self.assertIn("Stopped during offline image check", result.stderr)
        self.assertIn("If the image is missing, run docker --context 'reviewer test' pull", result.stderr)
        self.assertIn("repeat the same --offline command", result.stderr)
        self.assertIn(review_start.IMAGE, result.stderr)
        commands = [json.loads(line) for line in self.log.read_text().splitlines()]
        self.assertEqual(commands, [
            DOCKER + ["version", "--format", "{{.Server.Version}}"],
            DOCKER + ["image", "inspect", review_start.IMAGE],
        ])


class OfflineLaunchPolicyTests(unittest.TestCase):
    def test_timeout_verifying_created_volume_still_attempts_owner_gated_cleanup(self):
        with (
            TemporaryDirectory() as dataset,
            patch.object(sys, "argv", ["review_start", "--docker-context", DOCKER[-1], "--dataset", dataset]),
            patch.object(review_start, "check_docker"),
            patch.object(review_start, "build_inventory_seed", return_value=b"seed"),
            patch.object(review_start, "create_prepared_volume",
                         side_effect=subprocess.TimeoutExpired(["docker", "volume", "inspect"], 12)) as create_volume,
            patch.object(review_start, "prepare_storage") as initialize_volume,
            patch.object(review_start, "remove_prepared_volume") as clean_volume,
            redirect_stdout(io.StringIO()),
            redirect_stderr(io.StringIO()),
            self.assertRaises(SystemExit) as error,
        ):
            review_start.main()
        self.assertEqual(error.exception.code, 1)
        clean_volume.assert_called_once_with(*create_volume.call_args.args)
        initialize_volume.assert_not_called()

    def test_failed_storage_initialization_cleans_the_owned_volume_before_runtime_start(self):
        with (
            TemporaryDirectory() as dataset,
            patch.object(sys, "argv", ["review_start", "--docker-context", DOCKER[-1], "--dataset", dataset]),
            patch.object(review_start, "check_docker"),
            patch.object(review_start, "build_inventory_seed", return_value=b"seed"),
            patch.object(review_start, "create_prepared_volume") as create_volume,
            patch.object(review_start, "prepare_storage", side_effect=RuntimeError("storage interrupted")),
            patch.object(review_start, "remove_prepared_volume") as clean_volume,
            patch.object(review_start, "run") as run,
            redirect_stdout(io.StringIO()),
            redirect_stderr(io.StringIO()) as stderr,
            self.assertRaises(SystemExit) as error,
        ):
            review_start.main()
        self.assertEqual(error.exception.code, 1)
        self.assertIn("storage interrupted", stderr.getvalue())
        clean_volume.assert_called_once_with(*create_volume.call_args.args)
        run.assert_not_called()

    def test_cached_mode_uses_selected_context_and_never_pulls(self):
        for offline in (False, True):
            with (
                self.subTest(offline=offline),
                TemporaryDirectory() as dataset,
                patch.object(sys, "argv", [
                    "review_start", "--verify-only", "--docker-context", DOCKER[-1], "--dataset", dataset,
                    *(["--offline"] if offline else []),
                ]),
                patch.object(review_start, "check_docker") as check_engine,
                patch.object(review_start, "build_inventory_seed", return_value=b"seed"),
                patch.object(review_start, "create_prepared_volume") as create_volume,
                patch.object(review_start, "prepare_storage") as initialize_volume,
                patch.object(review_start, "remove_prepared_volume") as clean_volume,
                patch.object(review_start, "prepare_image") as derive_image,
                patch.object(review_start, "run") as run,
                patch.object(review_start, "wait_for_sco"),
                patch.object(review_start, "prepare", return_value=(None, None, None, None)),
                redirect_stdout(io.StringIO()) as stdout,
            ):
                review_start.main()
                check_engine.assert_called_once_with(DOCKER, DOCKER[-1])
                _, volume, owner = create_volume.call_args.args
                initialize_volume.assert_called_once_with(DOCKER, review_start.IMAGE, owner,
                                                           offline=offline, volume_name=volume)
                clean_volume.assert_called_once_with(DOCKER, volume, owner)
                derive_image.assert_not_called()
                commands = [call.args[0] for call in run.call_args_list]
                for command in commands:
                    self.assertEqual(command[:3], DOCKER)
                self.assertEqual([command[3] for command in commands],
                                 ["image", "run", "exec", "rm"] if offline else ["run", "exec", "rm"])
                launch, diagnostic, remove = commands[-3:]
                self.assertEqual(diagnostic,
                                 DOCKER + ["exec", launch[launch.index("--name") + 1], "iris", "qlist", "IRIS"])
                self.assertIn("--pull=never", launch)
                launch_options = run.call_args_list[-3].kwargs
                self.assertEqual(launch_options["timeout"], 360)
                self.assertEqual(launch_options["stdout"], subprocess.PIPE)
                self.assertNotIn("stderr", launch_options)
                self.assertNotIn("capture_output", launch_options)
                self.assertEqual(launch[launch.index("--network") + 1], "none")
                self.assertIn(f"type=volume,source={volume},target=/proof,volume-nocopy", launch)
                self.assertIn("ISC_DATA_DIRECTORY=/proof/durable", launch)
                self.assertEqual(launch[-1], review_start.IMAGE)
                self.assertEqual(remove, DOCKER + ["rm", "-f", "-v", launch[launch.index("--name") + 1]])
                self.assertIn("Verified fresh SCO import", stdout.getvalue())


    def test_incomplete_dataset_stops_before_running_container(self):
        with (
            TemporaryDirectory() as dataset,
            patch.object(sys, "argv", ["review_start", "--offline", "--dataset", dataset]),
            patch.object(review_start, "check_docker"),
            patch.object(review_start, "run", side_effect=[
                None, subprocess.CalledProcessError(1, ["build inventory"]),
            ]) as run,
            redirect_stdout(io.StringIO()),
            redirect_stderr(io.StringIO()) as stderr,
            self.assertRaises(SystemExit) as error,
        ):
            review_start.main()
        self.assertEqual(error.exception.code, 1)
        self.assertIn("Could not validate the inventory CSV files", stderr.getvalue())
        commands = [call.args[0] for call in run.call_args_list]
        self.assertEqual(commands[0][3:], ["image", "inspect", review_start.IMAGE])
        self.assertEqual(commands[1][:2], [sys.executable, "scripts/load_crunchco.py"])
