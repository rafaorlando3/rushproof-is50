"""Identify the source files and dated stock used by a reviewer session."""
from hashlib import sha256
from pathlib import Path, PurePosixPath
import unicodedata

from rushproof.triage import json_sha256

BUILD_ROUTE = "/api/reviewer-build"
MANIFEST_SCHEMA = 1
# Data a served page reads through the API, outside the static route map. Selected whenever the route is served,
# so a changed or missing file changes the startup identity. A package without the route is unaffected.
ROUTE_DATA = {
    "/monday-impact.js": ("rushproof/inspection_inputs.json", "rushproof/inspection_selection.json"),
    "/arrival-example.js": (
        "operator/arrival-example.json", "operator/dock-example.json", "operator/dock-identity.json",
    ),
    "/lot-rule.js": ("operator/lot-rule.json",),
}
OPTIONAL_FIXTURES = (
    "operator/receiving-horizon.json", "operator/public-cases.json",
    "sco/weather/kmdt-historical-local-replay.json", "sco/weather/provenance.json",
)


def _logical_path(value):
    if not isinstance(value, str) or not value or "\\" in value or not value.isprintable():
        raise ValueError("Manifest paths must be printable relative POSIX paths")
    path = PurePosixPath(value)
    if path.is_absolute() or path.as_posix() != value or ":" in value or ".." in path.parts or not path.parts:
        raise ValueError("Manifest paths must be canonical and remain inside the source root")
    return path


def build_manifest(root, selections, absent=()):
    """Hash exact file bytes with canonical, root-independent paths.

    `absent` names expected files that are missing. It enters the identity only when not empty, so manifests of
    complete or older sources keep their previous shape and digest."""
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
    if isinstance(absent, (str, bytes)):
        raise ValueError("Expected a collection of absent paths")
    missing = sorted({_logical_path(value).as_posix() for value in absent})
    if any(unicodedata.normalize("NFC", value).casefold() in chosen for value in missing):
        raise ValueError("A manifest path cannot be both selected and absent")
    if missing:
        body["absent"] = missing
    return {**body, "sha256": json_sha256(body)}


def _regular_file(root, value):
    """True for a regular file that resolves inside the root. Anything else counts as missing."""
    try:
        real = root.joinpath(_logical_path(value)).resolve(strict=True)
    except (OSError, RuntimeError):
        return False
    return real.is_relative_to(root) and real.is_file()


def reviewer_manifest(root, asset_routes):
    """Select served assets and the Python and SCO sources used to build the demo."""
    root = Path(root).resolve(strict=True)
    asset_paths = {f"operator/{name}" for name, _ in asset_routes.values()}
    asset_paths.update(fixture for fixture in OPTIONAL_FIXTURES if (root / fixture).is_file())
    required = {path for route in asset_routes for path in ROUTE_DATA.get(route, ())}
    present = {path for path in required if _regular_file(root, path)}
    asset_paths |= present
    python_paths = {
        path.relative_to(root).as_posix()
        for package in ("rushproof", "sco", "scripts")
        for path in root.joinpath(package).glob("*.py")
    }
    iris = root.joinpath("sco", "iris")
    iris_paths = {
        path.relative_to(root).as_posix()
        for path in iris.iterdir()
        if path.suffix in {".cls", ".os", ".json"}
    }
    # A missing example is named, not fatal: the panel still starts and its identity differs from a complete build.
    return build_manifest(root, asset_paths | python_paths | iris_paths, absent=required - present)


def asset_identities(manifest, asset_routes):
    by_path = {entry["path"]: entry["sha256"] for entry in manifest["files"]}
    return {route: by_path[f"operator/{name}"] for route, (name, _) in asset_routes.items()}


def snapshot_identity(snapshot):
    """Match the planning fingerprint used in the queue and receipt proofs."""
    return json_sha256({key: value for key, value in snapshot.items() if key != "source"})
