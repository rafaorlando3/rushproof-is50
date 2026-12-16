"""Install or query the authenticated lot service in a dedicated SCO container."""

import argparse
import json
import os
from pathlib import Path
import re
from shutil import copyfile
import subprocess
import sys
from urllib.parse import urlencode

from rushproof.lot_docs import EXAMPLES
from sco.terminal import COMPOSE_CONTAINER, COMPOSE_CONTEXT, TerminalConfig


CONTAINER = "is50-sco-proof"
READER = "IS50LotDemo"
ROLE = "IS50LotReader"
ROOT = Path(__file__).resolve().parents[1]
IRIS = ROOT / "sco" / "iris"


def password():
    value = os.environ.get("SCO_LOT_PASSWORD", "")
    if not re.fullmatch(r"[A-Za-z0-9!_%@+=.-]{16,128}", value):
        raise ValueError("Set SCO_LOT_PASSWORD to a private password of 16–128 supported characters")
    return value


def docker_args(context, container):
    if (context, container) == (COMPOSE_CONTEXT, COMPOSE_CONTAINER):
        require_isolation(None, container)
        return None
    return ["docker", "--context", context]


def require_isolation(docker, container):
    if docker is None:
        if (container != COMPOSE_CONTAINER or os.environ.get("IS50_SCO_IN_CONTAINER") != "intersystems-50"
                or not Path("/.dockerenv").is_file() or Path("/var/run/docker.sock").exists()):
            raise ValueError("Expected the private RushProof Compose container without a Docker socket")
        return
    state = subprocess.check_output(
        docker + ["inspect", "-f", '{{.HostConfig.NetworkMode}} {{index .Config.Labels "org.odin.workspace"}} {{len .HostConfig.PortBindings}}', container],
        text=True, timeout=15,
    ).strip()
    if state != "none intersystems-50 0":
        raise ValueError("Expected a dedicated IS50 container with networking disabled and no port bindings")


def container_command(docker, container, *args):
    if docker is None:
        require_isolation(docker, container)
        return TerminalConfig.in_container().command(*args)
    return docker + ["exec", "-i", container, *args]


def copy_source(docker, container, source, destination, timeout):
    if docker is None:
        require_isolation(docker, container)
        copyfile(source, destination)
        return
    subprocess.run(docker + ["cp", str(source), f"{container}:{destination}"], check=True, timeout=timeout)


def iris_session(docker, container, namespace, source, expected):
    args = container_command(docker, container, "iris", "session", "IRIS", "-U", namespace)
    completed = subprocess.run(args, input=source, capture_output=True, text=True, timeout=35, check=True)
    lines = completed.stdout.splitlines()
    if "IS50_READER_UNSAFE" in lines:
        raise ValueError("The existing SCO lot reader is broader than the demo permits. Start a fresh isolated SCO container.")
    if "IS50_READER_INVALID" in lines:
        raise ValueError("The existing SCO lot reader must be enabled in the SC namespace. Start a fresh isolated SCO container.")
    if any(line.startswith(("ERROR", "<")) for line in lines):
        raise ValueError("IRIS installation failed. Check the proof container and fresh image.")
    if not any(token in lines for token in expected):
        raise ValueError("IRIS did not confirm installation")


def install(docker, container, secret):
    require_isolation(docker, container)
    source = f"""
if '##class(Security.Roles).Exists("{ROLE}") {{ set sc=##class(Security.Roles).Create("{ROLE}","IS50 lot proof reader","%DB_SC:R","") if $SYSTEM.Status.IsError(sc) {{ write "IS50_ROLE_ERROR",! halt }} }}
set sc=##class(Security.Roles).Get("{ROLE}",.role)
if $SYSTEM.Status.IsError(sc) {{ write "IS50_ROLE_ERROR",! halt }}
if ($get(role("Resources"))'="%DB_SC:R")!($get(role("GrantedRoles"))'="") {{ write "IS50_READER_UNSAFE",! halt }}
if '##class(Security.Users).Exists("{READER}") {{ set sc=##class(Security.Users).Create("{READER}","{ROLE}","{secret}","IS50 lot proof","SC","","",0,1) if $SYSTEM.Status.IsError(sc) {{ write "IS50_USER_ERROR",! halt }} }}
set sc=##class(Security.Users).Get("{READER}",.reader)
if $SYSTEM.Status.IsError(sc) {{ write "IS50_USER_ERROR",! halt }}
if ($get(reader("Roles"))'="{ROLE}")!($get(reader("SuperUser"))) {{ write "IS50_READER_UNSAFE",! halt }}
if ($get(reader("Enabled"))'=1)!($get(reader("NameSpace"))'="SC") {{ write "IS50_READER_INVALID",! halt }}
set table="SC_Data.ProductInventory", denied=1
for operation="a","i","u","d" {{ if $SYSTEM.SQL.Security.CheckPrivilege("{READER}",1,table,operation,"SC")'=0 {{ set denied=0 }} }}
if 'denied!($SYSTEM.SQL.Security.CheckPrivilegeWithGrant("{READER}",1,table,"s","SC")'=0) {{ write "IS50_READER_UNSAFE",! halt }}
zn "SC"
set rs=##class(%SQL.Statement).%ExecDirect(,"GRANT SELECT ON SC_Data.ProductInventory TO {ROLE}")
if rs.%SQLCODE<0 {{ write "IS50_GRANT_ERROR",! halt }}
if $SYSTEM.SQL.Security.CheckPrivilege("{READER}",1,table,"s","SC")'=1 {{ write "IS50_GRANT_ERROR",! halt }}
write "IS50_READER_READY",!
halt
"""
    iris_session(docker, container, "%SYS", source, ("IS50_READER_READY",))
    copy_source(docker, container, IRIS / "RushProof.LotREST.cls", "/tmp/RushProof.LotREST.cls", 25)
    iris_session(
        docker, container, "SC", (IRIS / "install-lot.os").read_text(),
        ("IS50_WEB_APP_READY", "IS50_WEB_APP_PRESENT"),
    )
    verification = {"sku": "PART003", "warehouse": "LOC-WARE-001", "as_of": "2026-12-27"}
    try:
        query(docker, container, secret, verification)
    except subprocess.TimeoutExpired:
        print("The first authenticated SCO lot check timed out. Retrying that read once.",
              file=sys.stderr, flush=True)
        try:
            query(docker, container, secret, verification)
        except subprocess.TimeoutExpired as exc:
            raise ValueError("The authenticated SCO lot check timed out twice. Check Docker and retry setup.") from exc
    print("Authenticated private SCO lot service ready.")


def query(docker, container, secret, parameters):
    # Only the two fixed documentation examples may override dispatch in Compose.
    sample = docker is None and parameters in EXAMPLES
    if not sample and (not isinstance(parameters, dict) or set(parameters) != {"sku", "warehouse", "as_of"}
                       or not all(isinstance(v, str) for v in parameters.values())):
        raise ValueError("Expected sku, warehouse, and as_of strings")
    url = "http://127.0.0.1:52773/is50/lot?" + urlencode(parameters)
    settings = f'user = "{READER}:{secret}"\nurl = "{url}"\n'
    command = container_command(docker, container, "curl", "-sS", "--max-time", "7",
                                "--write-out", "\n%{http_code}", "--config", "-")
    reply = subprocess.run(command, input=settings, capture_output=True, text=True, timeout=11, check=True)
    body, status = reply.stdout.rsplit("\n", 1)
    if status != "200":
        raise ValueError(f"Private IRIS REST returned HTTP {status}")
    return json.loads(body)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--docker-context", default="default")
    parser.add_argument("--container", default=CONTAINER)
    parser.add_argument("--install", action="store_true")
    args = parser.parse_args()
    try:
        docker = docker_args(args.docker_context, args.container)
        secret = password()
        if args.install:
            install(docker, args.container, secret)
        else:
            print(json.dumps(query(docker, args.container, secret, json.load(sys.stdin))))
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
