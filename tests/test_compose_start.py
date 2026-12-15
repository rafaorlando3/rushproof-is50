"""Exercise the Docker-only POSIX launcher and its setup page contract without a Docker engine.

Each test copies the launcher and the installer folder into a temporary project, puts a fake
docker (and fake uname, id, open helpers) first on a PATH that holds only the standard tools the
launcher uses, and reads back the terminal output, the Docker calls and installer/state/status.js.
"""

import base64
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import subprocess
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]
# macOS runs the launcher with bash 3.2 in POSIX mode; RUSHPROOF_TEST_SHELL="bash --posix" checks that too.
SHELL = os.environ.get("RUSHPROOF_TEST_SHELL", "/bin/sh").split()
TOOLS = ("cat", "mkdir", "mv", "rm", "date", "tail", "awk", "base64", "tr", "wc", "stat", "sleep",
         "grep", "tee", "mktemp", "sh", "sed", "dirname")

FAKE_DOCKER = r"""#!/bin/sh
printf '%s\n' "$*" >> "$CALLS"
count() { n=$(cat "$CALLS.$1" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$CALLS.$1"; echo "$n"; }
case "$1:$2" in
    context:inspect)
        if [ "$CASE" = remote ]; then echo ssh://other-engine; else echo unix:///docker.sock; fi ;;
    info:--format)
        if [ "$CASE" = offline ]; then exit 1; fi
        if [ "$CASE" = offline-then-online ] && [ ! -f "$CALLS.online" ]; then exit 1; fi
        if [ "$CASE" = windows ]; then echo windows; else echo linux; fi ;;
    compose:ps)
        if [ "$CASE" = running ] || [ -f "$CALLS.up" ] && [ "$CASE" != container-stopped ]; then echo container-id; fi ;;
    compose:run)
        echo 'preflight Pulling'
        case "$CASE" in
            port) echo 'Error response from daemon: Bind for 127.0.0.1:8762 failed: port is already allocated' >&2; exit 1 ;;
            disk) echo 'Docker storage needs at least 11 GiB free before downloading SCO.' >&2; exit 1 ;;
            preflight-offline) echo 'Error response from daemon: Get "https://registry-1.docker.io/v2/": dial tcp: lookup registry-1.docker.io: no such host' >&2; exit 1 ;;
        esac
        echo 'Docker storage and local port 8762 passed preflight.' ;;
    compose:build)
        echo '#5 [rushproof stage-1 1/8] FROM containers.intersystems.com/intersystems/supplychainorchestrator-community'
        printf 'progress \033[1m10%%\033[0m\rprogress 90%%\r\n'
        echo "context $HOME/RushProof"
        case "$CASE" in
            download) echo 'failed to download pinned SCO image' >&2; exit 1 ;;
            pull-network) echo 'failed to copy: httpReadSeeker: failed open: unexpected EOF' >&2; exit 1 ;;
            build-disk) echo 'write /var/lib/docker/tmp: no space left on device' >&2; exit 1 ;;
        esac
        echo ' rushproof  Built' ;;
    compose:up)
        : > "$CALLS.up"
        echo ' Container rushproof-is50-rushproof-1  Started' ;;
    compose:exec)
        n=$(count exec)
        case "$CASE" in
            native-failure) echo 'FAILED Official SCO inventory could not load.' ;;
            container-stopped) exit 1 ;;
            timeout) echo 'STARTING data' ;;
            *) case "$n" in 1) echo 'STARTING sco' ;; 2) echo 'STARTING data' ;; 3) echo 'STARTING panel' ;; *) echo READY ;; esac ;;
        esac ;;
    compose:port)
        if [ "$CASE" = port-mismatch ]; then echo 0.0.0.0:8762; else echo 127.0.0.1:8762; fi ;;
    compose:logs) echo 'rushproof-1  | RushProof setup failed: container exited' ;;
esac
"""


def status_of(project):
    text = (project / "installer" / "state" / "status.js").read_text()
    match = re.fullmatch(r"window\.rushproofInstall&&window\.rushproofInstall\((\{.*\})\);\n", text, re.S)
    assert match, text
    data = json.loads(match.group(1))
    for key in ("log", "reason"):
        assert re.fullmatch(r"[A-Za-z0-9+/=]*", data[key]), key
        data[key] = base64.b64decode(data[key]).decode()
    return data


class Launcher:
    def __init__(self, test, case, *, docker=True, uname="Linux", display="", uid="1000", env=None):
        self.folder = tempfile.TemporaryDirectory(prefix="Holiday Rush Test ")
        test.addCleanup(self.folder.cleanup)
        base = Path(self.folder.name)
        self.project = base / "RushProof"
        (self.project / "scripts").mkdir(parents=True)
        shutil.copy(ROOT / "scripts" / "compose_start.sh", self.project / "scripts" / "compose_start.sh")
        shutil.copytree(ROOT / "installer", self.project / "installer",
                        ignore=shutil.ignore_patterns("state"))
        (self.project / "installer" / "state").mkdir()
        bin_dir = base / "bin"
        bin_dir.mkdir()
        for tool in TOOLS:
            system = [path for path in (f"/bin/{tool}", f"/usr/bin/{tool}") if os.path.exists(path)]
            os.symlink(system[0] if system else shutil.which(tool), bin_dir / tool)
        self.calls = base / "docker-calls"
        self.opened = base / "opened"
        helpers = {"uname": f"echo {uname}", "id": f"echo {uid}",
                   "xdg-open": f'printf "%s\\n" "$1" >> "{self.opened}"',
                   "open": f'printf "%s\\n" "$1" >> "{self.opened}"'}
        if docker:
            helpers["docker"] = None
        for name, body in helpers.items():
            path = bin_dir / name
            path.write_text(FAKE_DOCKER if body is None else f"#!/bin/sh\n{body}\n")
            path.chmod(0o700)
        self.env = {"PATH": str(bin_dir), "HOME": str(base), "CASE": case, "CALLS": str(self.calls),
                    "DOCKER_HOST": "", "DOCKER_CONTEXT": "", "DISPLAY": display, "RUSHPROOF_POLL_SECONDS": "0",
                    **(env or {})}

    def run(self):
        result = subprocess.run([*SHELL, str(self.project / "scripts" / "compose_start.sh")], env=self.env,
                                cwd=self.project.parent, stdin=subprocess.DEVNULL, capture_output=True,
                                text=True, timeout=30)
        return result

    def commands(self):
        return self.calls.read_text().splitlines() if self.calls.exists() else []

    def status(self):
        return status_of(self.project)


class ComposeStartTests(unittest.TestCase):
    def test_missing_stopped_or_remote_docker_never_starts_a_service(self):
        for case, installed, error, code in [
            ("missing", False, "Docker was not found", "docker_missing"),
            ("offline", True, "Docker is stopped or inaccessible", "engine_stopped"),
            ("remote", True, "Docker engine is remote", "remote_engine"),
            ("windows", True, "must run Linux containers", "not_linux"),
        ]:
            with self.subTest(case=case):
                launcher = Launcher(self, case, docker=installed)
                result = launcher.run()
                self.assertEqual(result.returncode, 1)
                self.assertIn(error, result.stderr)
                self.assertFalse(any(command.startswith("compose up") for command in launcher.commands()))
                status = launcher.status()
                self.assertEqual((status["result"], status["step"], status["error"]), ("failed", "check", code))
                self.assertIn(error, status["reason"])

    def test_remote_docker_host_is_rejected_even_when_context_is_set(self):
        launcher = Launcher(self, "fresh", env={"DOCKER_HOST": "ssh://other-engine", "DOCKER_CONTEXT": "local"})
        result = launcher.run()
        self.assertEqual(result.returncode, 1)
        self.assertIn("DOCKER_HOST points to a remote engine", result.stderr)
        self.assertEqual(launcher.commands(), ["compose version"])

    def test_port_disk_and_download_failures_preserve_the_specific_reason(self):
        for case, error, code, step in [
            ("port", "port is already allocated", "port_busy", "check"),
            ("disk", "at least 11 GiB free", "disk_low", "check"),
            ("preflight-offline", "no such host", "network", "check"),
            ("download", "failed to download pinned SCO image", "download_failed", "image"),
            ("pull-network", "unexpected EOF", "network", "image"),
            ("build-disk", "no space left on device", "disk_low", "image"),
        ]:
            with self.subTest(case=case):
                launcher = Launcher(self, case)
                result = launcher.run()
                self.assertEqual(result.returncode, 1)
                self.assertIn(error, result.stderr)
                commands = launcher.commands()
                self.assertFalse(any(command.startswith("compose up") for command in commands))
                self.assertEqual(any(command.startswith("compose build") for command in commands), step == "image")
                status = launcher.status()
                self.assertEqual((status["result"], status["step"], status["error"]), ("failed", step, code))
                self.assertIn(error, status["reason"])
                self.assertIn(error, status["log"])

    def test_success_walks_every_real_phase_and_verifies_the_loopback_port(self):
        for case in ("fresh", "running"):
            with self.subTest(case=case):
                launcher = Launcher(self, case)
                result = launcher.run()
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("Monday panel: http://127.0.0.1:8762/monday.html", result.stdout)
                for number, title in ((1, "Check Docker"), (2, "Download and prepare"), (3, "Start SCO"),
                                      (4, "Load the official data"), (5, "Verify the Monday panel")):
                    self.assertIn(f"[{number}/5] {title}", result.stdout)
                commands = launcher.commands()
                self.assertEqual(any(command.startswith("compose run") for command in commands), case == "fresh")
                self.assertIn("compose build rushproof", commands)
                self.assertIn("compose up --detach rushproof", commands)
                self.assertIn("compose port rushproof 8762", commands)
                self.assertTrue(all("--phase" in command for command in commands if command.startswith("compose exec")))
                status = launcher.status()
                self.assertEqual((status["result"], status["step"], status["error"]), ("ready", "panel", ""))
                self.assertEqual(status["v"], 1)
                self.assertGreaterEqual(status["now"], status["started"])

    def test_ready_requires_this_project_on_the_loopback_port(self):
        launcher = Launcher(self, "port-mismatch")
        result = launcher.run()
        self.assertEqual(result.returncode, 1)
        self.assertIn("not published on 127.0.0.1", result.stderr)
        self.assertNotIn("Monday panel: http", result.stdout)
        self.assertEqual(launcher.status()["error"], "port_mismatch")

    def test_setup_error_is_reported_before_publishing_the_ready_url(self):
        for case, reason, code in [
            ("native-failure", "Official SCO inventory could not load", "setup_failed"),
            ("container-stopped", "local SCO container stopped", "container_stopped"),
        ]:
            with self.subTest(case=case):
                launcher = Launcher(self, case)
                result = launcher.run()
                self.assertEqual(result.returncode, 1)
                self.assertIn(reason, result.stderr)
                self.assertNotIn("Monday panel: http", result.stdout)
                self.assertEqual(sum(command.startswith("compose exec") for command in launcher.commands()), 1)
                self.assertEqual(launcher.status()["error"], code)

    def test_waiting_reports_progress_and_stops_at_the_setup_window(self):
        launcher = Launcher(self, "timeout")
        result = launcher.run()
        self.assertEqual(result.returncode, 1)
        self.assertIn("not ready within the setup window", result.stderr)
        self.assertIn("Still working", result.stdout)
        status = launcher.status()
        self.assertEqual((status["step"], status["error"]), ("data", "timeout"))

    def test_log_and_reason_for_the_page_never_show_the_home_folder(self):
        launcher = Launcher(self, "download")
        result = launcher.run()
        status = launcher.status()
        self.assertIn("context ~/RushProof", status["log"])
        self.assertNotIn(launcher.env["HOME"], status["log"] + status["reason"])
        self.assertIn("Docker said: failed to download pinned SCO image", result.stderr)

    def test_an_interruption_is_recorded_on_the_step_in_progress(self):
        launcher = Launcher(self, "timeout", env={"RUSHPROOF_POLL_SECONDS": "1"})
        process = subprocess.Popen([*SHELL, str(launcher.project / "scripts" / "compose_start.sh")], env=launcher.env,
                                   cwd=launcher.project.parent, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, start_new_session=True)
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            try:
                if launcher.status()["step"] == "data":
                    break
            except (OSError, AssertionError, ValueError):
                pass
            time.sleep(0.2)
        os.killpg(process.pid, 2)
        process.wait(timeout=10)
        self.assertEqual(process.returncode, 130)
        status = launcher.status()
        self.assertEqual((status["result"], status["step"], status["error"]), ("stopped", "data", "interrupted"))
        self.assertFalse((launcher.project / "installer" / "state" / "lock").exists())

    def test_desktop_opens_the_setup_page_and_terminal_only_sessions_do_not(self):
        for display, uid, uname, opened in (
            (":0", "1000", "Linux", True),
            ("", "1000", "Linux", False),
            (":0", "0", "Linux", False),
            ("", "501", "Darwin", True),
        ):
            with self.subTest(display=display, uid=uid, uname=uname):
                launcher = Launcher(self, "fresh", display=display, uid=uid, uname=uname)
                result = launcher.run()
                self.assertEqual(result.returncode, 0, result.stderr)
                pages = launcher.opened.read_text().splitlines() if launcher.opened.exists() else []
                page = str(launcher.project / "installer" / "index.html")
                self.assertEqual(page in pages, opened)
                self.assertIn("Opening the setup page" if opened else "Follow the steps here", result.stdout)

    def test_ubuntu_shortcut_opens_setup_and_panel_from_another_directory(self):
        launcher = Launcher(self, "fresh", display=":0")
        shortcut = launcher.project / "Start Holiday Rush.sh"
        shutil.copy(ROOT / shortcut.name, shortcut)

        result = subprocess.run([str(shortcut)], env=launcher.env, cwd=launcher.project.parent,
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        status = launcher.status()
        self.assertEqual((status["result"], status["auto_advance"], status["opened"]), ("ready", 1, 0))
        self.assertEqual(launcher.opened.read_text().splitlines(), [str(launcher.project / "installer" / "index.html")])

    def test_unwritable_state_falls_back_to_the_terminal(self):
        launcher = Launcher(self, "fresh", display=":0")
        state = launcher.project / "installer" / "state"
        state.chmod(0o500)
        self.addCleanup(state.chmod, 0o700)
        if os.access(state, os.W_OK):
            self.skipTest("running as a user that can write anywhere")
        result = launcher.run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("installer/state is not writable", result.stdout)

    def test_a_second_launcher_in_the_same_folder_is_refused(self):
        launcher = Launcher(self, "fresh")
        lock = launcher.project / "installer" / "state" / "lock"
        lock.mkdir()
        (lock / "pid").write_text(str(os.getpid()))
        result = launcher.run()
        self.assertEqual(result.returncode, 1)
        self.assertIn("already running", result.stderr)
        self.assertEqual(launcher.commands(), [])
        (lock / "pid").write_text("999999999")
        self.assertEqual(launcher.run().returncode, 0)

    def test_enter_retries_after_the_problem_is_fixed(self):
        launcher = Launcher(self, "offline-then-online")
        parent, child = pty.openpty()
        open_fds = [parent, child]

        def close_fd(fd):
            if fd in open_fds:
                open_fds.remove(fd)
                os.close(fd)

        # Cleanups run last in, first out: the child is stopped before the terminal is closed.
        self.addCleanup(lambda: [close_fd(fd) for fd in list(open_fds)])
        try:
            process = subprocess.Popen([*SHELL, str(launcher.project / "scripts" / "compose_start.sh")],
                                       env=launcher.env, cwd=launcher.project.parent,
                                       stdin=child, stdout=child, stderr=child, close_fds=True)
        finally:
            close_fd(child)

        def stop_child():
            if process.poll() is None:
                process.kill()
            process.wait(timeout=5)
        self.addCleanup(stop_child)

        output = b""
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline and b"press Enter" not in output:
            if select.select([parent], [], [], 0.2)[0]:
                output += os.read(parent, 4096)
        self.assertIn(b"press Enter", output)

        # status.js is removed at start and rewritten by a background writer about once a second, so at the
        # prompt it can still be missing or say "running". Wait a short monotonic time for that only. Any other
        # state, or unreadable content, fails right away.
        status = None
        status_deadline = time.monotonic() + 5
        while True:
            try:
                status = launcher.status()
            except FileNotFoundError:
                status = None
            if (status is not None and status["result"] != "running") or time.monotonic() >= status_deadline:
                break
            if select.select([parent], [], [], 0.05)[0]:
                output += os.read(parent, 4096)
        self.assertIsNotNone(status, "status.js was not written after the Enter prompt")
        self.assertEqual((status["result"], status["error"], status["interactive"]),
                         ("failed", "engine_stopped", 1), status)
        Path(str(launcher.calls) + ".online").touch()
        os.write(parent, b"\n")
        while time.monotonic() < deadline and process.poll() is None:
            if select.select([parent], [], [], 0.2)[0]:
                try:
                    output += os.read(parent, 4096)
                except OSError:
                    break
        process.wait(timeout=5)
        close_fd(parent)
        self.assertEqual(process.returncode, 0, output.decode(errors="replace"))
        self.assertIn(b"Monday panel: http://127.0.0.1:8762/monday.html", output)
        self.assertEqual(launcher.status()["result"], "ready")


if __name__ == "__main__":
    unittest.main()
