"""Reproduce the order-promise contrast offline: one command, the four official CSV files, the bundled selection.

    python3 -B -m scripts.compare_promises DATASET [--json | --example | --verify FILE]

DATASET is the folder with salesOrders.csv, salesOrderLines.csv, BOM.csv and productInventory.csv from the official
contest dataset (commit 90f15b9); each file is checked by SHA-256 before use. The selection is
rushproof/lot_selection.json from this repository. Simulation only: no live SCO, no shipment, values from the CSV.

  (none)        short English summary, no IDs
  --example     the same with the IDs behind it
  --json        receipt on stdout: mode, shipment, open_orders, replay (rushproof.lot_replay.reproduce, whole),
                tie (rushproof.lot_tie.build, whole) and sha256 (canonical SHA-256 of the rest)
  --verify FILE rebuilds the receipt from DATASET and compares FILE value by value and type by type; a recomputed
                sha256 is not enough

Nothing is written, no network is used, only the standard library. Errors exit with 2, print one short line on
stderr and nothing on stdout, and never echo the content of FILE. No count, ID or date is fixed in this module.
"""
import hashlib
import json
import math
import sys
import textwrap
from pathlib import Path

from rushproof import lot_replay as LR
from rushproof import lot_tie as LT

ROOT = Path(__file__).resolve().parents[1]
SELECTION = ROOT / "rushproof" / "lot_selection.json"
CSV = tuple(LR.CSV_SHA256)
KEYS = ("mode", "shipment", "open_orders", "replay", "tie", "sha256")
USAGE = "usage: python3 -B -m scripts.compare_promises DATASET [--json | --example | --verify FILE]"
RECOVER = "Recover: point DATASET to the folder with the four unchanged official CSV files (dataset at commit 90f15b9)."
MAX_FILE = 64 * 1024 * 1024


class Fail(Exception):
    """A user-facing error: one short English line, exit status 2."""


def _sha(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
                          .encode("utf-8")).hexdigest()


def _pairs(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise Fail("duplicate JSON key")      # the key itself is not echoed
        out[key] = value
    return out


def _constant(_):
    raise Fail("non-finite JSON constant (NaN or Infinity)")


def _float(text):
    value = float(text)
    if not math.isfinite(value):
        raise Fail("non-finite JSON number")
    return value


def _strict_json(text):
    return json.loads(text, object_pairs_hook=_pairs, parse_constant=_constant, parse_float=_float)


def _selection():
    try:
        text = SELECTION.read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError):
        raise Fail("rushproof/lot_selection.json is missing or unreadable. Recover: restore it from the repository.")
    try:
        return _strict_json(text)
    except (ValueError, RecursionError, Fail):
        raise Fail("rushproof/lot_selection.json is not valid JSON. Recover: restore it from the repository.")


def _dataset(arg):
    path = Path(arg)
    if not path.is_dir():
        raise Fail(f"DATASET is not a folder: {arg}. {RECOVER}")
    for name in CSV:
        if not (path / name).is_file():
            raise Fail(f"{name} is missing in DATASET. {RECOVER}")
    return path


def _upstream(error):
    """Turn a ValueError from the replay modules into a short line; CSV problems get the recovery action."""
    text = str(error).splitlines()[0][:200] if str(error) else type(error).__name__
    if any(name in text for name in CSV):
        return Fail(f"{text}. {RECOVER}")
    return Fail(f"replay refused: {text}")


def build(dataset, selection):
    """The full receipt. Fails closed if the two public results disagree on their audited sources."""
    try:
        as_of, through, warehouse = LR._selection(selection)
        open_orders = len(LR._universe(dataset, as_of, through, warehouse)[0])
        replay = LR.reproduce(dataset, selection)
        tie = LT.build(dataset, selection)
    except ValueError as error:
        raise _upstream(error)
    for policy, row in tie["policies"].items():
        for side, key in (("day_first", "day_source_sha256"), ("timestamp_first", "timestamp_source_sha256")):
            if replay[f"{policy}_{side}"]["source_sha256"] != row[key]:
                raise Fail(f"replay and tie disagree on the {policy}/{side} source")
    body = {"mode": "simulation", "shipment": False, "open_orders": open_orders, "replay": replay, "tie": tie}
    body["sha256"] = _sha(body)
    return body


def _one(values, what):
    """The headline states one number for all cases; if the cases differ, say so instead of picking one."""
    values = [json.dumps(v, sort_keys=True) for v in values]
    if len(set(values)) != 1:
        raise Fail(f"the replay cases disagree on {what}; read --json")
    return json.loads(values[0])


def _facts(receipt):
    cases = list(receipt["replay"].values())
    policies = list(receipt["tie"]["policies"].values())
    f = {
        "as_of": _one([c["as_of"] for c in cases], "as_of"),
        "warehouse": _one([c["warehouse"] for c in cases], "warehouse"),
        "baseline": _one([c["baseline_count"] for c in cases], "the chronological plan"),
        "reference": _one([{k: v for k, v in c["reference"].items()} for c in cases], "the reference"),
        "alternative": _one([{k: v for k, v in c["alternative"].items() if k != "affected"} for c in cases],
                            "the alternative"),
        "extra": _one([c["extra_retained"] for c in cases], "the extra retained orders"),
        "not_added": _one([c["not_added"] for c in cases], "the orders not added"),
        "changed_orders": _one([p["changed_orders"] for p in policies], "orders changed by the tie rule"),
        "changed_lots": _one([p["changed_lots"] for p in policies], "lot swaps"),
        "swaps": _one([sorted({(c["sku"], c["quantity"], c["day_lot"], c["day_expiry"], c["timestamp_lot"],
                                c["timestamp_expiry"]) for c in p["changes"]}) for p in policies], "the swapped lots"),
    }
    f["open_orders"] = receipt["open_orders"]
    return f


def _usd(cents):
    return f"{cents // 100}.{cents % 100:02d}"


def _short(ids):
    short = [i[:8] for i in ids]
    return short if len(set(short)) == len(short) else list(ids)


def _wrap(text):
    return textwrap.fill(text, width=78, break_on_hyphens=False, break_long_words=False)


def summary(receipt, selection):
    """Decision first, then the scope, in lines of at most 78 columns and no IDs."""
    f = _facts(receipt)
    ref, alt = f["reference"], f["alternative"]
    kept = alt["retained"] - ref["retained"]
    baskets, cents = ref["baskets"] - alt["baskets"], ref["cents"] - alt["cents"]
    if kept > 0 and baskets >= 0 and cents >= 0:
        decision = (f"The alternative keeps {kept} more original orders, {alt['retained']} vs "
                    f"{ref['retained']} of {f['baseline']} in the chronological plan. It covers {baskets} fewer baskets "
                    f"({alt['baskets']} vs {ref['baskets']}) with USD {_usd(cents)} less nominal CSV value.")
    else:   # never dress a different outcome as the same decision
        decision = (f"Alternative vs reference: {alt['retained']} vs {ref['retained']} of the {f['baseline']} orders "
                    f"in the chronological plan, {alt['baskets']} vs {ref['baskets']} baskets, CSV value "
                    f"USD {_usd(alt['cents'])} vs {_usd(ref['cents'])}.")
    serve = (f"Both cover {ref['count']}" if ref["count"] == alt["count"] else f"They serve {alt['count']} vs {ref['count']}")
    overdue = (f"{ref['overdue']} already overdue." if ref["overdue"] == alt["overdue"]
               else f"{alt['overdue']} vs {ref['overdue']} were already overdue.")
    tie = ("FEFO tie-breaking changes only the lot for" if f["changed_orders"] == 0
           else f"The FEFO tie rule changes {f['changed_orders']} orders and the lot in")
    body = (f"{decision} {serve} of {f['open_orders']} open orders due by {selection['risk_through']}, stock of "
            f"{f['as_of']}, {overdue} These totals match under Strict and Inclusive. {tie} {f['changed_lots']} orders.")
    return "\n".join(["Offline simulation with official CSV files, no shipment.", _wrap(body),
                      "Use --example for details or --json then --verify FILE."]) + "\n"


def example(receipt):
    f = _facts(receipt)
    lines = ["Simulation example, same under Strict and Inclusive, no shipment, CSV values.",
             "Strict requires more than 21 days of shelf life at shipment.",
             "Inclusive requires at least 21 days.",
             f"Original orders kept only by the alternative: {', '.join(_short(f['extra']))}.",
             f"Orders added only by the reference: {', '.join(_short(f['not_added']))}."]
    for sku, qty, day_lot, day_exp, ts_lot, ts_exp in f["swaps"]:
        d, t = _short([day_lot, ts_lot])
        lines += [f"Tie rule, {qty} unit{'' if qty == 1 else 's'} of {sku} per order:",
                  f"  expiry day, then lot id:   lot {d}, expires {day_exp[:16]}",
                  f"  exact expiry, then lot id: lot {t}, expires {ts_exp[:16]}"]
    lines += [f"The lot differs in {f['changed_lots']} orders. Orders and quantities stay the same.",
              "Full IDs: --json."]
    return "\n".join(lines) + "\n"


def _same(got, want, path):
    """Typed comparison that names the place, never the value read from FILE."""
    if type(got) is not type(want):
        raise Fail(f"{path}: wrong type")
    if type(want) is dict:
        if set(got) != set(want):
            raise Fail(f"{path}: keys differ")
        for key in sorted(want):
            _same(got[key], want[key], f"{path}.{key}")
    elif type(want) is list:
        if len(got) != len(want):
            raise Fail(f"{path}: {len(got)} items, expected {len(want)}")
        for i, (a, b) in enumerate(zip(got, want)):
            _same(a, b, f"{path}[{i}]")
    elif got != want:
        raise Fail(f"{path}: value differs")


def _decode(raw):
    """UTF-8 with or without BOM, or UTF-16LE with BOM (a PowerShell redirect). Anything else is refused."""
    try:
        if raw.startswith(b"\xef\xbb\xbf"):
            return raw[3:].decode("utf-8")
        if raw.startswith(b"\xff\xfe"):
            return raw[2:].decode("utf-16-le")
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        raise Fail("FILE is not UTF-8 or UTF-16LE text. Recover: create it again with --json.")


def verify(dataset, file_arg):
    path = Path(file_arg)
    try:
        if not path.is_file():
            raise Fail(f"cannot read FILE: {file_arg}. Recover: create it with --json.")
        if path.stat().st_size > MAX_FILE:
            raise Fail("FILE is too large to be a receipt")
        raw = path.read_bytes()
    except OSError as error:
        raise Fail(f"cannot read FILE: {error.strerror or type(error).__name__}")
    text = _decode(raw)
    try:
        data = _strict_json(text)
    except json.JSONDecodeError as error:
        raise Fail(f"FILE is not valid JSON (line {error.lineno}, column {error.colno})")
    except RecursionError:
        raise Fail("FILE is nested too deeply")
    if type(data) is not dict or set(data) != set(KEYS):
        raise Fail(f"FILE must be an object with exactly the keys {', '.join(KEYS)}")
    if type(data["sha256"]) is not str:
        raise Fail("receipt.sha256: wrong type")
    try:
        own = _sha({k: v for k, v in data.items() if k != "sha256"})
    except (TypeError, ValueError, RecursionError):
        raise Fail("FILE cannot be hashed canonically")
    if own != data["sha256"]:
        raise Fail("receipt.sha256 does not match the content")
    want = build(dataset, _selection())                   # rebuild and compare: a recomputed hash proves nothing
    _same({k: v for k, v in data.items() if k != "sha256"}, {k: v for k, v in want.items() if k != "sha256"}, "receipt")
    _same(data["sha256"], want["sha256"], "receipt.sha256")   # content first, so the message names the changed field
    return "Verified: the receipt matches a fresh simulation from the official CSV files.\n"


def run(argv):
    if argv in (["-h"], ["--help"]):
        return USAGE + "\n"
    if not argv or argv[0].startswith("-") or len(argv) > 3:
        raise Fail(USAGE)
    rest = argv[1:]
    if rest not in ([], ["--json"], ["--example"]) and not (len(rest) == 2 and rest[0] == "--verify"):
        raise Fail(USAGE)
    dataset = _dataset(argv[0])
    if rest[:1] == ["--verify"]:
        return verify(dataset, rest[1])
    selection = _selection()
    receipt = build(dataset, selection)
    if rest == ["--json"]:
        return json.dumps(receipt, sort_keys=True, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    return example(receipt) if rest == ["--example"] else summary(receipt, selection)


def main(argv=None):
    try:
        out = run(sys.argv[1:] if argv is None else list(argv))
    except Fail as error:
        sys.stderr.write(f"compare_promises: {error}\n")
        return 2
    except Exception as error:                      # no traceback, but never silent: say what kind of failure
        sys.stderr.write(f"compare_promises: unexpected {type(error).__name__}; please report it with the command used.\n")
        return 2
    try:
        sys.stdout.write(out)
        sys.stdout.flush()
    except BrokenPipeError:
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
