"""Prepare a temporary local SCO image for an isolated reviewer launch."""
from __future__ import annotations

from contextlib import contextmanager
import json
import re
import shlex
import subprocess
import sys
import time


OWNER_LABEL = "org.odin.review-prepared"
DURABLE_DIRECTORY = "/proof/durable"
IMAGE_ID = re.compile(r"sha256:[0-9a-f]{64}")
CONTAINER_ID = re.compile(r"[0-9a-f]{64}")
PREPARE = """set sc=##class(SYS.Container).PreventFailoverMessage()
write "IS50_PREPARED|",$SYSTEM.Status.IsOK(sc),!
set sc=##class(SYS.Container).PreventJournalRolloverMessage()
write "IS50_JOURNAL_PREPARED|",$SYSTEM.Status.IsOK(sc),!
halt
"""


def _run(docker, *args, show_progress=False, **options):
    return subprocess.run([*docker, *args], text=True, stdout=subprocess.PIPE,
                          stderr=None if show_progress else subprocess.PIPE, **options)


def _owned_container(docker, name, owner):
    result = _run(docker, "container", "inspect", "--format",
                  '{{.Id}} {{index .Config.Labels "' + OWNER_LABEL + '"}}', name,
                  check=False, timeout=12)
    values = result.stdout.split()
    if (result.returncode == 0 and len(values) == 2 and values[1] == owner
            and CONTAINER_ID.fullmatch(values[0])):
        return values[0]
    return None


def _image_config(docker, image):
    result = _run(docker, "image", "inspect", "--format", "{{json .Config}}", image, check=True, timeout=15)
    return json.loads(result.stdout)


def _runtime_contract(config):
    return (
        config.get("Entrypoint"), config.get("Cmd") or [], config.get("Healthcheck"),
        config.get("User"), config.get("Env"), config.get("WorkingDir"), config.get("Volumes"),
    )


def remove_prepared_image(docker, image_tag, owner):
    """Remove only a prepared tag that belongs to this launch."""
    result = _run(docker, "image", "inspect", "--format",
                  '{{.Id}} {{index .Config.Labels "' + OWNER_LABEL + '"}}', image_tag,
                  check=False, timeout=12)
    values = result.stdout.split()
    if (result.returncode == 0 and len(values) == 2 and values[1] == owner
            and IMAGE_ID.fullmatch(values[0])):
        _run(docker, "image", "rm", image_tag, check=True, timeout=35)
        return True
    return False


def _volume_owner(docker, name):
    result = _run(docker, "volume", "inspect", "--format", '{{index .Labels "' + OWNER_LABEL + '"}}',
                  name, check=False, timeout=12)
    return result.stdout.strip() if result.returncode == 0 else None


def create_prepared_volume(docker, name, owner):
    if _volume_owner(docker, name) is not None:
        raise RuntimeError("The temporary SCO storage name is already in use. Retry the same command.")
    try:
        _run(docker, "volume", "create", "--label", f"{OWNER_LABEL}={owner}", name, check=True, timeout=25)
    except (KeyboardInterrupt, subprocess.TimeoutExpired):
        time.sleep(1)
        remove_prepared_volume(docker, name, owner)
        raise
    if _volume_owner(docker, name) != owner:
        raise RuntimeError("Could not verify ownership of the temporary SCO storage.")


def remove_prepared_volume(docker, name, owner):
    if _volume_owner(docker, name) == owner:
        _run(docker, "volume", "rm", name, check=True, timeout=30)


def prepared_mount(name):
    return ["--mount", f"type=volume,source={name},target=/proof,volume-nocopy"]


def _initialize_prepared_storage(docker, container):
    uid = _run(docker, "exec", container, "id", "-u", check=True, timeout=10).stdout.strip()
    gid = _run(docker, "exec", container, "id", "-g", check=True, timeout=10).stdout.strip()
    if not uid.isascii() or not gid.isascii() or not uid.isdecimal() or not gid.isdecimal() or int(uid) == 0:
        raise RuntimeError("Could not verify the SCO image's storage user.")
    _run(docker, "exec", "--user", "0", container, "install", "-d", "-m", "0770", "-o", uid, "-g", gid,
         DURABLE_DIRECTORY, check=True, timeout=15)


@contextmanager
def _storage_builder(docker, image, owner, *, offline, volume_name):
    builder = f"is50-sco-prep-{owner}"
    label = f"{OWNER_LABEL}={owner}"
    pull_policy = ["--pull=never"] if offline else []
    mount = prepared_mount(volume_name) if volume_name is not None else []
    container = None
    uncertain = False
    try:
        try:
            _run(docker, "run", *pull_policy, "-d", "--name", builder, "--label", label,
                 "--hostname", "buildkitsandbox", "--network", "none", "--cpus", "1.5",
                 "--memory", "2g", "--pids-limit", "384", *mount, "--entrypoint", "/bin/sh",
                 image, "-c", "exec sleep 600", check=True, timeout=360 if offline else 900,
                 show_progress=not offline)
        except subprocess.TimeoutExpired as error:
            uncertain = True
            if offline:
                raise
            fetch = shlex.join([*docker, "pull", image])
            raise RuntimeError("Docker did not start SCO preparation within 15 minutes. "
                               f"On a slow connection, run {fetch}, then retry the same start command.") from error
        container = _owned_container(docker, builder, owner)
        if container is None:
            raise RuntimeError("Could not verify ownership of the temporary SCO builder.")
        if volume_name is not None:
            _initialize_prepared_storage(docker, container)
        yield container
    except (KeyboardInterrupt, subprocess.TimeoutExpired):
        uncertain = True
        raise
    finally:
        pending_failure = sys.exc_info()[0] is not None
        try:
            if container is None:
                try:
                    container = _owned_container(docker, builder, owner)
                except (OSError, subprocess.SubprocessError):
                    if not uncertain:
                        raise
            if container is None and uncertain:
                time.sleep(1)
                container = _owned_container(docker, builder, owner)
            if container is not None:
                _run(docker, "rm", "-f", "-v", container, check=True, timeout=35)
            elif uncertain:
                print(f"Could not confirm cleanup of the temporary SCO builder {builder}.", file=sys.stderr)
        except (OSError, subprocess.SubprocessError):
            if not pending_failure:
                raise
            print(f"Could not confirm cleanup of the temporary SCO builder {builder}.", file=sys.stderr)


def prepare_storage(docker, image, owner, *, offline, volume_name):
    """Initialize fresh storage using the stock image, without starting IRIS in the initializer."""
    try:
        with _storage_builder(docker, image, owner, offline=offline, volume_name=volume_name):
            pass
    except (OSError, subprocess.SubprocessError) as error:
        raise RuntimeError("SCO storage preparation stopped. Check Docker and repeat the start command.") from error


def prepare_image(docker, base_image, image_tag, owner, *, offline=False, volume_name=None):
    """Clone the pinned image with the vendor's documented build preparation."""
    label = f"{OWNER_LABEL}={owner}"
    tag_exists = _run(docker, "image", "inspect", image_tag, check=False, timeout=12)
    if tag_exists.returncode == 0:
        raise RuntimeError("The temporary SCO image tag is already in use. Retry the same command.")
    prepared = False
    uncertain = False
    commit_attempted = False
    try:
        with _storage_builder(docker, base_image, owner, offline=offline, volume_name=volume_name) as container:
            base_config = _image_config(docker, base_image)
            _run(docker, "exec", container, "iris", "start", "IRIS", "nostu", "quietly", check=True, timeout=65)
            session = _run(docker, "exec", "-i", container, "iris", "session", "IRIS", "-B", "-U", "%SYS",
                           input=PREPARE, check=True, timeout=40)
            confirmed = {line for line in session.stdout.splitlines() if line.startswith("IS50_")}
            if confirmed != {"IS50_PREPARED|1", "IS50_JOURNAL_PREPARED|1"}:
                raise RuntimeError("SCO did not confirm local image preparation.")
            stopped = _run(docker, "exec", container, "iris", "session", "IRIS", "-B", "-U", "%SYS",
                           "INTNOSHUT^SHUTDOWN", check=False, timeout=65)
            state = _run(docker, "exec", container, "iris", "qlist", "IRIS", check=True, timeout=12).stdout.split("^")
            if (stopped.returncode not in (0, 5) or "Shutdown complete" not in (stopped.stdout + stopped.stderr)
                    or len(state) < 4 or not state[3].lower().startswith("down")):
                raise RuntimeError("The temporary SCO builder did not shut down cleanly.")
            commit_attempted = True
            result = _run(
                docker, "commit", "--change", "ENTRYPOINT " + json.dumps(base_config["Entrypoint"]),
                "--change", "CMD " + json.dumps(base_config.get("Cmd") or []), "--change", f"LABEL {label}",
                container, image_tag, check=True, timeout=120,
            )
            image_id = result.stdout.strip()
            if not IMAGE_ID.fullmatch(image_id):
                raise RuntimeError("Docker did not identify the prepared image.")
            prepared_config = _image_config(docker, image_id)
            if (prepared_config.get("Labels", {}).get(OWNER_LABEL) != owner
                    or _runtime_contract(prepared_config) != _runtime_contract(base_config)):
                raise RuntimeError("The prepared image changed its runtime configuration.")
        prepared = True
        return image_id
    except KeyboardInterrupt:
        uncertain = True
        raise
    except (OSError, subprocess.SubprocessError) as error:
        uncertain = isinstance(error, subprocess.TimeoutExpired)
        raise RuntimeError("Local SCO image preparation stopped. Check Docker and repeat the same start command.") from error
    finally:
        if not prepared and commit_attempted:
            try:
                if not remove_prepared_image(docker, image_tag, owner) and uncertain:
                    time.sleep(1)
                    remove_prepared_image(docker, image_tag, owner)
            except (OSError, subprocess.SubprocessError):
                print(f"Could not confirm cleanup of the temporary SCO image {image_tag}.", file=sys.stderr)
