"""Prepare a fresh SCO instance and open the dispatch triage demo."""

import argparse
from contextlib import suppress
import errno
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import secrets
import shlex
import signal
from shutil import copyfileobj, which
import subprocess
import sys
from tempfile import mkdtemp, NamedTemporaryFile, TemporaryDirectory
import time
from urllib.parse import parse_qs, urlsplit

if sys.version_info < (3, 10):
    raise SystemExit("Python 3.10 or newer is required. Use a supported Python executable and retry the same command.")

from rushproof.monday import build_monday
from rushproof.monday_detail import binding as monday_detail_binding
from sco.terminal import TerminalConfig, TerminalSQLClient
from scripts.build_supplier_coverage import read_monday_inputs, read_supplier_names
from scripts.build_supplier_delivery_evidence import read_supplier_delivery_evidence
from scripts.native_humidity_advisory import reviewer_card
from scripts.native_supplier_kpi import install_and_reconcile
from scripts.native_warehouse_dashboard import install_and_verify as verify_warehouse_dashboard
from scripts.private_lot import container_command
from scripts.review_image import (
    DURABLE_DIRECTORY, create_prepared_volume, prepare_image, prepare_storage, prepared_mount,
    remove_prepared_image, remove_prepared_volume,
)
from scripts.serve_triage import DEFAULT_LIVE_BUDGET, bind_loopback


IMAGE = (
    "containers.intersystems.com/intersystems/supplychainorchestrator-community"
    "@sha256:b3f81d4a530251b9ed937125599b5f9c1fbde8f9b965b1a9f2098ec1febf6197"
)
DATA_REPO = "https://github.com/isc-chlangle/sc-developer-contest-setup.git"
DATA_REV = "90f15b90705043aab2cd79092db925acc3604a62"
ROOT = Path(__file__).resolve().parents[1]
OWNER_LABEL = "org.odin.review-launch"
CACHED_LAUNCH_TIMEOUT = 360
LOT_SERVICE_INSTALL_TIMEOUT = 150
WORKQUEUE_BUILD_TIMEOUT = 180


def run(args, **kwargs):
    return subprocess.run(args, cwd=ROOT, check=True, **kwargs)


def python_flags(*args):
    return [sys.executable, "-m", *args]


def check_explicit_port(port):
    try:
        with bind_loopback(port, BaseHTTPRequestHandler, port_fallback=False):
            pass
    except OSError as error:
        if error.errno != errno.EADDRINUSE:
            raise
        raise RuntimeError(
            f"Port {port} is busy. Omit --port to choose a free local port, or specify another."
        ) from error


def select_docker_context(requested):
    if requested is not None:
        return requested
    # Docker can honor DOCKER_HOST even when --context default is set.
    endpoint = os.environ.get("DOCKER_HOST", "")
    if endpoint:
        if not endpoint.startswith(("unix:///", "npipe:////./pipe/")):
            raise RuntimeError(
                "DOCKER_HOST selects a nonlocal engine. Pass --docker-context explicitly to use it, "
                "or unset DOCKER_HOST and start a local Docker engine."
            )
        return "default"
    try:
        home = Path.home()
        socket_paths = (home / ".docker/run/docker.sock", home / ".docker/desktop/docker.sock")
        local_endpoints = {f"unix://{path}" for path in socket_paths if path.is_socket()}
        if local_endpoints:
            inspect = run(
                ["docker", "context", "inspect", "desktop-linux", "--format", "{{.Endpoints.docker.Host}}"],
                capture_output=True, text=True, timeout=3,
            )
            if inspect.stdout.strip() in local_endpoints:
                return "desktop-linux"
    except (OSError, RuntimeError, subprocess.SubprocessError):
        pass

    return "default"


def docker_access_denied(stderr):
    """Identify socket or pipe permission errors reported by the Docker CLI.

    Only the CLI's own permission diagnostics count. A stopped engine, a missing endpoint and the
    generic Windows hint about elevated clients are left to the existing messages.
    """
    text = (stderr or "").lower()
    if "permission denied while trying to connect to the docker daemon socket" in text:
        return "Unix socket"
    if "dial unix" in text and "connect: permission denied" in text:
        return "Unix socket"
    if "//./pipe/" in text and "access is denied" in text:
        return "Windows named pipe"
    return None


def check_docker(docker, context):
    shortcut = os.environ.get("RUSHPROOF_REVIEW_SHORTCUT") == "1"
    if not which("docker"):
        retry = "open Start Holiday Rush.command again" if shortcut else "repeat the same start command"
        raise RuntimeError(
            "Stopped during Docker check: Docker CLI was not found. "
            f"Install Docker, start its engine, and {retry}."
        )
    try:
        run(docker + ["version", "--format", "{{.Server.Version}}"],
            capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError) as exc:
        denied = docker_access_denied(exc.stderr) if isinstance(exc, subprocess.CalledProcessError) else None
        if denied is not None:
            retry = "open Start Holiday Rush.command again" if shortcut else "repeat the same start command"
            engine = ("the local Docker engine" if context in ("default", "desktop-linux")
                      else f"the Docker engine of context {context!r}")
            raise RuntimeError(
                f"Stopped during Docker check: this account was denied access to the {denied} for {engine}. "
                f"Use a Docker context approved for this account or ask your administrator for access, then {retry}."
            ) from exc
        if context in ("default", "desktop-linux"):
            retry = "open Start Holiday Rush.command again" if shortcut else "retry the same start command"
            raise RuntimeError(
                "Stopped during Docker check: the local Docker engine is unavailable. "
                f"Start Docker and {retry}."
            ) from exc
        raise RuntimeError(
            f"Stopped during Docker check: Docker context {context!r} is unavailable. "
            "Start that Docker engine or pass --docker-context <name>, then repeat the same start command."
        ) from exc


def check_offline_image(docker):
    try:
        run(docker + ["image", "inspect", IMAGE], capture_output=True, timeout=10)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(
            "Stopped during offline image check: Docker timed out while checking the pinned SCO image. "
            "Verify the selected Docker engine is responsive, then repeat the same --offline command."
        ) from exc
    except (OSError, subprocess.SubprocessError) as exc:
        fetch = shlex.join(docker + ["pull", IMAGE])
        raise RuntimeError(
            "Stopped during offline image check: could not verify the pinned SCO image in the selected Docker context. "
            "Make sure that Docker engine is running. "
            f"If the image is missing, run {fetch} while online, then repeat the same --offline command."
        ) from exc


def dataset_dir(folder, provided):
    if provided is not None:
        source = provided.resolve()
        if not source.is_dir():
            raise RuntimeError("--dataset must point to an existing directory containing the inventory CSV files.")
        return source
    if not which("git"):
        raise RuntimeError("Git was not found. Install Git to download the official inventory snapshot.")
    source = folder / "official-data"
    recovery = "Run the same command again or pass --dataset PATH to a local copy of the pinned dataset."
    print("Downloading the official inventory snapshot from GitHub...", flush=True)
    try:
        run(
            ["git", "clone", "--quiet", "--no-checkout", DATA_REPO, str(source)],
            env=os.environ | {"GIT_TERMINAL_PROMPT": "0"}, capture_output=True, timeout=120,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"The official inventory download did not finish within two minutes. {recovery}") from exc
    except (OSError, subprocess.SubprocessError) as exc:
        raise RuntimeError(
            f"Could not download the official inventory snapshot. Check access to GitHub and free disk space. {recovery}"
        ) from exc
    try:
        run(["git", "-C", str(source), "checkout", "--quiet", "--detach", DATA_REV], capture_output=True, timeout=30)
    except (OSError, subprocess.SubprocessError) as exc:
        raise RuntimeError(f"Could not select the pinned inventory revision {DATA_REV}. {recovery}") from exc
    return source / "dataset"


def valid_container_id(value):
    return isinstance(value, str) and len(value) == 64 and all(c in "0123456789abcdef" for c in value)


def owned_container_id(docker, container, owner):
    """Resolve a partial Docker launch without removing another process's container."""
    try:
        result = run(
            docker + ["container", "inspect", "--format", '{{.Id}} {{index .Config.Labels "' + OWNER_LABEL + '"}}',
                      container],
            capture_output=True, text=True, timeout=10,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    fields = result.stdout.split()
    if len(fields) == 2 and fields[1] == owner and valid_container_id(fields[0]):
        return fields[0]
    return None


def sco_reports_alert(docker, container):
    """Read the IRIS status fields without emitting the command's raw output."""
    try:
        response = run(
            docker + ["exec", container, "iris", "qlist", "IRIS"],
            capture_output=True, text=True, timeout=8,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    lines = response.stdout.strip().splitlines()
    if len(lines) != 1:
        return False
    fields = lines[0].split("^")
    return (
        len(fields) >= 9
        and fields[0] == "IRIS"
        and fields[3].partition(",")[0] == "running"
        and fields[8] == "alert"
    )


def wait_for_sco(docker, container):
    deadline = time.monotonic() + 120
    inspection_timed_out = False
    while (remaining := deadline - time.monotonic()) > 0:
        try:
            health = run(
                docker + ["inspect", "-f", "{{.State.Health.Status}}", container],
                capture_output=True, text=True, timeout=min(15, remaining),
            ).stdout.strip()
        except subprocess.TimeoutExpired:
            inspection_timed_out = True
            continue
        inspection_timed_out = False
        if health == "healthy":
            return
        time.sleep(min(2, remaining))
    if inspection_timed_out:
        raise RuntimeError("Docker did not answer the last SCO health check within two minutes. Retry the same start command.")
    if sco_reports_alert(docker, container):
        raise RuntimeError(
            "SCO is running but reports a system alert. The Docker health check did not pass within "
            "two minutes. Check the Docker and IRIS system monitor before retrying."
        )
    raise RuntimeError("SCO did not become healthy within two minutes. Check Docker and restart the demo.")


def build_inventory_seed(dataset):
    print("Validating the inventory CSV files...", flush=True)
    try:
        return run(
            [sys.executable, "scripts/load_crunchco.py", str(dataset), "--include-supply"],
            capture_output=True, timeout=30,
        ).stdout
    except (OSError, subprocess.SubprocessError) as exc:
        raise RuntimeError(
            "Could not validate the inventory CSV files. Use the dataset directory from the pinned revision and retry."
        ) from exc


def prepare(docker, container, dataset, config, env, temp, *, context, seed, guarded_capacity=False):
    print("Loading the official inventory snapshot...", flush=True)
    result = run(
        container_command(docker, container, "iris", "session", "IRIS", "-U", "SC"),
        input=seed, stdout=subprocess.PIPE, timeout=180,
    )
    if b"IS50_IMPORT_OK" not in result.stdout.splitlines():
        raise RuntimeError("The official inventory did not load. Use the pinned dataset and try again.")
    try:
        run(python_flags("scripts.private_lot", *config, "--install"), env=env, timeout=LOT_SERVICE_INSTALL_TIMEOUT)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(
            f"The private SCO lot service did not finish setup within {LOT_SERVICE_INSTALL_TIMEOUT} seconds. "
            "Check Docker and retry the same start command."
        ) from exc
    snapshot = temp / "snapshot.json"
    with snapshot.open("wb") as out:
        run(python_flags("sco.terminal", *config), stdout=out, timeout=150)
    triage = temp / "triage.json"
    run(python_flags("rushproof.triage", str(snapshot), "--priority-sku", "PART001",
                     "--output", str(triage)), timeout=40)
    catalog = temp / "scenarios.json"
    run(python_flags("scripts.build_triage_scenarios", str(triage), str(catalog)), timeout=25)
    recovery = temp / "recovery.json"
    run(python_flags("scripts.build_recovery_scenarios", str(snapshot), str(recovery)), timeout=25)
    supplier = temp / "supplier.json"
    run(python_flags("scripts.build_supplier_coverage", str(catalog), str(supplier), *config,
                     "--supplier-names", str(dataset / "suppliers.csv")), timeout=60)
    workqueue = temp / "workqueue.json"
    print("Verifying inbound recovery scenarios against the loaded snapshot...", flush=True)
    queue_started = time.monotonic()
    queue_command = python_flags("scripts.build_workqueue", str(triage), str(workqueue), *config,
                                 "--snapshot", str(snapshot), "--supplier-names", str(dataset / "suppliers.csv"))
    if guarded_capacity:
        queue_command.append("--guarded-capacity")
    try:
        run(queue_command, timeout=WORKQUEUE_BUILD_TIMEOUT)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(
            f"The order queue and inbound scenarios did not finish within {WORKQUEUE_BUILD_TIMEOUT} seconds. "
            "Retry the same start command."
        ) from exc
    queue_payload = json.loads(workqueue.read_text(encoding="utf-8"))
    performance = queue_payload["supplier_performance"]
    elapsed = time.monotonic() - queue_started
    print(f"Verified the order queue and inbound scenarios in {elapsed:.0f} seconds.", flush=True)
    print("Reconciling the supplier Business KPI in SCO...", flush=True)
    try:
        verified = install_and_reconcile(docker, context, container, performance)
        if verified:
            client = TerminalSQLClient(TerminalConfig.for_target(context, container))
            queue_payload["supplier_delivery_evidence"] = read_supplier_delivery_evidence(
                client, performance, verified["warehouse_id"],
            )
    except (OSError, RuntimeError, ValueError, LookupError, subprocess.SubprocessError) as exc:
        raise RuntimeError(f"Could not verify the native supplier KPI. {exc}") from exc
    if verified:
        performance["native_verification"] = verified
        print("Verified supplier KPI counts and shipment evidence for the warehouse.", flush=True)
        try:
            stock = json.loads(snapshot.read_text(encoding="utf-8"))
            monday_inputs = read_monday_inputs(
                client, verified["warehouse_id"], stock["as_of"], read_supplier_names(dataset / "suppliers.csv"),
            )
            forecast = build_monday(stock, **monday_inputs)
            # The guided queue uses a scarcity tie-break. Keep every forecast row and link the available cases.
            case_ids = queue_payload["cases"]
            forecast["actions"] = [
                action for action in forecast["actions"]
                if parse_qs(urlsplit(action["case"]).query)["case"][0] in case_ids
            ]
            for customer in forecast["customers_at_risk"]:
                customer["case_available"] = customer["order_id"] in case_ids
            queue_payload["monday_forecast"] = forecast
            queue_payload["monday_group_input"] = {
                "snapshot_sha256": forecast["snapshot_sha256"], "inbound": monday_inputs["inbound"],
                "detail_binding": monday_detail_binding(forecast, monday_inputs["inbound"]),
            }
        except (OSError, RuntimeError, ValueError, LookupError, subprocess.SubprocessError) as exc:
            print(f"Monday forecast is unavailable ({type(exc).__name__}).", file=sys.stderr, flush=True)
        else:
            print("Prepared the Monday stock and inbound simulation from SCO.", flush=True)
    else:
        print("This snapshot is outside the native supplier KPI scope.", flush=True)
    try:
        queue_payload["humidity_advisory"] = reviewer_card(docker, context, container, dataset / "locations.csv")
        if queue_payload["humidity_advisory"]["state"] == "verified":
            print("Verified the regional weather issue and humidity Business KPI in SCO.", flush=True)
    except (OSError, RuntimeError, ValueError, LookupError, subprocess.SubprocessError) as exc:
        print(f"Regional humidity evidence is unavailable ({type(exc).__name__}).", file=sys.stderr, flush=True)
    if "monday_forecast" in queue_payload and queue_payload.get("humidity_advisory", {}).get("state") == "verified":
        try:
            dashboard = verify_warehouse_dashboard(docker, context, container)
        except (OSError, RuntimeError, ValueError, LookupError, subprocess.SubprocessError) as exc:
            print(f"Native dashboard proof is unavailable ({type(exc).__name__}).", file=sys.stderr, flush=True)
        else:
            queue_payload["native_warehouse_dashboard"] = {
                **dashboard, "snapshot_sha256": queue_payload["monday_forecast"]["snapshot_sha256"],
            }
            print("Verified the IRIS warehouse dashboard against both SCO Business KPIs and SQL.", flush=True)
    workqueue = temp / "workqueue-verified.json"
    workqueue.write_text(json.dumps(queue_payload, separators=(",", ":")) + "\n", encoding="utf-8")
    return catalog, recovery, supplier, workqueue


def export_snapshot(source, destination):
    """Write an owner-only snapshot at a new local path."""
    temporary = None
    try:
        with source.open("rb") as stock:
            with NamedTemporaryFile(dir=destination.parent, prefix=".review-snapshot-", delete=False) as copy:
                temporary = Path(copy.name)
                copyfileobj(stock, copy)
        try:
            os.link(temporary, destination)
        except OSError as error:
            if error.errno not in {errno.EPERM, errno.ENOTSUP, errno.EXDEV}:
                raise
            # Filesystems without hard links can still create an exclusive local file.
            with temporary.open("rb") as stock:
                descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                try:
                    with os.fdopen(descriptor, "wb") as output:
                        copyfileobj(stock, output)
                except BaseException:
                    destination.unlink(missing_ok=True)
                    raise
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def export_run_snapshot(source: Path, root: Path) -> Path:
    """Preserve a verified snapshot in a separate folder for each launch."""
    root = root.resolve()
    root.mkdir(parents=True, mode=0o700, exist_ok=True)
    folder = Path(mkdtemp(prefix="run-", dir=root))
    destination = folder / "snapshot.json"
    try:
        export_snapshot(source, destination)
    except BaseException:
        with suppress(OSError):
            destination.unlink(missing_ok=True)
        with suppress(OSError):
            folder.rmdir()
        raise
    return destination


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--docker-context", help="use this Docker context instead of detecting the local engine")
    parser.add_argument("--port", type=int, help="require a specific port instead of trying 8762 with fallback")
    parser.add_argument("--live-budget", type=int, default=DEFAULT_LIVE_BUDGET,
                        help="maximum live calls shared by all suggestions (0 disables them)")
    parser.add_argument("--dataset", type=Path, help="reuse an existing copy of the pinned dataset")
    parser.add_argument("--offline", action="store_true",
                        help="use the local dataset and cached SCO image without downloading either")
    parser.add_argument("--prepare-sco-image", action="store_true",
                        help="prepare a temporary local copy of the pinned SCO image before launch")
    snapshot_options = parser.add_mutually_exclusive_group()
    snapshot_options.add_argument("--snapshot-out", type=Path, help="export the verified stock snapshot to a new local file")
    snapshot_options.add_argument("--snapshot-dir", type=Path,
                                  help="save the verified snapshot in a new run folder beneath this directory")
    parser.add_argument("--verify-only", action="store_true", help="verify a fresh install and exit")
    parser.add_argument("--guarded-capacity", action="store_true",
                        help="rehearse guarded eligible-capacity allocation for contextual receipts")
    parser.add_argument("--open-browser", action="store_true", help="open the local review URL after preparation")
    args = parser.parse_args()
    if args.live_budget < 0:
        parser.error("--live-budget must be nonnegative")
    if os.environ.get("RUSHPROOF_REVIEW_SHORTCUT") == "1" and not args.verify_only:
        args.open_browser = True
        if args.snapshot_out is None and args.snapshot_dir is None:
            args.snapshot_dir = Path("review-proofs")
    if args.verify_only and args.open_browser:
        parser.error("--open-browser requires serving the demo")
    if args.offline and args.dataset is None:
        parser.error("--offline requires --dataset PATH to a local copy of the pinned dataset")
    if args.snapshot_out is not None:
        if os.path.lexists(args.snapshot_out):
            parser.error("--snapshot-out must point to a new file")
        if not args.snapshot_out.parent.is_dir() or not os.access(args.snapshot_out.parent, os.W_OK):
            parser.error("--snapshot-out must be in an existing writable directory")
    if args.snapshot_dir is not None and os.path.lexists(args.snapshot_dir) and not args.snapshot_dir.is_dir():
        parser.error("--snapshot-dir must point to a directory")
    if args.port is not None and not 1 <= args.port <= 65535:
        parser.error("--port must be from 1 to 65535")
    cleanup_target = None
    prepared_tag = None
    review_volume = None
    try:
        if args.port is not None and not args.verify_only:
            check_explicit_port(args.port)
        context = select_docker_context(args.docker_context)
        docker = ["docker", "--context", context]
        container = "is50-sco-review-" + secrets.token_hex(5)
        owner = secrets.token_hex(16)
        config = ["--docker-context", context, "--container", container]
        env = os.environ | {"SCO_LOT_PASSWORD": "Iso9!" + secrets.token_hex(16)}
        check_docker(docker, context)
        if args.offline:
            check_offline_image(docker)
        with TemporaryDirectory(prefix="is50-review-") as directory:
            temp = Path(directory)
            dataset = dataset_dir(temp, args.dataset)
            seed = build_inventory_seed(dataset)
            volume_name = "rushproof-sco-review-" + owner
            message = ("Preparing a temporary local copy of the pinned SCO image." if args.prepare_sco_image
                       else "Preparing a private data volume for the pinned SCO image.")
            if not args.offline:
                message += " Docker shows download progress when needed."
            print(message, flush=True)
            review_volume = volume_name
            create_prepared_volume(docker, review_volume, owner)
            runtime_image = IMAGE
            if args.prepare_sco_image:
                image_tag = "rushproof-sco-review:local-" + owner
                runtime_image = prepare_image(
                    docker, IMAGE, image_tag, owner, offline=args.offline, volume_name=review_volume,
                )
                prepared_tag = image_tag
            else:
                prepare_storage(docker, IMAGE, owner, offline=args.offline, volume_name=review_volume)
            storage_options = [*prepared_mount(review_volume), "--env", f"ISC_DATA_DIRECTORY={DURABLE_DIRECTORY}"]
            print("Starting an isolated SCO container.", flush=True)
            try:
                started = run(docker + [
                    "run", "--pull=never", "-d", "--name", container,
                    "--label", "org.odin.workspace=intersystems-50", "--label", f"{OWNER_LABEL}={owner}",
                    "--network", "none", "--cpus", "1.5", "--memory", "2g", "--pids-limit", "384",
                    *storage_options, runtime_image,
                ], stdout=subprocess.PIPE, text=True, timeout=CACHED_LAUNCH_TIMEOUT)
                container_id = started.stdout.strip()
                cleanup_target = container_id if valid_container_id(container_id) else container
            except (KeyboardInterrupt, OSError, subprocess.SubprocessError) as exc:
                cleanup_target = owned_container_id(docker, container, owner)
                if cleanup_target is None and isinstance(exc, (KeyboardInterrupt, subprocess.TimeoutExpired)):
                    time.sleep(1)
                    cleanup_target = owned_container_id(docker, container, owner)
                    if cleanup_target is None:
                        lookup = shlex.join(docker + [
                            "ps", "-a", "--filter", f"label={OWNER_LABEL}={owner}",
                        ])
                        print(f"An interrupted launch could still leave a container. Check with {lookup}.",
                              file=sys.stderr)
                raise
            wait_for_sco(docker, container)
            catalog, recovery, supplier, workqueue = prepare(
                docker, container, dataset, config, env, temp, context=context, seed=seed,
                guarded_capacity=args.guarded_capacity,
            )
            if sco_reports_alert(docker, container):
                print(
                    "SCO reports a system alert after setup. The authenticated inventory and scenario checks "
                    "passed. See the IRIS System Monitor for this alert.",
                    file=sys.stderr, flush=True,
                )
                if not args.prepare_sco_image:
                    print("To try the optional local image preparation, rerun with --prepare-sco-image.",
                          file=sys.stderr, flush=True)
            snapshot_out = args.snapshot_out
            if args.snapshot_dir is not None:
                snapshot_out = export_run_snapshot(temp / "snapshot.json", args.snapshot_dir)
            elif snapshot_out is not None:
                export_snapshot(temp / "snapshot.json", snapshot_out)
            if snapshot_out is not None:
                print(f"Verified stock snapshot exported to {snapshot_out}", flush=True)
            if args.verify_only:
                print("Verified fresh SCO import, authenticated REST and decision catalogs.", flush=True)
                return
            transport = shlex.join(python_flags("scripts.private_lot", *config))
            serve = python_flags("scripts.serve_triage", str(catalog), "--lot-command", transport,
                                 "--recovery-catalog", str(recovery), "--supplier-coverage", str(supplier),
                                 "--workqueue", str(workqueue), "--stock-snapshot", str(temp / "snapshot.json"),
                                 "--live-budget", str(args.live_budget))
            serve += ["--port-fallback"] if args.port is None else ["--port", str(args.port)]
            if args.open_browser:
                serve.append("--open-browser")
            run(serve, env=env)
    except KeyboardInterrupt:
        pass
    except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
        print(f"Could not start the demo. {exc}", file=sys.stderr)
        raise SystemExit(1)
    finally:
        if cleanup_target is not None:
            try:
                run(docker + ["rm", "-f", "-v", cleanup_target], stdout=subprocess.DEVNULL, timeout=30)
            except (OSError, subprocess.SubprocessError):
                print(f"Could not remove the temporary container {container}.", file=sys.stderr)
        if prepared_tag is not None:
            try:
                remove_prepared_image(docker, prepared_tag, owner)
            except (OSError, subprocess.SubprocessError):
                print(f"Could not remove the temporary local SCO image {prepared_tag}.", file=sys.stderr)
        if review_volume is not None:
            try:
                remove_prepared_volume(docker, review_volume, owner)
            except (OSError, subprocess.SubprocessError):
                print(f"Could not remove the temporary SCO storage {review_volume}.", file=sys.stderr)


def _interrupt_launch(_signal, _frame):
    # Terminal disconnects and process managers should use the same cleanup as Ctrl-C.
    raise KeyboardInterrupt


if __name__ == "__main__":
    if hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, _interrupt_launch)
    signal.signal(signal.SIGTERM, _interrupt_launch)
    main()
