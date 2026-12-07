"""Read SCO native SQL through the private IRIS session.

Two transports reach the same ``iris session IRIS -U <namespace>`` as the same instance user:

* ``docker`` (default, unchanged): from the host, ``docker --context <ctx> exec -i <container> iris session ...``,
  only for a container labelled ``org.odin.workspace=intersystems-50``;
* ``local``: from inside an image derived from the pinned SCO image, ``iris session ...`` directly. It is
  allowed only where the image sets ``IS50_SCO_IN_CONTAINER=intersystems-50``, ``iris`` is on the PATH and the
  IRIS installation directory exists. It never calls ``docker`` and needs no host Docker socket.
"""

import argparse
from collections.abc import Sequence
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

from sco.client import AtelierSQLClient, SCOSchemaError, SCONativeError
from sco.extract import extract_snapshot_from_sco


_ROW = "IS50_SQL_ROW|"
_DONE = "IS50_SQL_DONE|"
WORKSPACE = "intersystems-50"
IN_CONTAINER_MARKER = "IS50_SCO_IN_CONTAINER"
COMPOSE_CONTEXT = "compose"
COMPOSE_CONTAINER = "rushproof-is50"
TRANSPORTS = ("docker", "local")
_NAMESPACE = re.compile(r"^%?[A-Z][A-Z0-9]{0,30}$")


def _literal(value):
    if not isinstance(value, str) or any(ord(char) < 32 for char in value):
        raise ValueError("Terminal SQL expects single-line strings")
    return '"' + value.replace('"', '""') + '"'


@dataclass(frozen=True)
class TerminalConfig:
    docker_context: str | None
    container: str = "is50-sco-proof"
    namespace: str = "SC"
    transport: str = "docker"

    def __post_init__(self):
        if self.transport not in TRANSPORTS:
            raise ValueError(f"Unknown SCO transport {self.transport!r}; use one of {', '.join(TRANSPORTS)}")
        if not isinstance(self.namespace, str) or not _NAMESPACE.match(self.namespace):
            raise ValueError("The IRIS namespace must be an uppercase namespace name")
        if self.transport == "docker" and not (isinstance(self.docker_context, str) and self.docker_context):
            raise ValueError("The docker transport needs a Docker context name")

    @classmethod
    def in_container(cls, namespace="SC"):
        """Configuration for code running inside the derived SCO image."""
        return cls(None, container="local", namespace=namespace, transport="local")

    @classmethod
    def for_target(cls, context, container):
        if (context, container) == (COMPOSE_CONTEXT, COMPOSE_CONTAINER):
            return cls.in_container()
        return cls(context, container)

    @property
    def safe_endpoint(self):
        if self.transport == "local":
            return f"local://iris-session/{self.namespace}"
        return f"docker://{self.docker_context}/{self.container}/iris-session"

    def command(self, *argv, interactive=False):
        """Argument list that runs ``argv`` next to IRIS: through ``docker exec`` or directly in the container."""
        if not argv or not all(isinstance(part, str) and part for part in argv):
            raise ValueError("A command needs non-empty string arguments")
        if self.transport == "local":
            return list(argv)
        return ["docker", "--context", self.docker_context, "exec",
                *(["-i"] if interactive else []), self.container, *argv]

    def session_command(self, namespace=None):
        target = namespace or self.namespace
        if not _NAMESPACE.match(target):
            raise ValueError("The IRIS namespace must be an uppercase namespace name")
        return self.command("iris", "session", "IRIS", "-U", target, interactive=True)


def verify_target(config, *, run=None, environ=None, which=None):
    """Refuse anything but the isolated IS50 SCO instance, with the reason."""
    run = run or subprocess.run
    which = which or shutil.which
    if config.transport == "local":
        environ = os.environ if environ is None else environ
        if environ.get(IN_CONTAINER_MARKER) != WORKSPACE:
            raise SCOSchemaError(
                f"Local SCO access runs only inside the IS50 image ({IN_CONTAINER_MARKER}={WORKSPACE} is not set)")
        if which("iris") is None:
            raise SCOSchemaError("Local SCO access needs the iris command on the PATH of the instance user")
        install = environ.get("ISC_PACKAGE_INSTALLDIR", "")
        if not install or not Path(install).is_dir():
            raise SCOSchemaError("Local SCO access needs the IRIS installation directory (ISC_PACKAGE_INSTALLDIR)")
        return
    inspect = run(
        ["docker", "--context", config.docker_context,
         "inspect", "--format", '{{index .Config.Labels "org.odin.workspace"}}', config.container],
        capture_output=True, text=True, timeout=15,
    )
    if inspect.returncode != 0 or inspect.stdout.strip() != WORKSPACE:
        raise SCOSchemaError("Expected an isolated InterSystems #50 proof container")


class TerminalSQLClient:
    """Adapter for the SCO extractor that leaves the web gateway unexposed."""

    introspect_sc_data_schema = AtelierSQLClient.introspect_sc_data_schema

    def __init__(self, config):
        self.config = config
        verify_target(config)

    def query(self, sql: str, parameters: Sequence[str] = ()):
        if not sql.lstrip().upper().startswith("SELECT "):
            raise ValueError("Terminal extraction accepts SELECT queries only")
        arguments = ",".join(_literal(value) for value in parameters)
        source = (
            'set stmt=##class(%SQL.Statement).%New()\n'
            f'set sc=stmt.%Prepare({_literal(sql)})\n'
            'if $SYSTEM.Status.IsError(sc) { write $SYSTEM.Status.GetErrorText(sc),! halt }\n'
            f'set rs=stmt.%Execute({arguments})\n'
            'if rs.%SQLCODE<0 { write rs.%Message,! halt }\n'
            'set metadata=rs.%GetMetadata(), count=0\n'
            'while rs.%Next() { set obj={} for i=1:1:metadata.columnCount { '
            'do obj.%Set(metadata.columns.GetAt(i).colName,rs.%GetData(i)) } '
            f'write "{_ROW}",obj.%ToJSON(),! set count=count+1 }}\n'
            'if rs.%SQLCODE<0 { write rs.%Message,! halt }\n'
            f'write "{_DONE}",count,!\n'
            'halt\n'
        )
        execution = subprocess.run(
            self.config.session_command(),
            capture_output=True, text=True, input=source, timeout=40,
        )
        lines = execution.stdout.splitlines()
        records = [json.loads(line[len(_ROW):]) for line in lines if line.startswith(_ROW)]
        closes = [line[len(_DONE):] for line in lines if line.startswith(_DONE)]
        errors = [line for line in lines if re.fullmatch(r"<[A-Z][A-Z ]+>.*", line)]
        if execution.returncode != 0 or errors or closes != [str(len(records))]:
            raise SCONativeError(
                "Native SCO SQL did not return a complete result",
                code="SCO_TERMINAL_SQL_ERROR",
                endpoint=self.config.safe_endpoint,
                details=errors or execution.stderr or execution.stdout[-500:],
            )
        return records


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--docker-context", default=None, help="Docker context for the host transport (default: default)")
    parser.add_argument("--container", default=None, help="SCO container for the host transport (default: is50-sco-proof)")
    parser.add_argument("--in-container", action="store_true",
                        help="run inside the IS50 image derived from SCO, without Docker")
    parser.add_argument("--warehouse-id", default="LOC-WARE-001")
    parser.add_argument("--as-of", default="2026-12-11")
    parser.add_argument("--risk-through", default="2027-01-31")
    parser.add_argument("--orders", type=int, help="Keep the first N by ship date and stable ID")
    args = parser.parse_args()
    if args.orders is not None and args.orders < 1:
        parser.error("--orders must be positive")
    if args.in_container:
        if args.docker_context is not None or args.container is not None:
            parser.error("--in-container cannot be combined with --docker-context or --container")
        config = TerminalConfig.in_container()
    else:
        config = TerminalConfig.for_target(args.docker_context or "default", args.container or "is50-sco-proof")
    client = TerminalSQLClient(config)
    snapshot, source = extract_snapshot_from_sco(
        client, as_of=args.as_of, risk_through=args.risk_through,
        warehouse_id=args.warehouse_id,
    )
    if args.orders is not None:
        full_count = len(snapshot["orders"])
        snapshot["orders"] = snapshot["orders"][:args.orders]
        source["cohort"] = {
            "available_orders": full_count,
            "selected_orders": len(snapshot["orders"]),
            "selection": "first by ship date, then stable order ID",
        }
    snapshot["source"] = source
    print(json.dumps(snapshot, indent=2))


if __name__ == "__main__":
    main()
