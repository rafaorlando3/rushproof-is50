"""Read-only installed-runtime inspection CLI for PART004 lot hold (scripts.inspect_installed).

Runs inside an installed container image without exporting snapshots or mutating SCO.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import stat
import sys

from rushproof.inspection_case import checked_receipt
from rushproof.inspection_decision import decision
from rushproof.inspection_text import render
from scripts.verify_inspection import read_json

RUNTIME = Path("/proof/runtime")


class _RuntimeNotReady(Exception):
    def __init__(self, safe_message: str) -> None:
        super().__init__(safe_message)
        self.safe_message = safe_message


def _is_regular_non_symlink(path: Path) -> bool:
    try:
        mode = os.lstat(path).st_mode
    except OSError:
        return False
    return stat.S_ISREG(mode)


def _is_dir_non_symlink(path: Path) -> bool:
    try:
        mode = os.lstat(path).st_mode
    except OSError:
        return False
    return stat.S_ISDIR(mode)


def _validated_snapshot_path(runtime: Path) -> Path:
    if not _is_dir_non_symlink(runtime) or runtime.parent.is_symlink():
        raise _RuntimeNotReady("Inspection unavailable: installed runtime snapshot is not ready.")
    if os.path.lexists(runtime / "bootstrap-in-progress"):
        raise _RuntimeNotReady("Inspection unavailable: runtime bootstrap is still in progress.")
    if os.path.lexists(runtime / "bootstrap-error"):
        raise _RuntimeNotReady("Inspection unavailable: runtime bootstrap reported an error.")
    if not _is_regular_non_symlink(runtime / "bootstrap-complete"):
        raise _RuntimeNotReady("Inspection unavailable: installed runtime snapshot is not ready.")
    snapshot_path = runtime / "snapshot.json"
    if not _is_regular_non_symlink(snapshot_path):
        raise _RuntimeNotReady("Inspection unavailable: installed runtime snapshot is not ready.")
    return snapshot_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="scripts.inspect_installed", allow_abbrev=False,
        description="Simulated hold on PART004 lot 2ab86b85 inside an installed runtime. No warehouse changes.",
    )
    parser.add_argument("--policy", choices=("strict", "inclusive"), required=True)
    parser.add_argument("--portfolio", choices=("RushProof", "FEFO"), required=True)
    args = parser.parse_args(argv)

    try:
        snapshot_path = _validated_snapshot_path(RUNTIME)
        snapshot = read_json(snapshot_path)
        result = checked_receipt(
            snapshot,
            args.policy,
            args.portfolio,
            read_json,
            installed=True,
        )
        output = render(decision(result))
    except _RuntimeNotReady as error:
        print(error.safe_message, file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, RecursionError):
        print("Inspection failed: could not verify the installed snapshot.", file=sys.stderr)
        return 1

    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
