#!/usr/bin/env python3
"""Check the exact hypothetical PART001 example offline using only the standard library."""
import hashlib
import sys
from pathlib import Path

SIZE = 2213
DIGEST = "175d7d9b1286ebde49c6bd339dc727514980bc5bd589835239757de42905aa43"


def fail(code: int, message: str) -> None:
    print("error: " + message, file=sys.stderr)
    raise SystemExit(code)


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        fail(2, "usage: python3 scripts/verify_arrival_example.py FILE")
    path = Path(argv[1])
    try:
        if not path.exists():
            fail(3, "file not found")
        if not path.is_file():
            fail(4, "not a regular file")
        with path.open("rb", buffering=0) as handle:
            blob = handle.read(SIZE + 1)
    except OSError:
        fail(9, "unable to read the file")
    count = len(blob)
    if count == 0:
        fail(5, "refusing an empty file")
    if count > SIZE:
        fail(6, "refusing a file larger than the pinned example")
    if count != SIZE:
        fail(7, "refusing a file shorter than the pinned example")
    if hashlib.sha256(blob).hexdigest() != DIGEST:
        fail(8, "refusing tampered bytes or a file from another receipt")
    print(f"Verified hypothetical PART001 simulation ({SIZE} bytes, SHA-256 {DIGEST}).")
    print("This checks file identity only. It records no physical receipt or live SCO run.")
    print("Recalculate with the contest CSVs and python3 -m unittest tests.test_arrival_example.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
