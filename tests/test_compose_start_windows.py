"""Windows launcher: Start Holiday Rush.cmd and scripts/compose_start.ps1.

Static checks always run: the .cmd keeps CRLF, runs PowerShell for this process only, falls back to
the terminal steps when the script cannot run, and the script avoids syntax that Windows PowerShell
5.1 rejects. The behaviour tests run the script with any pwsh found on PATH (PowerShell 7 on
macOS or Linux) against a fake Docker CLI; they skip without POSIX or PowerShell.
"""

import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import select
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import unittest

if os.name == "posix":
    import fcntl
    import pty

from tests.test_compose_start import FAKE_DOCKER, TOOLS, status_of


ROOT = Path(__file__).resolve().parents[1]
CMD = ROOT / "Start Holiday Rush.cmd"
SCRIPT = ROOT / "scripts" / "compose_start.ps1"
PWSH = shutil.which("pwsh")
PANEL = b'{"monday":"verified"}'

# The Windows script also compares the panel bytes inside the container with 127.0.0.1:8762.
WINDOWS_DOCKER = FAKE_DOCKER.replace('''    compose:exec)
        n=$(count exec)''', '''    compose:exec)
        case "$*" in *hashlib*) echo "$PANEL_HASH"; exit 0 ;; esac
        n=$(count exec)''')


class WindowsLauncherStaticTests(unittest.TestCase):
    def test_cmd_runs_the_page_for_this_process_only_and_keeps_the_terminal_fallback(self):
        raw = CMD.read_bytes()
        self.assertNotIn(b"\n", raw.replace(b"\r\n", b""), "the .cmd must keep CRLF line endings")
        text = raw.decode("ascii")
        self.assertIn('-ExecutionPolicy Bypass -File "%~dp0scripts\\compose_start.ps1"', text)
        self.assertNotRegex(text, r"(?i)set-executionpolicy|-scope|reg(\.exe)? add")
        self.assertIn('set "rp_marker=launcher-%RANDOM%-%RANDOM%-%RANDOM%.result"', text)
        self.assertIn('-ResultFileName "%rp_marker%"', text)
        self.assertIn('findstr.exe" /x /l /c:"interrupted" "%rp_marker_path%"', text)
        self.assertNotIn("launcher.result", text)
        self.assertLess(text.index("-ExecutionPolicy Bypass"), text.index(":terminal_mode"))
        for code, label in ((0, "page_ready"), (20, "failed"), (21, "stopped"), (22, "failed")):
            self.assertIn(f'if "%ps_code%"=="{code}" goto {label}', text)
        terminal_ready = text[text.index("\r\n:ready\r\n"):text.index("\r\n:read_running\r\n")]
        self.assertIn('if not "%published%"=="127.0.0.1:8762"', terminal_ready)
        failed = text[text.index(":failed\r\n"):]
        self.assertIn("pause", failed.split("exit /b 1")[0])
        self.assertIn("docker compose up --build --detach rushproof", text, "terminal mode keeps the validated flow")

    def test_script_avoids_syntax_that_windows_powershell_5_1_rejects(self):
        code = "\n".join(line for line in SCRIPT.read_text().splitlines() if not line.lstrip().startswith("#"))
        for pattern, reason in (
            (r"\?\?", "null-coalescing operator"),
            (r"\?\.", "null-conditional member access"),
            (r"\s(&&|\|\|)\s", "pipeline chain operator"),
            (r"\$Is(Windows|Linux|MacOS)\b", "automatic variable added in PowerShell 6"),
            (r"-Parallel\b", "ForEach-Object -Parallel"),
            (r"\bclean\s*\{", "clean block"),
            (r"ConvertFrom-Json\s.*-AsHashtable", "-AsHashtable"),
            (r"Set-ExecutionPolicy", "global policy change"),
        ):
            self.assertNotRegex(code, pattern, reason)
        self.assertNotRegex(code, r"\$\w+\s*\?\s*[^:\s][^:]*\s:\s", "ternary operator")
        self.assertIn("LanguageMode -ne 'FullLanguage'", code)


class FakePanel(BaseHTTPRequestHandler):
    body = PANEL

    def do_GET(self):  # noqa: N802
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(self.body)

    def log_message(self, *args):
        pass


@unittest.skipUnless(os.name == "posix" and PWSH, "simulator requires POSIX and PowerShell")
class WindowsLauncherBehaviourTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), FakePanel)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def launch(self, case, *, docker=True, panel_hash=None, env=None, display="", run=True):
        folder = tempfile.TemporaryDirectory(prefix="Holiday Rush Windows ")
        self.addCleanup(folder.cleanup)
        base = Path(folder.name)
        project = base / "Rush Proof (copy)"
        (project / "scripts").mkdir(parents=True)
        # Keep the synthetic host endpoint separate from any running RushProof preview.
        port = str(self.server.server_port)
        launcher = SCRIPT.read_text().replace("8762", port)
        (project / "scripts" / "compose_start.ps1").write_text(launcher)
        shutil.copytree(ROOT / "installer", project / "installer", ignore=shutil.ignore_patterns("state"))
        (project / "installer" / "state").mkdir()
        bin_dir = base / "bin"
        bin_dir.mkdir()
        for tool in TOOLS:
            system = [path for path in (f"/bin/{tool}", f"/usr/bin/{tool}") if os.path.exists(path)]
            os.symlink(system[0] if system else shutil.which(tool), bin_dir / tool)
        calls = base / "docker-calls"
        opened = base / "opened"
        helpers = {"xdg-open": f'printf "%s\\n" "$1" >> "{opened}"'}
        if docker:
            helpers["docker"] = None
        for name, body in helpers.items():
            path = bin_dir / name
            path.write_text(WINDOWS_DOCKER.replace("8762", port) if body is None else f"#!/bin/sh\n{body}\n")
            path.chmod(0o700)
        full_env = {"PATH": f"{bin_dir}:{Path(PWSH).parent}", "HOME": str(base), "CASE": case, "CALLS": str(calls),
                    "DOCKER_HOST": "", "DOCKER_CONTEXT": "", "DISPLAY": display, "RUSHPROOF_POLL_SECONDS": "0",
                    "PANEL_HASH": panel_hash or hashlib.sha256(PANEL).hexdigest(),
                    "DOTNET_CLI_TELEMETRY_OPTOUT": "1", "POWERSHELL_TELEMETRY_OPTOUT": "1", **(env or {})}
        command = [PWSH, "-NoLogo", "-NoProfile", "-File", str(project / "scripts" / "compose_start.ps1")]
        if not run:
            return command, full_env, project, calls
        result = subprocess.run(command, env=full_env, cwd=base, stdin=subprocess.DEVNULL, capture_output=True,
                                text=True, timeout=120)
        state = project / "installer" / "state"
        outcome = (state / "launcher.result").read_text() if (state / "launcher.result").exists() else None
        commands = calls.read_text().splitlines() if calls.exists() else []
        pages = opened.read_text().splitlines() if opened.exists() else []
        return result, outcome, commands, status_of(project), pages, project

    def test_success_needs_ready_the_loopback_port_and_the_same_panel_bytes(self):
        result, outcome, commands, status, pages, project = self.launch("fresh", display=":0")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(outcome, "ready")
        self.assertEqual((status["result"], status["step"], status["error"]), ("ready", "panel", ""))
        for number in range(1, 6):
            self.assertIn(f"[{number}/5]", result.stdout)
        self.assertIn("compose build rushproof", commands)
        self.assertIn(f"compose port rushproof {self.server.server_port}", commands)
        self.assertEqual(pages[0], str(project / "installer" / "index.html"))
        self.assertIn(f"http://127.0.0.1:{self.server.server_port}/monday.html", pages)

    def test_another_application_on_the_port_is_never_reported_as_ready(self):
        result, outcome, _, status, _, _ = self.launch("fresh", panel_hash="0" * 64)
        self.assertEqual(result.returncode, 20)
        self.assertEqual(outcome, "failed")
        self.assertEqual(status["error"], "port_mismatch")
        self.assertIn("does not answer with this RushProof container", result.stderr)

    def test_failures_keep_their_reason_code_and_exit_for_the_cmd_pause(self):
        for case, docker, code, step in (
            ("missing", False, "docker_missing", "check"),
            ("offline", True, "engine_stopped", "check"),
            ("windows", True, "not_linux", "check"),
            ("port", True, "port_busy", "check"),
            ("disk", True, "disk_low", "check"),
            ("pull-network", True, "network", "image"),
            ("native-failure", True, "setup_failed", "sco"),
            ("container-stopped", True, "container_stopped", "sco"),
            ("port-mismatch", True, "port_mismatch", "panel"),
        ):
            with self.subTest(case=case):
                result, outcome, _, status, _, _ = self.launch(case, docker=docker)
                self.assertEqual(result.returncode, 20, result.stdout + result.stderr)
                self.assertEqual(outcome, "failed")
                self.assertEqual((status["result"], status["step"], status["error"]), ("failed", step, code))
                self.assertTrue(status["reason"])
                self.assertNotIn(str(Path.home()), status["reason"] + status["log"])

    def test_terminal_only_sessions_do_not_open_the_page(self):
        result, _, _, _, pages, _ = self.launch("fresh", env={"SSH_CONNECTION": "10.0.0.1 1 10.0.0.2 22"}, display=":0")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(pages, [])
        self.assertIn("Follow the steps here", result.stdout)

    def test_a_second_launcher_in_the_same_folder_is_refused(self):
        command, env, project, calls = self.launch("fresh", run=False)
        with open(project / "installer" / "state" / "launcher.lock", "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = subprocess.run(command, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                                    timeout=120)
        self.assertEqual(result.returncode, 22, result.stdout + result.stderr)
        self.assertIn("already running", result.stderr)
        self.assertFalse(calls.exists())

    def test_batch_invocation_keeps_another_outcome_marker_untouched(self):
        command, env, project, _ = self.launch("fresh", run=False)
        state = project / "installer" / "state"
        other = state / "launcher-1-2-3.result"
        other.write_text("failed")
        current = "launcher-4-5-6.result"
        result = subprocess.run([*command, "-ResultFileName", current], env=env,
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(other.read_text(), "failed")
        self.assertEqual((state / current).read_text(), "ready")

    def test_ctrl_c_records_the_step_in_progress(self):
        command, env, project, _ = self.launch("timeout", run=False, env={"RUSHPROOF_POLL_SECONDS": "1"})
        process = subprocess.Popen(command, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, start_new_session=True)
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            try:
                if status_of(project)["step"] == "data":
                    break
            except (OSError, AssertionError, ValueError):
                pass
            time.sleep(0.3)
        os.killpg(process.pid, signal.SIGINT)
        process.wait(timeout=30)
        state = project / "installer" / "state"
        self.assertEqual((state / "launcher.result").read_text(), "interrupted")
        status = status_of(project)
        self.assertEqual((status["result"], status["step"], status["error"]), ("stopped", "data", "interrupted"))

    def test_enter_retries_after_the_problem_is_fixed(self):
        command, env, project, calls = self.launch("offline-then-online", run=False)
        parent, child = pty.openpty()
        process = subprocess.Popen(command, env=env, stdin=child, stdout=child, stderr=child, close_fds=True)
        os.close(child)
        output = b""
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline and b"press Enter" not in output:
            if select.select([parent], [], [], 0.3)[0]:
                output += os.read(parent, 4096)
        self.assertIn(b"press Enter", output)
        self.assertEqual(status_of(project)["interactive"], 1)
        Path(str(calls) + ".online").touch()
        os.write(parent, b"\r")
        while time.monotonic() < deadline and process.poll() is None:
            if select.select([parent], [], [], 0.3)[0]:
                try:
                    output += os.read(parent, 4096)
                except OSError:
                    break
        process.wait(timeout=30)
        os.close(parent)
        self.assertEqual(process.returncode, 0, output.decode(errors="replace")[-2000:])
        self.assertEqual((project / "installer" / "state" / "launcher.result").read_text(), "ready")


if __name__ == "__main__":
    unittest.main()
