"""Fault injection for prepared-image ownership, without a Docker process."""

from contextlib import redirect_stderr
from copy import deepcopy
from importlib import import_module
from io import StringIO
import json
import re
import subprocess
import unittest
from unittest.mock import patch


CONTEXT = ["docker", "--context", "in-memory-only"]
BASE_IMAGE = "test.invalid/sco@sha256:" + "a" * 64
PREPARED_TAG = "is50-prepared:" + "2" * 32
PREPARED_VOLUME = "is50-prepared-" + "2" * 32
BASE_ID = "sha256:" + "a" * 64
BUILDER_ID = "b" * 64
IMAGE_ID = "sha256:" + "c" * 64
FOREIGN_CONTAINER_ID = "d" * 64
FOREIGN_IMAGE_ID = "sha256:" + "e" * 64
FOREIGN_BUILDER_ID = "f" * 64
OWNER = "2" * 32
FOREIGN_OWNER = "3" * 32
OWNER_LABEL = "org.odin.review-prepared"
BUILDER_NAME = f"is50-sco-prep-{OWNER}"


def option(args, name, default=None):
    return args[args.index(name) + 1] if name in args else default


def render(record, fmt):
    if fmt is None:
        return json.dumps([record])

    def lookup(path):
        fields = path.strip(".").split(".") if path != "." else []
        value = record
        for field in fields:
            value = value[field]
        return value

    def replace(match):
        expression = match[1].strip()
        indexed = re.fullmatch(r'index (\.[.\w]+) "([^"]+)"', expression)
        if indexed:
            return lookup(indexed[1]).get(indexed[2], "<no value>")
        if expression.startswith("json "):
            return json.dumps(lookup(expression[5:]))
        value = lookup(expression)
        return json.dumps(value) if isinstance(value, bool) else str(value)

    return re.sub(r"{{(.*?)}}", replace, fmt)


class DockerDouble:
    """State changes precede injected Docker client timeouts, as on a real daemon."""

    def __init__(self, fault=None):
        config = {
            "Entrypoint": ["/iris-main"], "Cmd": ["--after", "/initialize"],
            "User": "51773", "Healthcheck": {"Test": ["CMD", "/health"]}, "Labels": {},
        }
        self.images = {BASE_IMAGE: {"Id": BASE_ID, "RepoTags": [], "Config": config}}
        self.containers = {"other-project": self.container(FOREIGN_CONTAINER_ID, FOREIGN_OWNER, config)}
        self.volumes = {}
        self.fault = fault
        self.calls = []
        self.timeouts = []
        self.removed_containers = []
        self.removed_images = []
        self.running = False

    @staticmethod
    def container(identifier, owner, config):
        result = deepcopy(config)
        result["Labels"][OWNER_LABEL] = owner
        return {"Id": identifier, "Config": result, "State": {"Running": True, "ExitCode": 0}}

    def add_foreign_builder(self):
        self.containers[BUILDER_NAME] = self.container(
            FOREIGN_BUILDER_ID, FOREIGN_OWNER, self.images[BASE_IMAGE]["Config"],
        )

    def add_foreign_tag(self):
        self.images[PREPARED_TAG] = {"Id": FOREIGN_IMAGE_ID, "RepoTags": [PREPARED_TAG], "Config": {
            **self.images[BASE_IMAGE]["Config"], "Labels": {OWNER_LABEL: FOREIGN_OWNER},
        }}

    @staticmethod
    def locate(records, target):
        if target in records:
            return target, records[target]
        return next(((key, item) for key, item in records.items() if item["Id"] == target), (None, None))

    def __call__(self, docker, *args, **kwargs):
        assert docker == CONTEXT, docker
        self.calls.append(args)

        def result(stdout="", status=0, stderr=""):
            command = [*docker, *args]
            if status and kwargs.get("check", True):
                raise subprocess.CalledProcessError(status, command, output=stdout, stderr=stderr)
            return subprocess.CompletedProcess(command, status, stdout, stderr)

        def timeout_at(stage):
            if self.fault != stage:
                return
            self.timeouts.append(stage)
            raise subprocess.TimeoutExpired([*docker, *args], kwargs.get("timeout", 1))

        noun, *tail = args
        if noun == "volume":
            operation, name = tail[0], tail[-1]
            if operation == "inspect":
                if name not in self.volumes:
                    return result(status=1, stderr="No such volume")
                record = {"Labels": {OWNER_LABEL: self.volumes[name]}}
                return result(render(record, option(tail, "--format")) + "\n")
            if operation == "create":
                self.volumes.setdefault(name, option(tail, "--label").split("=", 1)[1])
                return result(name + "\n")
            if operation == "rm":
                del self.volumes[name]
                return result()
        if noun in {"image", "container"} and tail[0] == "inspect":
            records = self.images if noun == "image" else self.containers
            _, record = self.locate(records, tail[-1])
            if record is None:
                return result(status=1, stderr="No such " + noun)
            return result(render(record, option(tail, "--format", option(tail, "-f"))) + "\n")
        if noun == "pull":
            assert BASE_IMAGE in tail, args
            return result()
        if noun == "run":
            name = option(tail, "--name")
            assert name == BUILDER_NAME and BASE_IMAGE in tail, args
            assert f"{OWNER_LABEL}={OWNER}" in tail, args
            timeout_at("run-foreign-name")
            if name in self.containers:
                return result(status=125, stderr="Name already in use")
            self.containers[name] = self.container(BUILDER_ID, OWNER, self.images[BASE_IMAGE]["Config"])
            timeout_at("run-created")
            return result(BUILDER_ID + "\n")
        if noun == "exec":
            assert BUILDER_ID in tail or BUILDER_NAME in tail, args
            if "id" in tail:
                return result("51773\n")
            if "install" in tail:
                assert tail[:2] == ["--user", "0"], args
                assert tail[-1] == "/proof/durable", args
                return result()
            if "qlist" in tail:
                lifecycle = "running" if self.running else "down"
                return result(f"IRIS^^^{lifecycle}^^^^^normal\n")
            if any("SHUTDOWN" in part.upper() for part in tail):
                self.running = False
                return result("Shutdown complete\n")
            if "start" in tail:
                self.running = True
                return result()
            if "session" in tail:
                return result("IS50_PREPARED|1\nIS50_JOURNAL_PREPARED|1\n")
        if noun == "commit":
            assert tail[-2:] == [BUILDER_ID, PREPARED_TAG], args
            assert f"LABEL {OWNER_LABEL}={OWNER}" in tail, args
            _, container = self.locate(self.containers, BUILDER_ID)
            assert container is not None, "A commit requires the observed builder"
            self.images[PREPARED_TAG] = {"Id": IMAGE_ID, "RepoTags": [PREPARED_TAG],
                                        "Config": deepcopy(container["Config"])}
            if self.fault == "commit-without-healthcheck":
                self.images[PREPARED_TAG]["Config"]["Healthcheck"] = None
            if self.fault == "commit-replaced":
                self.add_foreign_tag()
                timeout_at("commit-replaced")
            timeout_at("commit-created")
            return result(IMAGE_ID + "\n")
        if noun == "rm" or noun == "container" and tail[0] == "rm":
            key, record = self.locate(self.containers, tail[-1])
            if record is None:
                return result(status=1, stderr="No such container")
            self.removed_containers.append((tail[-1], record["Id"]))
            del self.containers[key]
            return result()
        if noun == "image" and tail[0] in {"rm", "remove"} or noun == "rmi":
            key, record = self.locate(self.images, tail[-1])
            if record is None:
                return result(status=1, stderr="No such image")
            self.removed_images.append((tail[-1], record["Id"]))
            del self.images[key]
            return result()
        raise AssertionError(f"Unexpected Docker call: {args!r}")


class LateDockerDouble(DockerDouble):
    """Publish the resource after the client's first inspection returns empty."""

    def __init__(self, stage):
        super().__init__()
        self.stage = stage
        if stage == "run":
            self.records, self.name, self.kind = self.containers, BUILDER_NAME, "container"
        else:
            self.records, self.name, self.kind = self.images, PREPARED_TAG, "image"
        self.pending = None

    def __call__(self, docker, *args, **kwargs):
        reply = super().__call__(docker, *args, **kwargs)
        if args[0] == self.stage:
            self.pending = self.records.pop(self.name)
            raise subprocess.TimeoutExpired([*docker, *args], kwargs["timeout"])
        if self.pending and args[:2] == (self.kind, "inspect") and args[-1] == self.name:
            assert reply.returncode != 0
            self.records[self.name] = self.pending
            self.pending = None
        return reply


class DockerDoubleTests(unittest.TestCase):
    def test_failure_fixtures_act_after_creating_daemon_state(self):
        run = DockerDouble("run-created")
        with self.assertRaises(subprocess.TimeoutExpired):
            run(CONTEXT, "run", "--name", BUILDER_NAME, "--label", f"{OWNER_LABEL}={OWNER}", BASE_IMAGE)
        self.assertEqual(run.containers[BUILDER_NAME]["Id"], BUILDER_ID)

        commit = DockerDouble("commit-created")
        commit(CONTEXT, "run", "--name", BUILDER_NAME, "--label", f"{OWNER_LABEL}={OWNER}", BASE_IMAGE)
        with self.assertRaises(subprocess.TimeoutExpired):
            commit(CONTEXT, "commit", "--change", f"LABEL {OWNER_LABEL}={OWNER}", BUILDER_ID, PREPARED_TAG)
        self.assertEqual(commit.images[PREPARED_TAG]["Id"], IMAGE_ID)


class ReviewImageOwnershipTests(unittest.TestCase):
    def setUp(self):
        self.image = import_module("scripts.review_image")

    def prepare(self, docker, *, volume_name=None, offline=True):
        with (
            patch.object(self.image, "_run", side_effect=docker),
            patch.object(self.image.time, "sleep"),
            patch.object(subprocess, "run", side_effect=AssertionError("test must not spawn Docker")),
        ):
            return self.image.prepare_image(
                CONTEXT, BASE_IMAGE, PREPARED_TAG, OWNER, offline=offline, volume_name=volume_name,
            )

    def test_builder_can_show_download_progress_without_losing_the_container_id(self):
        with patch.object(subprocess, "run") as command:
            self.image._run(CONTEXT, "run", BASE_IMAGE, show_progress=True, timeout=900)
            self.image._run(CONTEXT, "run", BASE_IMAGE, timeout=360)
        online, offline = command.call_args_list
        self.assertEqual(online.kwargs["stdout"], subprocess.PIPE)
        self.assertIsNone(online.kwargs["stderr"])
        self.assertEqual(offline.kwargs["stderr"], subprocess.PIPE)

    def test_online_builder_timeout_gives_pinned_recovery_command_and_cleans_up(self):
        docker = DockerDouble("run-created")
        with self.assertRaisesRegex(RuntimeError, "15 minutes") as stopped:
            self.prepare(docker, offline=False)
        self.assertIn(f"pull {BASE_IMAGE}", str(stopped.exception))
        self.assertNotIn(BUILDER_NAME, docker.containers)

    def test_failed_builder_inspection_preserves_original_recovery_and_reports_uncertainty(self):
        for inspect_times_out in (True, False):
            with self.subTest(inspect_times_out=inspect_times_out):
                docker = DockerDouble("run-created")
                inspections = []

                def unavailable(docker_context, *args, **kwargs):
                    if args[:2] != ("container", "inspect"):
                        return docker(docker_context, *args, **kwargs)
                    inspections.append(args[-1])
                    command = [*docker_context, *args]
                    if inspect_times_out:
                        raise subprocess.TimeoutExpired(command, kwargs["timeout"])
                    return subprocess.CompletedProcess(command, 1, stdout="", stderr="Cannot connect to Docker")

                output = StringIO()
                with redirect_stderr(output), self.assertRaisesRegex(RuntimeError, "15 minutes") as stopped:
                    self.prepare(unavailable, offline=False)
                self.assertIn(f"pull {BASE_IMAGE}", str(stopped.exception))
                self.assertIn(f"Could not confirm cleanup of the temporary SCO builder {BUILDER_NAME}.", output.getvalue())
                self.assertEqual(inspections, [BUILDER_NAME, BUILDER_NAME])
                self.assertEqual(docker.removed_containers, [])
                self.assertEqual(docker.removed_images, [])

    def test_owned_storage_is_prepared_for_iris_and_removed_without_force(self):
        docker = DockerDouble()
        with patch.object(self.image, "_run", side_effect=docker):
            self.image.create_prepared_volume(CONTEXT, PREPARED_VOLUME, OWNER)
            self.assertEqual(docker.volumes[PREPARED_VOLUME], OWNER)
            self.assertEqual(self.prepare(docker, volume_name=PREPARED_VOLUME), IMAGE_ID)
            self.image.remove_prepared_volume(CONTEXT, PREPARED_VOLUME, OWNER)
        builder = next(call for call in docker.calls if call[0] == "run")
        self.assertIn(f"type=volume,source={PREPARED_VOLUME},target=/proof,volume-nocopy", builder)
        self.assertIn(("exec", "--user", "0", BUILDER_ID, "install", "-d", "-m", "0770", "-o", "51773",
                       "-g", "51773", "/proof/durable"), docker.calls)
        self.assertIn(("volume", "rm", PREPARED_VOLUME), docker.calls)

    def test_stock_image_initializes_only_its_storage_and_keeps_the_base_image(self):
        docker = DockerDouble()
        with patch.object(self.image, "_run", side_effect=docker):
            self.image.create_prepared_volume(CONTEXT, PREPARED_VOLUME, OWNER)
            self.image.prepare_storage(CONTEXT, BASE_IMAGE, OWNER, offline=False, volume_name=PREPARED_VOLUME)
            self.image.remove_prepared_volume(CONTEXT, PREPARED_VOLUME, OWNER)
        builder = next(call for call in docker.calls if call[0] == "run")
        self.assertIn(BASE_IMAGE, builder)
        self.assertNotIn("--pull=never", builder)
        self.assertFalse(any(call[0] == "commit" or "iris" in call for call in docker.calls))
        self.assertEqual(docker.removed_containers, [(BUILDER_ID, BUILDER_ID)])
        self.assertEqual(docker.images[BASE_IMAGE]["Id"], BASE_ID)
        inspected = [call[-1] for call in docker.calls if call[:2] == ("container", "inspect")]
        self.assertEqual(inspected, [BUILDER_NAME])

    def test_foreign_storage_is_neither_reused_nor_removed(self):
        docker = DockerDouble()
        docker.volumes[PREPARED_VOLUME] = FOREIGN_OWNER
        with patch.object(self.image, "_run", side_effect=docker):
            with self.assertRaisesRegex(RuntimeError, "storage name is already in use"):
                self.image.create_prepared_volume(CONTEXT, PREPARED_VOLUME, OWNER)
            self.image.remove_prepared_volume(CONTEXT, PREPARED_VOLUME, OWNER)
        self.assertEqual(docker.volumes, {PREPARED_VOLUME: FOREIGN_OWNER})
        self.assertFalse(any(call[:2] in (("volume", "create"), ("volume", "rm")) for call in docker.calls))

    def test_timeout_recovers_resources_that_appear_after_first_inspection(self):
        for stage in ("run", "commit"):
            with self.subTest(stage=stage):
                docker = LateDockerDouble(stage)
                with self.assertRaises(RuntimeError):
                    self.prepare(docker)
                self.assertNotIn(docker.name, docker.records)
                self.assertIsNone(docker.pending)
                self.assertEqual(docker.containers["other-project"]["Id"], FOREIGN_CONTAINER_ID)

    def test_a_prepared_image_with_a_missing_healthcheck_cannot_launch(self):
        docker = DockerDouble("commit-without-healthcheck")
        with self.assertRaisesRegex(RuntimeError, "changed its runtime configuration"):
            self.prepare(docker)
        self.assertNotIn(PREPARED_TAG, docker.images)
        self.assertEqual(docker.removed_images, [(PREPARED_TAG, IMAGE_ID)])
        self.assertEqual(docker.images[BASE_IMAGE]["Id"], BASE_ID)

    def test_timeout_after_builder_creation_removes_only_owned_container_by_immutable_id(self):
        docker = DockerDouble("run-created")
        with self.assertRaises((OSError, RuntimeError, subprocess.SubprocessError)):
            self.prepare(docker)
        self.assertEqual(docker.timeouts, ["run-created"])
        self.assertNotIn(BUILDER_NAME, docker.containers)
        self.assertEqual(docker.removed_containers, [(BUILDER_ID, BUILDER_ID)])
        self.assertEqual(docker.containers["other-project"]["Id"], FOREIGN_CONTAINER_ID)
        self.assertEqual(docker.images[BASE_IMAGE]["Id"], BASE_ID)

    def test_timeout_on_existing_foreign_builder_leaves_it_untouched(self):
        docker = DockerDouble("run-foreign-name")
        docker.add_foreign_builder()
        before = deepcopy(docker.containers)
        with self.assertRaises((OSError, RuntimeError, subprocess.SubprocessError)):
            self.prepare(docker)
        self.assertEqual(docker.timeouts, ["run-foreign-name"])
        self.assertEqual(docker.containers, before)
        self.assertEqual(docker.removed_containers, [])

    def test_commit_timeout_after_tag_creation_removes_only_owned_partial_tag_and_builder(self):
        docker = DockerDouble("commit-created")
        with self.assertRaises((OSError, RuntimeError, subprocess.SubprocessError)):
            self.prepare(docker)
        self.assertEqual(docker.timeouts, ["commit-created"])
        self.assertEqual(docker.removed_images, [(PREPARED_TAG, IMAGE_ID)])
        self.assertEqual(docker.removed_containers, [(BUILDER_ID, BUILDER_ID)])
        self.assertNotIn(PREPARED_TAG, docker.images)
        self.assertNotIn(BUILDER_NAME, docker.containers)
        self.assertEqual(docker.images[BASE_IMAGE]["Id"], BASE_ID)
        self.assertEqual(docker.containers["other-project"]["Id"], FOREIGN_CONTAINER_ID)

    def test_removal_never_touches_a_foreign_tag(self):
        docker = DockerDouble()
        docker.add_foreign_tag()
        images = deepcopy(docker.images)
        with (
            patch.object(self.image, "_run", side_effect=docker),
            patch.object(subprocess, "run", side_effect=AssertionError("test must not spawn Docker")),
        ):
            self.image.remove_prepared_image(CONTEXT, PREPARED_TAG, OWNER)
        self.assertEqual(docker.images, images)
        self.assertEqual(docker.removed_images, [])

    def test_preflight_rejects_existing_foreign_tag_before_starting_builder(self):
        docker = DockerDouble()
        docker.add_foreign_tag()
        images = deepcopy(docker.images)
        with self.assertRaises(RuntimeError):
            self.prepare(docker)
        self.assertEqual(docker.images, images)
        self.assertEqual(docker.removed_images, [])
        self.assertFalse(any(command[0] in {"run", "commit"} for command in docker.calls))

    def test_commit_timeout_preserves_foreign_tag_present_at_cleanup(self):
        docker = DockerDouble("commit-replaced")
        with self.assertRaises((OSError, RuntimeError, subprocess.SubprocessError)):
            self.prepare(docker)
        self.assertEqual(docker.timeouts, ["commit-replaced"])
        self.assertEqual(docker.images[PREPARED_TAG]["Id"], FOREIGN_IMAGE_ID)
        self.assertEqual(docker.removed_images, [])
        self.assertEqual(docker.removed_containers, [(BUILDER_ID, BUILDER_ID)])

    def test_success_returns_committed_id_and_leaves_tag_for_the_caller(self):
        docker = DockerDouble()
        image_id = self.prepare(docker)
        self.assertEqual(image_id.removeprefix("sha256:"), IMAGE_ID.removeprefix("sha256:"))
        self.assertEqual(docker.images[PREPARED_TAG]["Config"]["Labels"][OWNER_LABEL], OWNER)
        self.assertEqual(docker.removed_containers, [(BUILDER_ID, BUILDER_ID)])
        self.assertEqual(docker.removed_images, [])
        self.assertFalse(any(command[0] == "pull" for command in docker.calls), "offline must not pull")


if __name__ == "__main__":
    unittest.main()
