"""Build or check the judge demo integrity manifest (rushproof.judge-integrity.v1).

The manifest lists the SHA-256 of the published proof files so a browser can recompute
them on click. It proves only that the bytes match this version's manifest. It is not a
signature, an SCO run, a physical lot confirmation or a re-run of the allocation.

Usage:
  python3 tools/build_judge_verification_manifest.py --root judge-demo           # write manifest
  python3 tools/build_judge_verification_manifest.py --root judge-demo --check   # read only

Exit codes: 0 ok, 1 verification or input failure (reasons on stderr), 2 usage error.
"""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile

SCHEMA = "rushproof.judge-integrity.v1"
MANIFEST = "verify-manifest.json"
FILES = (
    "case.json",
    "expiry.json",
    "receipts/strict.json",
    "receipts/inclusive.json",
    "receipts/expiry-evidence.json",
    "receipts/paired-promises.json",
)
MAX_BYTES = 16 * 1024 * 1024
HEX64 = re.compile(r"[0-9a-f]{64}")


class IntegrityError(Exception):
    """Carries every problem found, so one run reports all of them."""

    def __init__(self, problems):
        super().__init__("; ".join(problems))
        self.problems = list(problems)


def _regular_file(root, relative):
    """Return the bytes of root/relative, refusing links, non-files and oversized files."""
    current = root
    for part in relative.split("/"):
        current = current / part
        try:
            mode = os.lstat(current).st_mode
        except FileNotFoundError:
            raise IntegrityError([f"{relative}: missing"]) from None
        except OSError as exc:
            raise IntegrityError([f"{relative}: unreadable ({exc.strerror or exc})"]) from None
        if stat.S_ISLNK(mode):
            raise IntegrityError([f"{relative}: symbolic link refused ({current.relative_to(root)})"])
    if not stat.S_ISREG(mode):
        raise IntegrityError([f"{relative}: not a regular file"])
    if os.lstat(current).st_size > MAX_BYTES:
        raise IntegrityError([f"{relative}: larger than {MAX_BYTES} bytes"])
    try:
        return current.read_bytes()
    except OSError as exc:
        raise IntegrityError([f"{relative}: unreadable ({exc.strerror or exc})"]) from None


def digests(root):
    """SHA-256 of every fixed input, all computed before anything is written."""
    found, problems = {}, []
    for relative in FILES:
        try:
            found[relative] = sha256(_regular_file(root, relative)).hexdigest()
        except IntegrityError as exc:
            problems.extend(exc.problems)
    if problems:
        raise IntegrityError(problems)
    return found


def render(hashes):
    """Canonical manifest bytes: fixed key order, two-space indent, trailing newline."""
    document = {"schema": SCHEMA, "files": {relative: hashes[relative] for relative in FILES}}
    return (json.dumps(document, indent=2, ensure_ascii=True) + "\n").encode("ascii")


def _no_duplicates(pairs):
    keys = [key for key, _ in pairs]
    duplicated = sorted({key for key in keys if keys.count(key) > 1})
    if duplicated:
        raise ValueError(f"duplicate key {duplicated[0]!r}")
    return dict(pairs)


def _reject_constant(name):
    raise ValueError(f"non-standard JSON constant {name}")


def parse_manifest(raw):
    """Validate the manifest structure strictly and return its {path: sha256} map."""
    try:
        document = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_duplicates,
                              parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError) as exc:
        raise IntegrityError([f"{MANIFEST}: malformed JSON ({exc})"]) from None
    problems = []
    if not isinstance(document, dict) or set(document) != {"schema", "files"}:
        raise IntegrityError([f"{MANIFEST}: top level must be an object with exactly 'schema' and 'files'"])
    if document["schema"] != SCHEMA:
        problems.append(f"{MANIFEST}: schema must be {SCHEMA!r}, found {document['schema']!r}")
    files = document["files"]
    if not isinstance(files, dict):
        raise IntegrityError(problems + [f"{MANIFEST}: 'files' must be an object"])
    for relative in sorted(set(FILES) - set(files)):
        problems.append(f"{MANIFEST}: no entry for {relative}")
    for relative in sorted(set(files) - set(FILES)):
        problems.append(f"{MANIFEST}: unexpected entry {relative!r}")
    for relative in FILES:
        value = files.get(relative)
        if relative in files and not (isinstance(value, str) and HEX64.fullmatch(value)):
            problems.append(f"{MANIFEST}: {relative} must be 64 lowercase hex characters")
    if problems:
        raise IntegrityError(problems)
    return {relative: files[relative] for relative in FILES}


def check(root):
    """Read only. Raise IntegrityError listing every mismatch, missing input or manifest defect."""
    problems = []
    try:
        raw = _regular_file(root, MANIFEST)
    except IntegrityError as exc:
        raise IntegrityError(exc.problems) from None
    declared = parse_manifest(raw)
    try:
        actual = digests(root)
    except IntegrityError as exc:
        problems.extend(exc.problems)
        actual = {}
    for relative in FILES:
        if relative in actual and actual[relative] != declared[relative]:
            problems.append(f"{relative}: sha256 {actual[relative]} differs from manifest {declared[relative]}")
    if not problems and raw != render(actual):
        problems.append(f"{MANIFEST}: values match but bytes are not canonical; rebuild it")
    if problems:
        raise IntegrityError(problems)
    return actual


def build(root):
    """Compute every digest first, then replace the manifest atomically only if it changes."""
    rendered = render(digests(root))
    target = root / MANIFEST
    if os.path.lexists(target):
        mode = os.lstat(target).st_mode
        if not stat.S_ISREG(mode):
            raise IntegrityError([f"{MANIFEST}: existing path is not a regular file; left untouched"])
        if target.read_bytes() == rendered:
            return rendered, False
    handle, temporary = tempfile.mkstemp(prefix=".verify-manifest.", suffix=".tmp", dir=root)
    try:
        with os.fdopen(handle, "wb") as stream:
            stream.write(rendered)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o644)
        os.replace(temporary, target)
    except BaseException:
        if os.path.lexists(temporary):
            os.unlink(temporary)
        raise
    return rendered, True


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", required=True, help="judge-demo directory")
    parser.add_argument("--check", action="store_true", help="verify without writing anything")
    args = parser.parse_args(argv)
    root = Path(args.root)
    if not root.is_dir() or root.is_symlink():
        print(f"FAIL {root}: not a real directory", file=sys.stderr)
        return 1
    try:
        if args.check:
            hashes = check(root)
            print(f"OK {root / MANIFEST}: {len(hashes)} files match ({SCHEMA}; integrity only, not a signature)")
        else:
            rendered, written = build(root)
            state = "written" if written else "unchanged"
            print(f"{state.upper()} {root / MANIFEST} sha256 {sha256(rendered).hexdigest()}")
    except IntegrityError as exc:
        mode = "check" if args.check else "build (existing manifest preserved)"
        for problem in exc.problems:
            print(f"FAIL {mode}: {problem}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
