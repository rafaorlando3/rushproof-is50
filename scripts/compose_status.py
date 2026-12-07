"""Read the local IRIS and Monday panel readiness without exposing raw diagnostics."""

import json
from pathlib import Path
import subprocess
import sys
from urllib.request import urlopen

from rushproof.reviewer_build import BUILD_ROUTE, reviewer_manifest
from scripts.serve_triage import ASSETS


RUNTIME = Path("/proof/runtime")
SOURCE_ROOT = Path(__file__).resolve().parents[1]
PANEL_ORIGIN = "http://127.0.0.1:8762"


def iris_state():
    try:
        response = subprocess.run(["iris", "qlist", "IRIS"], capture_output=True,
                                  text=True, timeout=5, check=True)
    except (OSError, subprocess.SubprocessError):
        return "starting"
    for line in response.stdout.splitlines():
        fields = line.split("^")
        if len(fields) >= 9 and fields[0] == "IRIS" and fields[3].partition(",")[0] == "running":
            return "alert" if fields[8] == "alert" else "ready"
    return "starting"


def panel_is_current():
    build_url = PANEL_ORIGIN + BUILD_ROUTE
    monday_url = PANEL_ORIGIN + "/api/monday"
    try:
        with urlopen(build_url, timeout=3) as response:
            if response.status != 200 or response.geturl() != build_url:
                return False
            build = json.loads(response.read(64 * 1024))
        if not isinstance(build, dict) or build.get("scope") != "startup_source":
            return False
        manifest = reviewer_manifest(SOURCE_ROOT, ASSETS)
        if build.get("source_sha256") != manifest["sha256"]:
            return False
        with urlopen(monday_url, timeout=3) as response:
            return response.status == 200 and response.geturl() == monday_url
    except (OSError, ValueError):
        return False


def detailed_status():
    """READY, FAILED <reason>, or STARTING <phase> where the phase comes from real markers:
    sco (the instance is not taking queries yet), data (the official import and checks are running),
    panel (the import finished and the Monday API has not answered yet)."""
    error = RUNTIME / "bootstrap-error"
    if error.is_file():
        return f"FAILED {error.read_text(encoding='utf-8')}"
    if not (RUNTIME / "bootstrap-complete").is_file():
        return "STARTING data" if (RUNTIME / "bootstrap-in-progress").is_file() else "STARTING sco"
    iris = iris_state()
    if iris == "alert":
        return "FAILED IRIS reports a system alert. Check docker compose logs rushproof."
    if iris == "ready" and panel_is_current():
        return "READY"
    return "STARTING panel"


def status():
    result = detailed_status()
    return "STARTING" if result.startswith("STARTING") else result


if __name__ == "__main__":
    result = detailed_status() if "--phase" in sys.argv[1:] else status()
    print(result)
    if "--check" in sys.argv[1:]:
        raise SystemExit(int(result != "READY"))
