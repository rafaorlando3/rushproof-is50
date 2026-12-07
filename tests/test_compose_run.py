"""Verify restart and failure handling for the container bootstrap."""

import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import compose_run
from scripts import compose_status


class ComposeBootstrapTests(unittest.TestCase):
    def test_verified_bootstrap_reuses_its_artifacts_and_same_private_password(self):
        def prepare(docker, container, dataset, config, env, runtime, **options):
            self.assertIsNone(docker)
            self.assertEqual(config, ("--docker-context", "compose", "--container", "rushproof-is50"))
            self.assertEqual(options["seed"], b"verified seed")
            self.assertEqual(env["SCO_LOT_PASSWORD"], (runtime / "lot-password").read_text())
            (runtime / "workqueue-verified.json").write_text(json.dumps({
                "monday_forecast": {}, "monday_group_input": {},
            }))

        with (tempfile.TemporaryDirectory() as path, patch.dict(os.environ),
              patch.object(compose_run, "RUNTIME", Path(path)),
              patch.object(compose_run, "prepare", side_effect=prepare) as bootstrap,
              patch.object(compose_run, "build_inventory_seed", return_value=b"verified seed")):
            first = compose_run.verified_catalogs()
            secret = os.environ.pop("SCO_LOT_PASSWORD")
            self.assertEqual((Path(path) / "lot-password").stat().st_mode & 0o777, 0o600)
            self.assertEqual(compose_run.verified_catalogs(), first)
            self.assertEqual(os.environ["SCO_LOT_PASSWORD"], secret)
            self.assertEqual(bootstrap.call_count, 1)

    def test_failed_bootstrap_cannot_repeat_the_import_over_partial_state(self):
        with (tempfile.TemporaryDirectory() as path, patch.dict(os.environ),
              patch.object(compose_run, "RUNTIME", Path(path)),
              patch.object(compose_run, "prepare", side_effect=RuntimeError("import failed")) as bootstrap,
              patch.object(compose_run, "build_inventory_seed", return_value=b"verified seed")):
            with self.assertRaisesRegex(RuntimeError, "import failed"):
                compose_run.verified_catalogs()
            with self.assertRaisesRegex(RuntimeError, "docker compose down"):
                compose_run.verified_catalogs()
            self.assertFalse((Path(path) / "bootstrap-complete").exists())
            self.assertEqual(bootstrap.call_count, 1)

    def test_native_startup_failure_is_durable_and_visible_to_the_launcher(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with (patch.object(compose_run, "RUNTIME", root),
                  patch.object(compose_status, "RUNTIME", root),
                  patch.object(compose_run, "require_isolation"),
                  patch.object(compose_run, "await_native_sco", side_effect=RuntimeError("SCO did not start")),
                  patch.object(compose_run, "verified_catalogs") as import_catalogs):
                self.assertEqual(compose_run.main(), 1)
                import_catalogs.assert_not_called()
                self.assertEqual(compose_status.status(), "FAILED SCO did not start")

    def test_native_state_requires_a_running_iris_instance_and_reports_alerts(self):
        for output, expected in [
            ("IRIS^home^1^down^x^x^x^x^okay", "starting"),
            ("IRIS^home^1^running, since^x^x^x^x^warn", "ready"),
            ("IRIS^home^1^running^x^x^x^x^alert", "alert"),
        ]:
            with self.subTest(expected=expected), patch("scripts.compose_status.subprocess.run") as command:
                command.return_value.stdout = output
                self.assertEqual(compose_status.iris_state(), expected)
