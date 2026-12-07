"""Identify the source files and dated stock used by a reviewer session."""
from hashlib import sha256
from pathlib import Path, PurePosixPath
import unicodedata

from rushproof.triage import json_sha256

BUILD_ROUTE = "/api/reviewer-build"
MANIFEST_SCHEMA = 1


def _logical_path(value):
    if not isinstance(value, str) or not value or "\\" in value or not value.isprintable():
        raise ValueError("Manifest paths must be printable relative POSIX paths")
    path = PurePosixPath(value)
    if path.is_absolute() or path.as_posix() != value or ":" in value or ".." in path.parts or not path.parts:
        raise ValueError("Manifest paths must be canonical and remain inside the source root")
    return path


def build_manifest(root, selections):
    """Hash exact file bytes with canonical, root-independent paths."""
    root = Path(root).resolve(strict=True)
    if not root.is_dir() or isinstance(selections, (str, bytes)):
        raise ValueError("Expected a source directory and a collection of paths")
    chosen = {}
    for value in selections:
        logical = _logical_path(value)
        normalized = unicodedata.normalize("NFC", value).casefold()
        if normalized in chosen:
            raise ValueError("Manifest contains duplicate normalized paths")
        chosen[normalized] = logical
    if not chosen:
        raise ValueError("Manifest selection is empty")

    files = []
    for logical in sorted(chosen.values(), key=lambda item: item.as_posix()):
        real = root.joinpath(logical).resolve(strict=True)
        if not real.is_relative_to(root) or not real.is_file():
            raise ValueError("Manifest entries must be regular files inside the source root")
        with real.open("rb") as stream:
            digest = sha256()
            for block in iter(lambda: stream.read(65536), b""):
                digest.update(block)
        files.append({"path": logical.as_posix(), "sha256": digest.hexdigest()})
    body = {"schema_version": MANIFEST_SCHEMA, "files": files}
    return {**body, "sha256": json_sha256(body)}


def reviewer_manifest(root, asset_routes):
    """Select served assets and the Python and SCO sources used to build the demo."""
    root = Path(root)
    asset_paths = {f"operator/{name}" for name, _ in asset_routes.values()}
    for fixture in (
        "operator/receiving-horizon.json", "operator/public-cases.json",
        "sco/weather/kmdt-historical-local-replay.json", "sco/weather/provenance.json",
    ):
        if (root / fixture).is_file():
            asset_paths.add(fixture)
    python_paths = {
        path.relative_to(root).as_posix()
        for package in ("rushproof", "sco", "scripts")
        for path in root.joinpath(package).glob("*.py")
    }
    iris_paths = {
        path.relative_to(root).as_posix()
        for path in root.joinpath("sco", "iris").iterdir()
        if path.suffix in {".cls", ".os", ".json"}
    }
    return build_manifest(root, asset_paths | python_paths | iris_paths)


def asset_identities(manifest, asset_routes):
    by_path = {entry["path"]: entry["sha256"] for entry in manifest["files"]}
    return {route: by_path[f"operator/{name}"] for route, (name, _) in asset_routes.items()}


def snapshot_identity(snapshot):
    """Match the planning fingerprint used in the queue and receipt proofs."""
    return json_sha256({key: value for key, value in snapshot.items() if key != "source"})
