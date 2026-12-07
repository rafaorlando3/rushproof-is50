from concurrent.futures import ThreadPoolExecutor
import contextlib
import errno
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest
from unittest.mock import patch

from scripts import review_start, serve_triage
from scripts.serve_triage import bind_loopback


class MockReviewStorage(unittest.TestCase):
    def setUp(self):
        for name in ("create_prepared_volume", "prepare_storage", "remove_prepared_volume"):
            mock = patch.object(review_start, name)
            mock.start()
            self.addCleanup(mock.stop)


class ReviewerLaunchTests(MockReviewStorage):
    def test_shortcut_leaves_real_parser_options_intact(self):
        shortcut = review_start.ROOT / "Start Holiday Rush.command"
        for flag in ("--ver", "--snapshot-o=explicit.json", "--snapshot-dir=review-proofs", "--prepare-sco-image"):
            with self.subTest(flag=flag), TemporaryDirectory() as elsewhere:
                result = subprocess.run(["/bin/sh", str(shortcut), flag, "--port=0"], cwd=elsewhere,
                                        capture_output=True, text=True, timeout=10, check=False)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn("--port must be from 1 to 65535", result.stderr)

    def test_shortcut_defaults_apply_after_parsing_only_when_serving(self):
        for shortcut, extras, snapshot, browser in (
            (True, [], "default", True),
            (True, ["--snapshot-o", "{explicit}"], "explicit", True),
            (True, ["--ver"], None, False),
            (False, [], None, False),
        ):
            with self.subTest(shortcut=shortcut, extras=extras), TemporaryDirectory() as dataset:
                explicit = Path(dataset) / "explicit.json"
                flags = [str(explicit) if flag == "{explicit}" else flag for flag in extras]
                with (
                    patch.dict(os.environ, {"RUSHPROOF_REVIEW_SHORTCUT": str(int(shortcut))}),
                    patch.object(sys, "argv", ["review_start", "--dataset", dataset, *flags]),
                    patch.object(review_start, "check_docker"),
                    patch.object(review_start, "build_inventory_seed", return_value=b"seed"),
                    patch.object(review_start, "wait_for_sco"),
                    patch.object(review_start, "prepare", return_value=(None,) * 4),
                    patch.object(review_start, "sco_reports_alert", return_value=False),
                    patch.object(review_start, "run", return_value=subprocess.CompletedProcess([], 0, "a" * 64)) as run,
                    patch.object(review_start, "export_run_snapshot") as export_default,
                    patch.object(review_start, "export_snapshot") as export_explicit,
                    contextlib.redirect_stdout(io.StringIO()),
                ):
                    review_start.main()
                self.assertEqual(export_default.called, snapshot == "default")
                self.assertEqual(export_explicit.called, snapshot == "explicit")
                if snapshot == "default":
                    self.assertEqual(export_default.call_args.args[1], Path("review-proofs"))
                if snapshot == "explicit":
                    self.assertEqual(export_explicit.call_args.args[1], explicit)
                serve = [call.args[0] for call in run.call_args_list if "scripts.serve_triage" in call.args[0]]
                self.assertEqual(len(serve), int("--ver" not in extras))
                self.assertEqual(any("--open-browser" in command for command in serve), browser)

    def test_open_browser_keeps_the_address_when_the_desktop_opener_fails(self):
        url = "http://127.0.0.1:8762"
        for outcome in (subprocess.CompletedProcess([], 1), OSError("no desktop"),
                        subprocess.TimeoutExpired([], 10)):
            with (
                self.subTest(outcome=outcome),
                patch.object(serve_triage.subprocess, "run") as opener,
                patch.dict(os.environ, {"SCO_LOT_PASSWORD": "fake-test-credential", "DISPLAY": ":0"}),
                contextlib.redirect_stdout(io.StringIO()) as output,
            ):
                if isinstance(outcome, Exception):
                    opener.side_effect = outcome
                else:
                    opener.return_value = outcome
                serve_triage.open_reviewer_browser(url)
                opener.assert_called_once()
                self.assertEqual(opener.call_args.args[0][-1], url)
                self.assertNotIn("SCO_LOT_PASSWORD", opener.call_args.kwargs["env"])
                self.assertEqual(opener.call_args.kwargs["env"]["DISPLAY"], ":0")
                self.assertEqual(opener.call_args.kwargs["stdin"], subprocess.DEVNULL)
                self.assertIn(f"Open this demo address in your browser: {url}", output.getvalue())

    def test_open_browser_uses_the_bound_port(self):
        with TemporaryDirectory() as directory, ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler) as occupied:
            catalog = Path(directory) / "scenarios.json"
            catalog.write_text('{"scenarios": []}', encoding="utf-8")
            with (
                patch.object(sys, "argv", ["serve_triage", str(catalog), "--port", str(occupied.server_port),
                                            "--port-fallback", "--open-browser"]),
                patch.object(ThreadingHTTPServer, "serve_forever"),
                patch.object(serve_triage, "Thread") as thread,
                contextlib.redirect_stdout(io.StringIO()) as output,
            ):
                serve_triage.main()
            thread.assert_called_once()
            self.assertIs(thread.call_args.kwargs["target"], serve_triage.open_reviewer_browser)
            url, = thread.call_args.kwargs["args"]
            self.assertTrue(url.startswith("http://127.0.0.1:"))
            self.assertNotEqual(url, f"http://127.0.0.1:{occupied.server_port}")
            self.assertIn(url, output.getvalue())
            thread.return_value.start.assert_called_once_with()

    def test_reviewer_listener_has_capacity_for_the_initial_browser_burst(self):
        with bind_loopback(0, BaseHTTPRequestHandler, False) as listener:
            self.assertGreaterEqual(listener.request_queue_size, 64)
            with bind_loopback(listener.server_port, BaseHTTPRequestHandler, True) as fallback:
                self.assertGreaterEqual(fallback.request_queue_size, 64)

    def test_sco_health_retries_a_slow_inspection_within_the_same_deadline(self):
        docker = ["docker", "--context", "reviewer test"]
        with (
            patch.object(review_start, "run", side_effect=[
                subprocess.TimeoutExpired(docker, 15),
                subprocess.CompletedProcess(docker, 0, stdout="healthy\n"),
            ]) as inspect,
            patch.object(review_start.time, "monotonic", side_effect=[0, 0, 112]),
        ):
            review_start.wait_for_sco(docker, "review")
        self.assertEqual([call.kwargs["timeout"] for call in inspect.call_args_list], [15, 8])

    def test_sco_health_fails_if_docker_does_not_answer_before_the_deadline(self):
        docker = ["docker"]
        with (
            patch.object(review_start, "run", side_effect=subprocess.TimeoutExpired(docker, 15)),
            patch.object(review_start.time, "monotonic", side_effect=[0, 112, 120]),
            patch.object(review_start, "sco_reports_alert") as alert,
            self.assertRaisesRegex(RuntimeError, "Docker did not answer the last SCO health check"),
        ):
            review_start.wait_for_sco(docker, "review")
        alert.assert_not_called()

    def test_lot_service_install_timeout_keeps_the_demo_closed(self):
        def fake_run(command, **options):
            if "scripts.private_lot" in command:
                self.assertEqual(options["timeout"], 150)
                raise subprocess.TimeoutExpired(command, options["timeout"])
            self.assertIn("iris", command)
            return subprocess.CompletedProcess(command, 0, stdout=b"IS50_IMPORT_OK\n")

        with (
            TemporaryDirectory() as directory,
            patch.object(review_start, "run", side_effect=fake_run) as run_command,
            contextlib.redirect_stdout(io.StringIO()),
            self.assertRaisesRegex(RuntimeError, "private SCO lot service did not finish setup"),
        ):
            folder = Path(directory)
            review_start.prepare(["docker"], "review", folder, [], {}, folder, context="test", seed=b"seed")
        self.assertEqual(run_command.call_count, 2)
        self.assertFalse((folder / "snapshot.json").exists())

    def test_workqueue_timeout_reports_the_blocked_stage_before_reconciling_kpis(self):
        observed = []

        def fake_run(command, **options):
            if "scripts.build_workqueue" in command:
                observed.append(options["timeout"])
                raise subprocess.TimeoutExpired(command, options["timeout"])
            return subprocess.CompletedProcess(command, 0, stdout=b"IS50_IMPORT_OK\n")

        with (
            TemporaryDirectory() as directory,
            patch.object(review_start, "run", side_effect=fake_run),
            patch.object(review_start, "install_and_reconcile") as reconcile,
            contextlib.redirect_stdout(io.StringIO()),
            self.assertRaisesRegex(RuntimeError, "order queue and inbound scenarios did not finish within 180 seconds"),
        ):
            folder = Path(directory)
            review_start.prepare(["docker"], "review", folder, [], {}, folder, context="test", seed=b"seed")
        self.assertEqual(observed, [180])
        reconcile.assert_not_called()

    def test_prepare_serves_monday_from_the_same_native_snapshot_and_warehouse(self):
        stock = {"as_of": "2026-12-11", "min_shelf_life_days": 21, "lots": [], "orders": [
            {"id": "held-basket", "ship_by": "2026-12-15", "demand": {"A": 1}},
            {"id": "other-basket", "ship_by": "2026-12-16", "demand": {"A": 1}},
        ]}
        queue = {"queue": {}, "cases": {"held-basket": {}}, "suppliers": {}, "supplier_performance": {}}
        inputs = {"inbound": [{
            "shipment_line_id": "line", "shipment_id": "shipment", "supplier_id": "supplier",
            "sku": "A", "quantity": 2, "eta": "2026-12-12",
        }], "history": []}

        def fake_run(command, **options):
            if "sco.terminal" in command:
                options["stdout"].write(json.dumps(stock).encode())
            if "scripts.build_workqueue" in command:
                Path(command[command.index("scripts.build_workqueue") + 2]).write_text(json.dumps(queue))
            return subprocess.CompletedProcess(command, 0, stdout=b"IS50_IMPORT_OK\n")

        with (
            TemporaryDirectory() as directory,
            contextlib.redirect_stdout(io.StringIO()),
            patch.object(review_start, "run", side_effect=fake_run),
            patch.object(review_start, "TerminalSQLClient") as client,
            patch.object(review_start, "install_and_reconcile", return_value={"warehouse_id": "WH"}),
            patch.object(review_start, "read_supplier_delivery_evidence", return_value={}),
            patch.object(review_start, "reviewer_card", return_value={"state": "unavailable"}),
            patch.object(review_start, "read_monday_inputs", return_value=inputs) as read_inputs,
        ):
            folder = Path(directory)
            (folder / "suppliers.csv").write_text("ID,Name\nsupplier,Example Supplier\n", encoding="utf-8")
            *_, verified_queue = review_start.prepare(["docker"], "review", folder, [], {}, folder,
                                                      context="test", seed=b"seed")
            stored_queue = json.loads(verified_queue.read_text(encoding="utf-8"))

        read_inputs.assert_called_once_with(client.return_value, "WH", "2026-12-11", {"supplier": "Example Supplier"})
        http_status, forecast = serve_triage.monday_forecast_for(stored_queue, stock)
        self.assertEqual(http_status, 200)
        self.assertEqual(forecast["waterfall"]["recoverable_inbound"], 2)
        self.assertEqual([action["case"] for action in forecast["actions"]], ["/?case=held-basket"])
        self.assertEqual({customer["order_id"]: customer["case_available"]
                          for customer in forecast["customers_at_risk"]},
                         {"held-basket": True, "other-basket": False})
        self.assertIs(forecast["release_allowed"], False)

    def test_snapshot_export_preserves_bytes_and_existing_destination(self):
        with TemporaryDirectory() as temp:
            stock = Path(temp) / "source.json"
            destination = Path(temp) / "saved.json"
            stock.write_bytes(b'{"orders":[]}\n')
            review_start.export_snapshot(stock, destination)
            self.assertEqual(destination.read_bytes(), stock.read_bytes())
            if os.name == "posix":
                self.assertEqual(destination.stat().st_mode & 0o077, 0)
            stock.write_bytes(b'{"orders":[1]}')
            with self.assertRaises(FileExistsError):
                review_start.export_snapshot(stock, destination)
            self.assertEqual(destination.read_bytes(), b'{"orders":[]}\n')
            self.assertEqual(set(Path(temp).iterdir()), {stock, destination})

    def test_concurrent_review_runs_keep_distinct_snapshots(self):
        with TemporaryDirectory() as temp:
            root = Path(temp).resolve() / "review proofs"
            sources = [Path(temp) / "first.json", Path(temp) / "second.json"]
            contents = [b'{"orders":[1]}', b'{"orders":[2]}']
            for source, data in zip(sources, contents):
                source.write_bytes(data)
            barrier = Barrier(2)

            def save(source):
                barrier.wait(timeout=5)
                return review_start.export_run_snapshot(source, root)

            with ThreadPoolExecutor(max_workers=2) as executor:
                destinations = list(executor.map(save, sources))
            self.assertEqual({path.parent for path in destinations}, set(root.iterdir()))
            self.assertEqual([path.read_bytes() for path in destinations], contents)
            for path in destinations:
                self.assertEqual(path.name, "snapshot.json")
                self.assertTrue(path.parent.name.startswith("run-"))
                if os.name == "posix":
                    self.assertEqual(path.parent.stat().st_mode & 0o077, 0)
                    self.assertEqual(path.stat().st_mode & 0o077, 0)

    def test_unsuccessful_review_run_preserves_prior_snapshot_and_leaves_no_partial(self):
        with TemporaryDirectory() as temp:
            root = Path(temp).resolve() / "review-proofs"
            source = Path(temp) / "original.json"
            source.write_bytes(b'{"orders":[1]}')
            prior = review_start.export_run_snapshot(source, root)
            with self.assertRaises(FileNotFoundError):
                review_start.export_run_snapshot(Path(temp) / "missing.json", root)
            self.assertEqual(list(root.iterdir()), [prior.parent])
            self.assertEqual(prior.read_bytes(), source.read_bytes())

    def test_interrupted_fallback_removes_partial_snapshot(self):
        with TemporaryDirectory() as temp:
            root = Path(temp) / "review-proofs"
            source = Path(temp) / "original.json"
            source.write_bytes(b'{"orders":[1]}')
            stock_copy = review_start.copyfileobj

            def interrupted_copy(stock, destination):
                if isinstance(destination.name, int):
                    destination.write(stock.read(1))
                    raise KeyboardInterrupt
                stock_copy(stock, destination)

            with (
                patch.object(os, "link", side_effect=OSError(errno.ENOTSUP, "Hard links unavailable")),
                patch.object(review_start, "copyfileobj", side_effect=interrupted_copy),
                self.assertRaises(KeyboardInterrupt),
            ):
                review_start.export_run_snapshot(source, root)
            self.assertEqual(list(root.iterdir()), [])

    def test_interrupted_fallback_creation_removes_empty_snapshot(self):
        with TemporaryDirectory() as temp:
            root = Path(temp) / "review-proofs"
            source = Path(temp) / "original.json"
            source.write_bytes(b'{"orders":[1]}')
            original_open = os.open

            def interrupt_after_creation(path, flags, mode=0o777, **kwargs):
                descriptor = original_open(path, flags, mode, **kwargs)
                if Path(path).name == "snapshot.json":
                    os.close(descriptor)
                    raise KeyboardInterrupt
                return descriptor

            with (
                patch.object(os, "link", side_effect=OSError(errno.ENOTSUP, "Hard links unavailable")),
                patch.object(os, "open", side_effect=interrupt_after_creation),
                self.assertRaises(KeyboardInterrupt),
            ):
                review_start.export_run_snapshot(source, root)
            self.assertEqual(list(root.iterdir()), [])

    def test_snapshot_paths_are_mutually_exclusive(self):
        with (
            patch.object(sys, "argv", ["review_start", "--snapshot-out", "output.json",
                                      "--snapshot-dir", "review-proofs"]),
            patch.object(review_start, "check_docker") as docker,
            contextlib.redirect_stderr(io.StringIO()) as message,
            self.assertRaises(SystemExit) as result,
        ):
            review_start.main()
        self.assertEqual(result.exception.code, 2)
        self.assertIn("not allowed with argument --snapshot-out", message.getvalue())
        docker.assert_not_called()

    def test_snapshot_directory_rejects_a_file_before_accessing_docker(self):
        with TemporaryDirectory() as temp:
            snapshot = Path(temp) / "snapshot.json"
            snapshot.write_text("existing proof")
            with (
                patch.object(sys, "argv", ["review_start", "--snapshot-dir", str(snapshot)]),
                patch.object(review_start, "check_docker") as docker,
                contextlib.redirect_stderr(io.StringIO()) as message,
                self.assertRaises(SystemExit) as result,
            ):
                review_start.main()
            self.assertEqual(result.exception.code, 2)
            self.assertIn("--snapshot-dir must point to a directory", message.getvalue())
            self.assertEqual(snapshot.read_text(), "existing proof")
            docker.assert_not_called()

    def test_snapshot_export_falls_back_if_hard_links_are_unavailable(self):
        with TemporaryDirectory() as temp, patch.object(
            os, "link", side_effect=OSError(errno.ENOTSUP, "Hard links unavailable"),
        ):
            stock = Path(temp) / "source.json"
            destination = Path(temp) / "saved.json"
            stock.write_bytes(b'{"orders":[]}\n')
            review_start.export_snapshot(stock, destination)
            self.assertEqual(destination.read_bytes(), stock.read_bytes())
            if os.name == "posix":
                self.assertEqual(destination.stat().st_mode & 0o077, 0)
            with self.assertRaises(FileExistsError):
                review_start.export_snapshot(stock, destination)
            self.assertEqual(set(Path(temp).iterdir()), {stock, destination})

    def test_missing_export_parent_stops_before_docker(self):
        with TemporaryDirectory() as temp:
            with (
                patch.object(sys, "argv", ["review_start", "--snapshot-out", str(Path(temp) / "absent" / "saved.json")]),
                patch.object(review_start, "check_docker") as docker,
                contextlib.redirect_stderr(io.StringIO()) as stderr,
                self.assertRaises(SystemExit) as raised,
            ):
                review_start.main()
        self.assertEqual(raised.exception.code, 2)
        self.assertIn("existing writable directory", stderr.getvalue())
        docker.assert_not_called()

    def test_docker_unavailable_stops_before_the_snapshot_download(self):
        with (
            patch.object(sys, "argv", ["review_start"]),
            patch.object(review_start, "which", return_value="/usr/bin/docker"),
            patch.object(review_start, "run", side_effect=subprocess.CalledProcessError(1, ["docker"])),
            patch.object(review_start, "dataset_dir") as dataset,
            contextlib.redirect_stderr(io.StringIO()) as stderr,
            self.assertRaises(SystemExit) as raised,
        ):
            review_start.main()

        self.assertEqual(raised.exception.code, 1)
        dataset.assert_not_called()
        self.assertIn("Start Docker and retry", stderr.getvalue())

    def test_docker_preflight_uses_the_selected_context(self):
        docker = ["docker", "--context", "my-reviewer"]
        with patch.object(review_start, "which", return_value="/usr/bin/docker"), patch.object(review_start, "run") as run:
            review_start.check_docker(docker, "my-reviewer")

        run.assert_called_once_with(
            docker + ["version", "--format", "{{.Server.Version}}"],
            capture_output=True, text=True, timeout=10,
        )

    def test_occupied_preferred_port_falls_back_to_a_bound_loopback_port(self):
        with ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler) as first:
            with bind_loopback(first.server_port, BaseHTTPRequestHandler, True) as fallback:
                self.assertEqual(fallback.server_address[0], "127.0.0.1")
                self.assertNotEqual(fallback.server_port, first.server_port)
                self.assertEqual(fallback.socket.getsockname(), fallback.server_address)

    def test_occupied_explicit_port_fails_without_claiming_another(self):
        with ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler) as first:
            with self.assertRaises(OSError):
                bind_loopback(first.server_port, BaseHTTPRequestHandler, False)

    def test_launcher_rejects_a_busy_explicit_port_before_docker(self):
        with (
            ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler) as existing,
            patch.object(review_start, "check_docker") as docker,
            contextlib.redirect_stderr(io.StringIO()) as stderr,
            self.assertRaises(SystemExit) as raised,
        ):
            with patch.object(sys, "argv", ["review_start", "--port", str(existing.server_port)]):
                review_start.main()

        self.assertEqual(raised.exception.code, 1)
        self.assertIn(f"Port {existing.server_port} is busy", stderr.getvalue())
        self.assertIn("Omit --port", stderr.getvalue())
        docker.assert_not_called()

    def test_verify_only_does_not_need_the_requested_port(self):
        with (
            ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler) as existing,
            patch.object(review_start, "check_docker", side_effect=RuntimeError("Stopped after preflight")) as docker,
            contextlib.redirect_stderr(io.StringIO()) as stderr,
            self.assertRaises(SystemExit) as raised,
        ):
            with patch.object(sys, "argv", ["review_start", "--verify-only", "--port", str(existing.server_port)]):
                review_start.main()

        self.assertEqual(raised.exception.code, 1)
        self.assertIn("Stopped after preflight", stderr.getvalue())
        docker.assert_called_once()

    @unittest.skipUnless(os.name == "posix", "interactive signal test uses a POSIX pipe")
    def test_running_reviewer_exits_quietly_on_interrupt(self):
        with TemporaryDirectory() as directory:
            catalog = Path(directory) / "scenarios.json"
            catalog.write_text('{"scenarios": []}', encoding="utf-8")
            with subprocess.Popen(
                [sys.executable, "-m", "scripts.serve_triage", str(catalog), "--port", "0"],
                cwd=Path(__file__).resolve().parents[1],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            ) as server:
                try:
                    ready, _, _ = select.select([server.stdout], [], [], 5)
                    self.assertTrue(ready, "the demo did not bind")
                    self.assertIn(b"Reviewer demo at", os.read(server.stdout.fileno(), 512))
                    server.send_signal(signal.SIGINT)
                    _, errors = server.communicate(timeout=5)
                finally:
                    if server.poll() is None:
                        server.kill()
                        server.communicate()

        self.assertEqual(server.returncode, 0, errors)
        self.assertEqual(errors, "")

    def test_reused_dataset_directory_skips_git_and_resolves_path(self):
        with TemporaryDirectory() as temp:
            provided = Path(temp) / "pinned-copy"
            provided.mkdir()
            with (
                patch.object(review_start, "which") as which,
                patch.object(review_start, "run") as run,
            ):
                resolved = review_start.dataset_dir(Path(temp), provided)

        self.assertEqual(resolved, provided.resolve())
        which.assert_not_called()
        run.assert_not_called()

    def test_non_directory_dataset_raises_actionable_error_without_git(self):
        with TemporaryDirectory() as temp:
            regular_file = Path(temp) / "not-a-directory.txt"
            regular_file.write_text("placeholder\n", encoding="utf-8")
            cases = [
                ("missing", Path(temp) / "missing-dataset"),
                ("file", regular_file),
            ]
            for label, candidate in cases:
                with self.subTest(case=label):
                    with (
                        patch.object(review_start, "which") as which,
                        patch.object(review_start, "run") as run,
                        self.assertRaises(RuntimeError) as raised,
                    ):
                        review_start.dataset_dir(Path(temp), candidate)
                    self.assertIn("--dataset", str(raised.exception))
                    which.assert_not_called()
                    run.assert_not_called()

    def test_dataset_clone_failure_raises_actionable_error_before_checkout(self):
        errors = [
            ("os_error", OSError("network unreachable")),
            ("timeout", subprocess.TimeoutExpired(["git", "clone"], 120)),
            ("called_process_error", subprocess.CalledProcessError(128, ["git", "clone"])),
        ]
        with TemporaryDirectory() as temp:
            for label, error in errors:
                with self.subTest(error=label):
                    with (
                        patch.object(review_start, "which", return_value="/usr/bin/git"),
                        patch.object(review_start, "run", side_effect=error) as run,
                        self.assertRaises(RuntimeError) as raised,
                    ):
                        review_start.dataset_dir(Path(temp), None)
                    message = str(raised.exception)
                    self.assertIn("--dataset", message)
                    self.assertTrue(
                        any(token in message.lower() for token in ("download", "clone")),
                        f"Expected download/clone stage in error message: {message!r}",
                    )
                    self.assertEqual(run.call_count, 1)

    def test_dataset_checkout_failure_distinguishes_pinned_revision_stage(self):
        with TemporaryDirectory() as temp:
            with (
                patch.object(review_start, "which", return_value="/usr/bin/git"),
                patch.object(
                    review_start, "run",
                    side_effect=subprocess.CalledProcessError(128, ["git", "clone"]),
                ),
                self.assertRaises(RuntimeError) as clone_raised,
            ):
                review_start.dataset_dir(Path(temp), None)
            clone_message = str(clone_raised.exception)

            errors = [
                ("os_error", OSError("cannot read repository")),
                ("timeout", subprocess.TimeoutExpired(["git", "checkout"], 30)),
                ("called_process_error", subprocess.CalledProcessError(1, ["git", "checkout"])),
            ]
            for label, error in errors:
                with self.subTest(error=label):
                    with (
                        patch.object(review_start, "which", return_value="/usr/bin/git"),
                        patch.object(review_start, "run", side_effect=[None, error]) as run,
                        self.assertRaises(RuntimeError) as raised,
                    ):
                        review_start.dataset_dir(Path(temp), None)
                    message = str(raised.exception)
                    self.assertIn("--dataset", message)
                    self.assertTrue(
                        any(
                            token in message.lower()
                            for token in ("revision", "checkout", "pinned", review_start.DATA_REV[:7].lower())
                        ),
                        f"Expected pinned revision/checkout stage in error message: {message!r}",
                    )
                    self.assertIn("Could not select the pinned inventory revision", message)
                    self.assertNotEqual(message, clone_message)
                    self.assertEqual(run.call_count, 2)

    def test_dataset_download_failure_stops_before_launching_docker_container(self):
        with (
            patch.object(sys, "argv", ["review_start"]),
            patch.object(review_start, "check_docker"),
            patch.object(review_start, "which", return_value="/usr/bin/git"),
            patch.object(
                review_start, "run",
                side_effect=subprocess.TimeoutExpired(["git", "clone"], 120),
            ) as run,
            patch.object(review_start, "wait_for_sco") as wait_for_sco,
            contextlib.redirect_stderr(io.StringIO()) as stderr,
            self.assertRaises(SystemExit) as raised,
        ):
            review_start.main()

        self.assertEqual(raised.exception.code, 1)
        self.assertIn("--dataset", stderr.getvalue())
        self.assertEqual(run.call_count, 1)
        self.assertEqual(run.call_args.args[0][0], "git")
        wait_for_sco.assert_not_called()

    def test_invalid_dataset_csv_stops_before_launching_a_container(self):
        with TemporaryDirectory() as temp:
            dataset = Path(temp)
            marker = dataset / "marker"
            marker.write_bytes(b"keep")
            with (
                patch.object(sys, "argv", ["review_start", "--dataset", str(dataset)]),
                patch.object(review_start, "check_docker"),
                patch.object(review_start, "run", wraps=review_start.run) as run,
                contextlib.redirect_stderr(io.StringIO()) as stderr,
                self.assertRaises(SystemExit) as raised,
            ):
                review_start.main()

            self.assertEqual(raised.exception.code, 1)
            self.assertIn("Could not validate the inventory CSV files", stderr.getvalue())
            run.assert_called_once()
            self.assertEqual(run.call_args.args[0][1], "scripts/load_crunchco.py")
            self.assertEqual(set(dataset.iterdir()), {marker})
            self.assertEqual(marker.read_bytes(), b"keep")

    def test_dataset_download_success_clones_public_repo_and_detaches_pinned_revision(self):
        with TemporaryDirectory() as temp:
            folder = Path(temp)
            expected_source = folder / "official-data"
            with (
                patch.object(review_start, "which", return_value="/usr/bin/git"),
                patch.object(review_start, "run", return_value=None) as run,
            ):
                dataset = review_start.dataset_dir(folder, None)

        self.assertEqual(dataset, expected_source / "dataset")
        self.assertEqual(run.call_count, 2)
        self.assertEqual(
            run.call_args_list[0].args[0],
            ["git", "clone", "--quiet", "--no-checkout", review_start.DATA_REPO, str(expected_source)],
        )
        self.assertEqual(run.call_args_list[0].kwargs["env"]["GIT_TERMINAL_PROMPT"], "0")
        self.assertEqual(
            run.call_args_list[1].args[0],
            ["git", "-C", str(expected_source), "checkout", "--quiet", "--detach", review_start.DATA_REV],
        )


class ScoReadinessTests(MockReviewStorage):
    docker = ["docker", "--context", "review-test"]
    container = "review-test"
    alert = "IRIS^/private-install^2026.1^running,login enabled^iris.cpf^1972^52773^0^alert^IRIS\n"

    def test_healthy_docker_status_is_the_startup_gate(self):
        with patch.object(review_start, "run", return_value=subprocess.CompletedProcess([], 0, "healthy\n")) as run:
            review_start.wait_for_sco(self.docker, self.container)
        run.assert_called_once()
        self.assertEqual(run.call_args.args[0][3], "inspect")

    def test_running_alert_does_not_authorize_startup(self):
        status = subprocess.CompletedProcess([], 0, "starting\n")
        alert = subprocess.CompletedProcess([], 0, self.alert)
        with (
            patch.object(review_start, "run", side_effect=[status, alert]) as run,
            patch.object(review_start.time, "monotonic", side_effect=[100, 101, 221]),
            patch.object(review_start.time, "sleep") as sleep,
            self.assertRaisesRegex(RuntimeError, "SCO is running but reports a system alert") as raised,
        ):
            review_start.wait_for_sco(self.docker, self.container)
        self.assertEqual(run.call_args_list[-1].args[0], self.docker + ["exec", self.container, "iris", "qlist", "IRIS"])
        sleep.assert_called_once_with(2)
        self.assertNotIn("/private-install", str(raised.exception))

    def test_unknown_qlist_output_does_not_replace_generic_timeout(self):
        status = subprocess.CompletedProcess([], 0, "unhealthy\n")
        for raw in (
            self.alert + self.alert,
            self.alert.replace("^running,", "^stopped,"),
            self.alert.replace("^alert^", "^warn^"),
            "IRIS^insufficient-fields",
            "",
        ):
            with (
                self.subTest(raw=raw),
                patch.object(review_start, "run", side_effect=[status, subprocess.CompletedProcess([], 0, raw)]),
                patch.object(review_start.time, "monotonic", side_effect=[100, 101, 221]),
                patch.object(review_start.time, "sleep"),
                self.assertRaisesRegex(RuntimeError, "SCO did not become healthy within two minutes"),
            ):
                review_start.wait_for_sco(self.docker, self.container)

    def test_post_setup_warning_is_reported_after_verified_preparation(self):
        with (
            TemporaryDirectory() as dataset,
            patch.object(sys, "argv", ["review_start", "--dataset", dataset, "--verify-only"]),
            patch.object(review_start, "check_docker"),
            patch.object(review_start, "build_inventory_seed", return_value=b"seed"),
            patch.object(review_start, "wait_for_sco"),
            patch.object(review_start, "prepare", return_value=(None, None, None, None)) as prepare,
            patch.object(review_start, "sco_reports_alert", return_value=True) as alerts,
            patch.object(review_start, "run", return_value=subprocess.CompletedProcess([], 0, "c" * 64)),
            contextlib.redirect_stdout(io.StringIO()) as output,
            contextlib.redirect_stderr(io.StringIO()) as stderr,
        ):
            review_start.main()
        prepare.assert_called_once()
        alerts.assert_called_once()
        self.assertIn("Verified fresh SCO import", output.getvalue())
        self.assertIn("SCO reports a system alert after setup", stderr.getvalue())
        self.assertIn("checks passed", stderr.getvalue())
        self.assertIn("rerun with --prepare-sco-image", stderr.getvalue())


class InterruptedReviewLaunchTests(MockReviewStorage):
    def test_partial_docker_run_cleans_only_a_container_created_by_this_invocation(self):
        for case in ("ours", "foreign", "absent", "delayed", "online"):
            with self.subTest(case=case), TemporaryDirectory() as dataset:
                commands = []
                owner = None

                def docker_call(command, **kwargs):
                    nonlocal owner
                    commands.append(command)
                    action = command[3]
                    if action == "run":
                        owner = next(value.split("=", 1)[1] for value in command
                                     if value.startswith(review_start.OWNER_LABEL + "="))
                        raise subprocess.TimeoutExpired(["docker", "run"], kwargs["timeout"])
                    if action == "container":
                        first = [entry[3] for entry in commands].count("container") == 1
                        if case == "absent" or (case == "delayed" and first):
                            raise subprocess.CalledProcessError(1, command)
                        label = "other" if case == "foreign" else owner
                        return subprocess.CompletedProcess(command, 0, stdout=f"{'a' * 64} {label}\n")
                    return subprocess.CompletedProcess(command, 0)

                with (
                    patch.object(sys, "argv", ["review_start", "--dataset", dataset,
                                               *([] if case == "online" else ["--offline"])]),
                    patch.object(review_start, "check_docker"),
                    patch.object(review_start, "build_inventory_seed", return_value=b"seed"),
                    patch.object(review_start, "run", side_effect=docker_call),
                    patch.object(review_start.time, "sleep") as pause,
                    contextlib.redirect_stdout(io.StringIO()),
                    contextlib.redirect_stderr(io.StringIO()) as stderr,
                    self.assertRaises(SystemExit) as error,
                ):
                    review_start.main()

                self.assertEqual(error.exception.code, 1)
                actions = [command[3] for command in commands]
                retries = [] if case in ("ours", "online") else ["container"]
                removed = case in ("ours", "delayed", "online")
                start = [] if case == "online" else ["image"]
                self.assertEqual(actions, start + ["run", "container"] + retries + (["rm"] if removed else []))
                if case == "online":
                    self.assertIn("--pull=never", commands[0])
                self.assertEqual(pause.call_count, len(retries))
                launch = commands[len(start)]
                requested = launch[launch.index("--name") + 1]
                self.assertEqual(commands[len(start) + 1][-1], requested)
                if removed:
                    self.assertEqual(commands[-1][4:], ["-f", "-v", "a" * 64])
                else:
                    self.assertIn("ps -a --filter label=org.odin.review-launch=", stderr.getvalue())

    def test_engine_health_failure_cleans_the_successfully_started_container(self):
        with (
            TemporaryDirectory() as dataset,
            patch.object(sys, "argv", ["review_start", "--offline", "--dataset", dataset]),
            patch.object(review_start, "check_docker"),
            patch.object(review_start, "build_inventory_seed", return_value=b"seed"),
            patch.object(review_start, "run") as run,
            patch.object(review_start, "wait_for_sco", side_effect=RuntimeError("health timeout")),
            contextlib.redirect_stdout(io.StringIO()),
            contextlib.redirect_stderr(io.StringIO()),
            self.assertRaises(SystemExit),
        ):
            review_start.main()
        _, launch, remove = [call.args[0] for call in run.call_args_list]
        self.assertEqual(remove[3:], ["rm", "-f", "-v", launch[launch.index("--name") + 1]])


if __name__ == "__main__":
    unittest.main()
