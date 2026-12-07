"""Stdlib helper to validate a CLI report and bundle or serve the operator view.

Usage:
    python3 operator/render.py --report path/to/report.json --out path/to/view.html
    python3 operator/render.py --serve --port 8080 [--report path/to/report.json]

Note: `operator/` intentionally has NO `__init__.py` so it never shadows Python's
standard library `operator` module.
"""

from __future__ import annotations

import argparse
import functools
import http.server
import json
from pathlib import Path
from typing import Any, Mapping

REQUIRED_REPORT_FIELDS = ("source", "baseline", "candidate", "oracle", "comparison")
OPERATOR_DIR = Path(__file__).resolve().parent


def validate_cli_report(report: Any) -> dict[str, Any]:
    """Validate that a CLI report object carries the required top-level contract fields."""
    if not isinstance(report, Mapping):
        raise ValueError("CLI report must be a JSON object")
    missing = [key for key in REQUIRED_REPORT_FIELDS if key not in report]
    if missing:
        raise ValueError(f"CLI report missing required fields: {', '.join(missing)}")
    return dict(report)


def render_standalone_html(report: Mapping[str, Any]) -> str:
    """Inline styles, script, and report JSON into a single self-contained HTML document."""
    validated = validate_cli_report(report)
    html = (OPERATOR_DIR / "index.html").read_text(encoding="utf-8")
    css = (OPERATOR_DIR / "styles.css").read_text(encoding="utf-8")
    js = (OPERATOR_DIR / "app.js").read_text(encoding="utf-8")

    # Escape closing script tags inside JSON safely
    safe_json = json.dumps(validated, indent=2).replace("</", "<\\/")

    html = html.replace('<link rel="stylesheet" href="./styles.css" />', f"<style>\n{css}\n</style>")
    html = html.replace(
        '<script id="embedded-report" type="application/json"></script>',
        f'<script id="embedded-report" type="application/json">\n{safe_json}\n</script>',
    )
    html = html.replace('<script src="./app.js"></script>', f"<script>\n{js}\n</script>")
    return html


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Bundle or serve the Holiday Rush operator view.")
    parser.add_argument("--report", default=None, help="Path to CLI report JSON.")
    parser.add_argument("--out", default=None, help="Write self-contained HTML bundle to this path.")
    parser.add_argument("--serve", action="store_true", help="Serve operator/ over localhost HTTP.")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host for --serve (default 127.0.0.1).")
    parser.add_argument("--port", type=int, default=8080, help="Bind port for --serve (default 8080).")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.out:
        if not args.report:
            raise SystemExit("--out requires --report")
        report_data = json.loads(Path(args.report).read_text(encoding="utf-8"))
        rendered = render_standalone_html(report_data)
        Path(args.out).write_text(rendered, encoding="utf-8")
        return 0

    if args.serve:
        handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(OPERATOR_DIR))
        server = http.server.ThreadingHTTPServer((args.host, args.port), handler)
        print(f"Serving operator view on http://{args.host}:{args.port}/")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
        return 0

    raise SystemExit("Specify --out <file.html> with --report <report.json>, or --serve.")


if __name__ == "__main__":
    raise SystemExit(main())
