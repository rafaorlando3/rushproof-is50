"""Checks for selecting a Docker Desktop socket without contacting other engines."""
import os
from pathlib import Path
import subprocess
import unittest
from unittest import mock

from scripts import review_start


class DockerDesktopContextTests(unittest.TestCase):
    def setUp(self):
        self.home = Path("/fixture/is50-reviewer")
        self.start_patch(mock.patch.object(review_start.Path, "home", return_value=self.home))
        self.start_patch(mock.patch.dict(os.environ, {"DOCKER_HOST": "", "DOCKER_CONTEXT": ""}))
        self.docker = self.start_patch(mock.patch.object(review_start, "run"))
        self.socket = self.start_patch(mock.patch.object(review_start.Path, "is_socket", autospec=True))
        self.socket.return_value = False

    def start_patch(self, patch):
        self.addCleanup(patch.stop)
        return patch.start()

    def inspect_result(self, endpoint):
        self.docker.side_effect = [
            subprocess.CompletedProcess(["docker"], 0, stdout=endpoint + "\n"),
        ]

    def test_explicit_context_skips_discovery_and_preserves_a_configured_host(self):
        with mock.patch.dict(os.environ, {"DOCKER_HOST": "tcp://example.invalid:2376", "DOCKER_CONTEXT": "project-vps"}):
            self.assertEqual(review_start.select_docker_context("remote-demo"), "remote-demo")
            self.assertEqual(review_start.select_docker_context("default"), "default")
        self.socket.assert_not_called()
        self.docker.assert_not_called()

    def test_mac_or_linux_desktop_socket_uses_single_local_metadata_inspect(self):
        for relative in (".docker/run/docker.sock", ".docker/desktop/docker.sock"):
            with self.subTest(relative=relative):
                expected = self.home / relative
                self.socket.side_effect = lambda path: path == expected
                self.inspect_result(f"unix://{expected}")
                self.assertEqual(review_start.select_docker_context(None), "desktop-linux")
                self.assertEqual(
                    self.docker.call_args.args[0],
                    ["docker", "context", "inspect", "desktop-linux", "--format",
                     "{{.Endpoints.docker.Host}}"],
                )

    def test_selects_local_desktop_linux_even_when_project_vps_is_active_context(self):
        expected = self.home / ".docker/run/docker.sock"
        self.socket.side_effect = lambda path: path == expected
        self.inspect_result(f"unix://{expected}")
        with mock.patch.dict(os.environ, {"DOCKER_CONTEXT": "project-vps", "DOCKER_HOST": ""}):
            self.assertEqual(review_start.select_docker_context(None), "desktop-linux")
        self.assertEqual(
            [call.args[0] for call in self.docker.call_args_list],
            [["docker", "context", "inspect", "desktop-linux", "--format",
              "{{.Endpoints.docker.Host}}"]],
        )

    def test_remote_endpoint_named_desktop_linux_is_rejected(self):
        self.socket.return_value = True
        for remote in ("ssh://example.invalid", "tcp://example.invalid:2376"):
            with self.subTest(remote=remote), mock.patch.dict(os.environ, {"DOCKER_CONTEXT": "project-vps"}):
                self.inspect_result(remote)
                self.assertEqual(review_start.select_docker_context(None), "default")
        self.assertEqual(self.docker.call_count, 2)

    def test_unknown_local_socket_is_not_selected(self):
        self.socket.return_value = True
        self.inspect_result("unix:///tmp/other-docker.sock")
        self.assertEqual(review_start.select_docker_context(None), "default")
        self.assertEqual(self.docker.call_count, 1)

    def test_missing_desktop_linux_context_falls_back_to_default(self):
        self.socket.return_value = True
        self.docker.side_effect = subprocess.CalledProcessError(1, ["docker", "context", "inspect", "desktop-linux"])
        with mock.patch.dict(os.environ, {"DOCKER_CONTEXT": "project-vps"}):
            self.assertEqual(review_start.select_docker_context(None), "default")
        self.assertEqual(self.docker.call_count, 1)

    def test_missing_socket_does_not_call_docker_even_with_remote_docker_context(self):
        with mock.patch.dict(os.environ, {"DOCKER_CONTEXT": "project-vps"}):
            self.assertEqual(review_start.select_docker_context(None), "default")
        self.docker.assert_not_called()

    def test_metadata_timeout_falls_back_to_default(self):
        self.socket.return_value = True
        self.docker.side_effect = subprocess.TimeoutExpired(cmd=["docker"], timeout=3)
        self.assertEqual(review_start.select_docker_context(None), "default")
        self.assertEqual(self.docker.call_count, 1)

    def test_remote_docker_host_requires_explicit_target_even_with_a_local_socket(self):
        self.socket.return_value = True
        for endpoint in ("tcp://example.invalid:2376", "ssh://example.invalid"):
            with self.subTest(endpoint=endpoint), mock.patch.dict(
                os.environ, {"DOCKER_HOST": endpoint, "DOCKER_CONTEXT": "project-vps"},
            ):
                with self.assertRaisesRegex(RuntimeError, "DOCKER_HOST selects a nonlocal engine"):
                    review_start.select_docker_context(None)
        self.socket.assert_not_called()
        self.docker.assert_not_called()

    def test_local_host_override_remains_usable_even_with_desktop_socket_and_remote_context(self):
        self.socket.return_value = True
        for endpoint in ("unix:///custom/docker.sock", "npipe:////./pipe/docker_engine"):
            with self.subTest(endpoint=endpoint), mock.patch.dict(
                os.environ, {"DOCKER_HOST": endpoint, "DOCKER_CONTEXT": "project-vps"},
            ):
                self.assertEqual(review_start.select_docker_context(None), "default")
        self.socket.assert_not_called()
        self.docker.assert_not_called()


LINUX_SOCKET_DENIED = (
    "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: "
    'Get "http://%2Fvar%2Frun%2Fdocker.sock/v1.47/version": dial unix /var/run/docker.sock: connect: permission denied\n'
)
LINUX_SOCKET_DENIED_LEGACY = (
    "Got permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: "
    "Get http://%2Fvar%2Frun%2Fdocker.sock/v1.24/version: dial unix /var/run/docker.sock: connect: permission denied\n"
)
LINUX_ROOTLESS_DENIED = (
    "Cannot connect to the Docker daemon at unix:///run/user/1000/docker.sock: "
    "dial unix /run/user/1000/docker.sock: connect: permission denied\n"
)
WINDOWS_PIPE_DENIED = (
    'error during connect: Get "http://%2F%2F.%2Fpipe%2Fdocker_engine/v1.47/version": '
    "open //./pipe/docker_engine: Access is denied.\n"
)
LINUX_ENGINE_DOWN = "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n"
WINDOWS_ENGINE_DOWN = (
    'error during connect: Get "http://%2F%2F.%2Fpipe%2Fdocker_engine/v1.47/version": '
    "open //./pipe/docker_engine: The system cannot find the file specified. In the default daemon configuration "
    "on Windows, the docker client must be run with elevated privileges to connect. "
    "This error may also indicate that the docker daemon is not running.\n"
)
LOCAL_DOCKER = ["docker", "--context", "default"]
VERSION_COMMAND = ["version", "--format", "{{.Server.Version}}"]


class DockerAccessCheckTests(unittest.TestCase):
    """check_docker separates a refused account from a stopped engine without running Docker."""

    def setUp(self):
        self.start_patch(mock.patch.dict(os.environ, {"RUSHPROOF_REVIEW_SHORTCUT": ""}))
        self.start_patch(mock.patch.object(review_start, "which", return_value="/fixture/bin/docker"))
        self.run = self.start_patch(mock.patch.object(review_start, "run"))

    def start_patch(self, patch):
        self.addCleanup(patch.stop)
        return patch.start()

    def failing_version(self, stderr, docker=LOCAL_DOCKER):
        self.run.side_effect = subprocess.CalledProcessError(1, docker + VERSION_COMMAND, output="", stderr=stderr)

    def check(self, docker=LOCAL_DOCKER, context="default"):
        with self.assertRaises(RuntimeError) as raised:
            review_start.check_docker(docker, context)
        return str(raised.exception)

    def assert_no_leak(self, message, stderr):
        for fragment in ("/var/run", "/run/user", "docker.sock", "//./pipe", "http", "sudo"):
            self.assertNotIn(fragment, message)
        self.assertNotIn(stderr.strip(), message)

    def test_reachable_engine_passes_with_a_single_version_call(self):
        self.run.return_value = subprocess.CompletedProcess(LOCAL_DOCKER + VERSION_COMMAND, 0, stdout="27.3.1\n")
        self.assertIsNone(review_start.check_docker(LOCAL_DOCKER, "default"))
        self.run.assert_called_once_with(LOCAL_DOCKER + VERSION_COMMAND, capture_output=True, text=True, timeout=10)

    def test_refused_linux_socket_offers_approved_access_without_leaking_paths(self):
        for stderr in (LINUX_SOCKET_DENIED, LINUX_SOCKET_DENIED_LEGACY, LINUX_ROOTLESS_DENIED):
            with self.subTest(stderr=stderr[:40]):
                self.failing_version(stderr)
                message = self.check()
                self.assertIn("denied access to the Unix socket for the local Docker engine", message)
                self.assertIn("Use a Docker context approved for this account", message)
                self.assertIn("ask your administrator for access, then repeat the same start command", message)
                self.assertNotIn("Start Docker and", message)
                self.assertNotIn("docker group", message)
                self.assert_no_leak(message, stderr)

    def test_refused_windows_named_pipe_offers_approved_access(self):
        self.failing_version(WINDOWS_PIPE_DENIED)
        message = self.check()
        self.assertIn("denied access to the Windows named pipe for the local Docker engine", message)
        self.assertIn("ask your administrator for access", message)
        self.assertNotIn("Start Docker and", message)
        self.assert_no_leak(message, WINDOWS_PIPE_DENIED)

    def test_refused_socket_keeps_the_shortcut_retry_wording(self):
        self.failing_version(LINUX_SOCKET_DENIED)
        with mock.patch.dict(os.environ, {"RUSHPROOF_REVIEW_SHORTCUT": "1"}):
            message = self.check()
        self.assertIn("then open Start Holiday Rush.command again", message)
        self.assertNotIn("repeat the same start command", message)

    def test_refused_explicit_context_names_the_context_instead_of_the_local_engine(self):
        docker = ["docker", "--context", "lab-vm"]
        self.failing_version(LINUX_SOCKET_DENIED, docker)
        message = self.check(docker, "lab-vm")
        self.assertIn("the Docker engine of context 'lab-vm'", message)
        self.assertIn("ask your administrator for access", message)
        self.assertNotIn("local Docker engine", message)
        self.assertNotIn("pass --docker-context", message)

    def test_stopped_engine_keeps_the_existing_start_docker_message(self):
        for stderr in (LINUX_ENGINE_DOWN, WINDOWS_ENGINE_DOWN, "", None):
            with self.subTest(stderr=(stderr or "<none>")[:40]):
                self.failing_version(stderr)
                message = self.check()
                self.assertEqual(
                    message,
                    "Stopped during Docker check: the local Docker engine is unavailable. "
                    "Start Docker and retry the same start command.",
                )

    def test_windows_elevation_hint_for_a_missing_pipe_is_not_treated_as_refused_access(self):
        # The elevation sentence also appears when Docker Desktop is simply not running.
        self.assertIsNone(review_start.docker_access_denied(WINDOWS_ENGINE_DOWN))
        self.assertEqual(review_start.docker_access_denied(WINDOWS_PIPE_DENIED), "Windows named pipe")
        self.assertEqual(review_start.docker_access_denied(LINUX_SOCKET_DENIED), "Unix socket")
        self.assertIsNone(review_start.docker_access_denied("Access is denied."))
        self.assertIsNone(review_start.docker_access_denied("connect: permission denied"))

    def test_unavailable_explicit_context_keeps_the_existing_context_message(self):
        docker = ["docker", "--context", "lab-vm"]
        self.failing_version(LINUX_ENGINE_DOWN, docker)
        message = self.check(docker, "lab-vm")
        self.assertIn("Docker context 'lab-vm' is unavailable", message)
        self.assertIn("pass --docker-context <name>", message)

    def test_timeout_and_cli_errors_keep_the_existing_message_even_with_permission_text(self):
        for error in (
            subprocess.TimeoutExpired(LOCAL_DOCKER + VERSION_COMMAND, 10, stderr=LINUX_SOCKET_DENIED),
            PermissionError(13, "Permission denied", "/fixture/bin/docker"),
        ):
            with self.subTest(error=type(error).__name__):
                self.run.side_effect = error
                message = self.check()
                self.assertIn("the local Docker engine is unavailable. Start Docker and retry", message)
                self.assertNotIn("denied access", message)

    def test_missing_cli_is_reported_before_contacting_docker(self):
        with mock.patch.object(review_start, "which", return_value=None):
            message = self.check()
        self.assertIn("Docker CLI was not found", message)
        self.run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
