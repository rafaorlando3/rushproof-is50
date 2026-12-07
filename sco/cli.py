"""CLI for SCO-native extraction and live connectivity verification."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .client import AtelierConfig, AtelierSQLClient, SCONativeError
from .extract import extract_snapshot_from_csv_dir, extract_snapshot_from_sco


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Extract a Holiday Rush snapshot from InterSystems SCO (or offline CSV fixtures)."
    )
    parser.add_argument("--as-of", default="2026-12-11", help="Snapshot ISO date (YYYY-MM-DD).")
    parser.add_argument("--risk-through", default="2027-01-31", help="Waste risk window end ISO date.")
    parser.add_argument("--min-shelf-life-days", type=int, default=21, help="Minimum shelf life beyond ship_by.")
    parser.add_argument("--warehouse-id", default=None, help="Optional warehouse location filter (e.g. LOC-WARE-001).")
    parser.add_argument(
        "--include-future-lots",
        action="store_true",
        help="Attempt to include dated, confirmed future lots from SupplyShipment.",
    )
    parser.add_argument(
        "--csv-dir",
        default=None,
        help="Offline CSV fixture directory (explicitly tagged as csv_fixture, never sco_native).",
    )
    parser.add_argument("--out-snapshot", default=None, help="Optional path to write the Input JSON snapshot.")
    parser.add_argument("--out-source", default=None, help="Optional path to write the source provenance JSON.")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.csv_dir:
            snapshot, source = extract_snapshot_from_csv_dir(
                args.csv_dir,
                as_of=args.as_of,
                risk_through=args.risk_through,
                min_shelf_life_days=args.min_shelf_life_days,
                warehouse_id=args.warehouse_id,
                include_confirmed_future_lots=args.include_future_lots,
            )
        else:
            client = AtelierSQLClient(AtelierConfig.from_env())
            snapshot, source = extract_snapshot_from_sco(
                client,
                as_of=args.as_of,
                risk_through=args.risk_through,
                min_shelf_life_days=args.min_shelf_life_days,
                warehouse_id=args.warehouse_id,
                include_confirmed_future_lots=args.include_future_lots,
            )
    except SCONativeError as exc:
        print(json.dumps({"ok": False, "error": exc.to_dict()}, indent=2), file=sys.stderr)
        return 2

    if args.out_snapshot:
        Path(args.out_snapshot).write_text(json.dumps(snapshot, indent=2) + "\n", encoding="utf-8")
    if args.out_source:
        Path(args.out_source).write_text(json.dumps(source, indent=2) + "\n", encoding="utf-8")

    if not args.out_snapshot:
        print(json.dumps({"source": source, "snapshot": snapshot}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
