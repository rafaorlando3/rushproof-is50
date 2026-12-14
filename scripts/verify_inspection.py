"""Read-only inspection replay. Run python3 -m scripts.verify_inspection --help."""
import argparse
import json
from pathlib import Path
import sys

from rushproof.inspection_case import checked_receipt
from rushproof.inspection_decision import decision
from rushproof.inspection_text import render


def decode(raw: bytes, limit: int) -> dict:
    """Read a JSON object with integer numbers, unique keys and at most 64 nested containers."""
    max_nesting = 64

    def guard_nesting(text: str) -> None:
        depth = 0
        in_string = False
        escape = False
        for ch in text:
            if in_string:
                if escape:
                    escape = False
                elif ch == "\\":
                    escape = True
                elif ch == '"':
                    in_string = False
                continue
            if ch == '"':
                in_string = True
            elif ch in "{[":
                depth += 1
                if depth > max_nesting:
                    raise ValueError("nesting")
            elif ch in "}]":
                if depth == 0:
                    raise ValueError("nesting")
                depth -= 1

    def pairs(items: list[tuple[str, object]]) -> dict:
        obj = {}
        for key, value in items:
            if key in obj:
                raise ValueError("duplicate key")
            obj[key] = value
        return obj

    def reject_float(_text: str) -> None:
        raise ValueError("float")

    def reject_nonfinite(_text: str) -> None:
        raise ValueError("nonfinite")

    def bad_surrogate(text: str) -> bool:
        # json.loads already combines valid escaped UTF-16 pairs.
        return any(0xD800 <= ord(ch) <= 0xDFFF for ch in text)

    def reject_surrogates(node: object) -> None:
        stack = [node]
        while stack:
            cur = stack.pop()
            if isinstance(cur, str):
                if bad_surrogate(cur):
                    raise ValueError("surrogate")
            elif isinstance(cur, dict):
                for key, value in cur.items():
                    if bad_surrogate(key):
                        raise ValueError("surrogate")
                    stack.append(value)
            elif isinstance(cur, list):
                stack.extend(cur)

    if type(limit) is not int or limit < 0:
        raise ValueError("limit")
    if type(raw) is not bytes:
        raise ValueError("type")
    if len(raw) > limit:
        raise ValueError("size")
    text = raw.decode("utf-8")
    guard_nesting(text)
    value = json.loads(
        text,
        object_pairs_hook=pairs,
        parse_float=reject_float,
        parse_constant=reject_nonfinite,
    )
    if type(value) is not dict:
        raise ValueError("root")
    reject_surrogates(value)
    return value


def read_json(path):
    limit = 2 * 1024 * 1024
    with path.open("rb") as stream:
        return decode(stream.read(limit + 1), limit)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Simulated hold on PART004 lot 2ab86b85. No warehouse changes.")
    parser.add_argument("--snapshot", type=Path, required=True, help="Original SCO export from the demo dataset")
    parser.add_argument("--policy", choices=("strict", "inclusive"), required=True)
    parser.add_argument("--portfolio", choices=("RushProof", "FEFO"), required=True)
    parser.add_argument("--verify", type=Path, help="Check this inspection-v1 receipt instead of printing JSON")
    parser.add_argument("--explain", action="store_true",
                        help="Show how each plan treats the first shortage in a verified receipt")
    args = parser.parse_args(argv)
    if args.explain and not args.verify:
        parser.error("--explain requires --verify with a receipt file")
    try:
        submitted = read_json(args.verify) if args.verify else None
        result = checked_receipt(read_json(args.snapshot), args.policy, args.portfolio,
                                 read_json, submitted=submitted)
        if args.explain:
            print(render(decision(result)))
            return 0
    except (OSError, ValueError, RecursionError) as error:
        print(f"Inspection refused: {error}", file=sys.stderr)
        return 1
    if args.verify:
        print("Verified simulation only. Incoming expiry unconfirmed. No release permitted.")
        print(f"{args.portfolio}, {args.policy}: {result['initial']} initial orders")
        first = result["partial"]["first"]
        if first:
            print(f"First partial shortage: {first[0]} on {first[1]}, {first[2]} units short")
        for label, name in (("By date", "greedy"), ("Commitments first", "protect"), ("Volume first", "volume")):
            plan = result[name]
            print(f"{label}: {plan['complete']} complete orders, "
                  f"{len(plan['kept'])} of {result['protected_count']} original commitments kept")
    else:
        print(json.dumps(result, sort_keys=True, separators=(",", ":"), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
