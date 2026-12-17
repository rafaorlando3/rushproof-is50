"""Load and verify official data inside the dedicated SCO Compose image."""

import json
import os
from pathlib import Path
import secrets
import shlex
import subprocess
import sys
import time

from sco.terminal import TerminalConfig, TerminalSQLClient
from scripts.compose_status import RUNTIME, iris_state
from scripts.private_lot import COMPOSE_CONTAINER, COMPOSE_CONTEXT, require_isolation
from scripts.review_start import build_inventory_seed, prepare, python_flags


DATASET = Path("/opt/rushproof/dataset")


def await_native_sco():
    print("Waiting for the local SCO instance...", flush=True)
    deadline = time.monotonic() + 120
    state = "starting"
    while time.monotonic() < deadline:
        state = iris_state()
        if state == "ready":
            try:
                TerminalSQLClient(TerminalConfig.in_container()).query(
                    "SELECT TOP 1 uid FROM SC_Data.Location"
                )
            except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
                pass
            else:
                return
        time.sleep(2)
    if state == "alert":
        raise RuntimeError("IRIS reports a system alert. Check docker compose logs rushproof before retrying.")
    raise RuntimeError("The local SCO instance did not become ready within two minutes.")


def verified_catalogs():
    marker = RUNTIME / "bootstrap-in-progress"
    ready = RUNTIME / "bootstrap-complete"
    snapshot = RUNTIME / "snapshot.json"
    artifacts = (RUNTIME / "scenarios.json", RUNTIME / "recovery.json",
                 RUNTIME / "supplier.json", RUNTIME / "workqueue-verified.json")
    credentials = RUNTIME / "lot-password"

    if not ready.is_file():
        try:
            marker.touch(exist_ok=False)
        except FileExistsError as exc:
            error = RUNTIME / "bootstrap-error"
            if error.is_file():
                raise RuntimeError(error.read_text(encoding="utf-8")) from exc
            raise RuntimeError("The previous setup was interrupted. Run docker compose down, then run the launcher again.") from exc
        secret = "Iso9!" + secrets.token_hex(16)
        with os.fdopen(os.open(credentials, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
            stream.write(secret)
        os.environ["SCO_LOT_PASSWORD"] = secret
        config = ("--docker-context", COMPOSE_CONTEXT, "--container", COMPOSE_CONTAINER)
        prepare(None, COMPOSE_CONTAINER, DATASET, config, os.environ.copy(), RUNTIME,
                context=COMPOSE_CONTEXT, seed=build_inventory_seed(DATASET))
        workqueue = json.loads(artifacts[-1].read_text())
        if "monday_forecast" not in workqueue or "monday_group_input" not in workqueue:
            raise RuntimeError("The native SCO checks did not produce the verified Monday panel.")
        ready.touch()
        marker.unlink()
    os.environ["SCO_LOT_PASSWORD"] = credentials.read_text()
    return snapshot, artifacts


def main():
    try:
        require_isolation(None, COMPOSE_CONTAINER)
    except ValueError as exc:
        print(f"RushProof setup failed: {exc}", file=sys.stderr, flush=True)
        return 1
    try:
        await_native_sco()
        snapshot, artifacts = verified_catalogs()
        catalog, recovery, supplier, workqueue = map(str, artifacts)
        lot = shlex.join(python_flags("scripts.private_lot", "--docker-context", COMPOSE_CONTEXT,
                                    "--container", COMPOSE_CONTAINER))
        command = python_flags("scripts.serve_triage", catalog, "--recovery-catalog", recovery,
                               "--supplier-coverage", supplier, "--workqueue", workqueue,
                               "--stock-snapshot", str(snapshot), "--lot-command", lot,
                               "--compose-bind", "--live-budget", "0", "--voice-budget", "0")
        (RUNTIME / "bootstrap-error").unlink(missing_ok=True)
        with open(RUNTIME / "shortage-open.log", "ab") as log:
            # Sam's short-stock decision becomes a native SCO issue (about a minute). The panel shows progress or the reason.
            subprocess.Popen(python_flags("scripts.native_shortage_issue", "open"), stdout=log, stderr=log,
                             stdin=subprocess.DEVNULL, start_new_session=True)
        os.execv(command[0], command)
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as exc:
        reason = " ".join(str(exc).split())[:320] or type(exc).__name__
        try:
            draft = RUNTIME / "bootstrap-error.tmp"
            draft.write_text(reason, encoding="utf-8")
            draft.replace(RUNTIME / "bootstrap-error")
        except OSError as record_error:
            print(f"Could not preserve the setup error: {record_error}", file=sys.stderr, flush=True)
        print(f"RushProof setup failed: {reason}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
