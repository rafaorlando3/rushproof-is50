"""SCO transport inside the derived image: same IRIS session, no Docker (Claude, IS50 one-click)."""

import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from sco import terminal
from sco.client import SCOSchemaError, SCONativeError
from sco.terminal import IN_CONTAINER_MARKER, TerminalConfig, TerminalSQLClient, verify_target

ROWS = ('IS50_SQL_ROW|{"ID":"lot-1","Quantity":3}\nIS50_SQL_ROW|{"ID":"lot-2","Quantity":5}\n'
        "IS50_SQL_DONE|2\n")


class Recorder:
    """Stands in for subprocess.run and keeps every argument list."""

    def __init__(self, stdout=ROWS, returncode=0, inspect="intersystems-50\n"):
        self.calls, self.stdout, self.returncode, self.inspect = [], stdout, returncode, inspect

    def __call__(self, argv, **options):
        self.calls.append((list(argv), options))
        if "inspect" in argv:
            return subprocess.CompletedProcess(argv, 0, stdout=self.inspect, stderr="")
        return subprocess.CompletedProcess(argv, self.returncode, stdout=self.stdout, stderr="")


class InstallDir:
    def __enter__(self):
        self.tmp = tempfile.TemporaryDirectory()
        return {IN_CONTAINER_MARKER: "intersystems-50", "ISC_PACKAGE_INSTALLDIR": self.tmp.name}

    def __exit__(self, *exc):
        self.tmp.cleanup()


def local_client(recorder, environ):
    with patch.object(terminal.subprocess, "run", recorder), patch.dict(terminal.os.environ, environ, clear=True), \
            patch.object(terminal.shutil, "which", lambda name: "/usr/irissys/bin/iris" if name == "iris" else None):
        client = TerminalSQLClient(TerminalConfig.in_container())
        return client, client.query("SELECT ID, Quantity FROM SC_Data.Lot WHERE Site = ?", ["LOC-WARE-001"])


class TransportTests(unittest.TestCase):
    def test_docker_transport_keeps_the_previous_commands(self):
        recorder = Recorder()
        with patch.object(terminal.subprocess, "run", recorder):
            client = TerminalSQLClient(TerminalConfig("default", "is50-sco-proof"))
            rows = client.query("SELECT 1 AS one")
        self.assertEqual(rows, [{"ID": "lot-1", "Quantity": 3}, {"ID": "lot-2", "Quantity": 5}])
        inspect, session = (argv for argv, _ in recorder.calls)
        self.assertEqual(inspect, ["docker", "--context", "default", "inspect", "--format",
                                   '{{index .Config.Labels "org.odin.workspace"}}', "is50-sco-proof"])
        self.assertEqual(session, ["docker", "--context", "default", "exec", "-i", "is50-sco-proof",
                                   "iris", "session", "IRIS", "-U", "SC"])
        self.assertEqual(client.config.safe_endpoint, "docker://default/is50-sco-proof/iris-session")

    def test_local_transport_runs_iris_directly_and_never_docker(self):
        recorder = Recorder()
        with InstallDir() as environ:
            client, rows = local_client(recorder, environ)
        self.assertEqual(rows[1], {"ID": "lot-2", "Quantity": 5})
        self.assertEqual([argv for argv, _ in recorder.calls], [["iris", "session", "IRIS", "-U", "SC"]])
        argv, options = recorder.calls[0]
        self.assertNotIn("shell", options)
        self.assertIn('"LOC-WARE-001"', options["input"])
        self.assertNotIn("docker", [arg for argv, _ in recorder.calls for arg in argv])
        self.assertEqual(client.config.safe_endpoint, "local://iris-session/SC")

    def test_local_transport_refuses_outside_the_is50_image_with_the_reason(self):
        with InstallDir() as environ:
            cases = [
                ({**environ, IN_CONTAINER_MARKER: ""}, "iris", "is not set"),
                ({**environ, IN_CONTAINER_MARKER: "other"}, "iris", "is not set"),
                (environ, None, "iris command"),
                ({**environ, "ISC_PACKAGE_INSTALLDIR": "/does/not/exist"}, "iris", "installation directory"),
                ({IN_CONTAINER_MARKER: "intersystems-50"}, "iris", "installation directory"),
            ]
            for env, iris, reason in cases:
                with self.subTest(reason=reason, env=env):
                    with self.assertRaisesRegex(SCOSchemaError, reason):
                        verify_target(TerminalConfig.in_container(), environ=env,
                                      which=lambda name, iris=iris: iris and "/usr/irissys/bin/iris")

    def test_docker_transport_still_refuses_an_unlabelled_container(self):
        with patch.object(terminal.subprocess, "run", Recorder(inspect="\n")):
            with self.assertRaisesRegex(SCOSchemaError, "isolated InterSystems #50"):
                TerminalSQLClient(TerminalConfig("default", "someone-else"))

    def test_both_transports_share_the_same_safety_and_error_rules(self):
        with InstallDir() as environ:
            for broken, reason in ((Recorder(stdout="IS50_SQL_DONE|3\n"), "complete result"),
                                   (Recorder(stdout="<UNDEFINED>x\nIS50_SQL_DONE|0\n"), "complete result"),
                                   (Recorder(returncode=1), "complete result")):
                with self.subTest(reason=reason), self.assertRaisesRegex(SCONativeError, reason):
                    local_client(broken, environ)
            with patch.object(terminal.subprocess, "run", Recorder()), \
                    patch.dict(terminal.os.environ, environ, clear=True), \
                    patch.object(terminal.shutil, "which", lambda name: "/usr/irissys/bin/iris"):
                client = TerminalSQLClient(TerminalConfig.in_container())
                with self.assertRaisesRegex(ValueError, "SELECT queries only"):
                    client.query("DELETE FROM SC_Data.Lot")
                with self.assertRaisesRegex(ValueError, "single-line"):
                    client.query("SELECT 1 AS one", ["two\nlines"])

    def test_config_validates_transport_namespace_and_context(self):
        with self.assertRaisesRegex(ValueError, "Unknown SCO transport"):
            TerminalConfig("default", transport="ssh")
        with self.assertRaisesRegex(ValueError, "namespace"):
            TerminalConfig("default", namespace="SC; halt")
        with self.assertRaisesRegex(ValueError, "Docker context"):
            TerminalConfig(None)
        self.assertEqual(TerminalConfig.in_container("%SYS").session_command(), ["iris", "session", "IRIS", "-U", "%SYS"])
        self.assertEqual(TerminalConfig("ctx", "c").command("iris", "qlist", "IRIS"),
                         ["docker", "--context", "ctx", "exec", "c", "iris", "qlist", "IRIS"])
        self.assertEqual(TerminalConfig.in_container().command("iris", "qlist", "IRIS"), ["iris", "qlist", "IRIS"])
        with self.assertRaisesRegex(ValueError, "non-empty"):
            TerminalConfig.in_container().command("iris", "")


class CommandLineTests(unittest.TestCase):
    def run_main(self, argv, environ=None):
        seen = {}

        def fake_extract(client, **options):
            seen["config"] = client.config
            seen["options"] = options
            return {"orders": [{"id": "b"}, {"id": "a"}], "lots": []}, {"mode": "sco_native"}

        environ = environ or {}
        out = io.StringIO()
        with patch.object(sys, "argv", ["sco.terminal", *argv]), patch.object(terminal.subprocess, "run", Recorder()), \
                patch.object(terminal, "extract_snapshot_from_sco", fake_extract), \
                patch.dict(terminal.os.environ, environ, clear=True), \
                patch.object(terminal.shutil, "which", lambda name: "/usr/irissys/bin/iris"), redirect_stdout(out):
            terminal.main()
        return seen, json.loads(out.getvalue())

    def test_default_command_line_is_unchanged(self):
        seen, snapshot = self.run_main(["--orders", "1"])
        self.assertEqual((seen["config"].transport, seen["config"].docker_context, seen["config"].container),
                         ("docker", "default", "is50-sco-proof"))
        self.assertEqual(seen["options"], {"as_of": "2026-12-11", "risk_through": "2027-01-31",
                                           "warehouse_id": "LOC-WARE-001"})
        self.assertEqual(snapshot["source"]["cohort"]["selected_orders"], 1)

    def test_in_container_flag_selects_the_local_transport(self):
        with InstallDir() as environ:
            seen, _ = self.run_main(["--in-container"], environ)
        self.assertEqual(seen["config"], TerminalConfig.in_container())

    def test_in_container_cannot_be_mixed_with_docker_options(self):
        with redirect_stdout(io.StringIO()), patch("sys.stderr", io.StringIO()), self.assertRaises(SystemExit):
            self.run_main(["--in-container", "--docker-context", "default"])


if __name__ == "__main__":
    unittest.main()
