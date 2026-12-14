"""Decision projection of a verified inspection-v1 receipt. Simulation only, never a release.

decision(r) -> dict with exactly these keys:
  policy, portfolio, protected_count, first_id, date, short,
  greedy, protect, volume    each {"complete": int, "kept": int, "includes_first": bool}
  delta_complete, delta_kept  protect minus volume

r is an inspection-v1 receipt already verified against its source. This function only reads it: no
allocation, no search, no re-optimization. It answers two questions for the order that is short first:
can another selection still keep it (includes_first), and what does protecting the original commitments
cost against the volume-first plan (delta_complete, delta_kept).

The first order is located by its full ID, never by an 8-character prefix, so two orders sharing a prefix
cannot be confused. ValueError, with the reason, when:
  * there is no first shortage (out of scope), or the first entry is not [full ID, ISO date, positive int];
  * the first entry disagrees with its row, or is not the earliest row with a positive shortfall;
  * the first ID is only a prefix, or a row ID is repeated;
  * a count disagrees with the row flags, or kept and displaced do not split the original commitments.
Standard library only, no side effects on import.
"""
from datetime import date

__all__ = ["decision", "MODES"]

MODES = ("greedy", "protect", "volume")
_FLAG = {"greedy": 4, "protect": 5, "volume": 6}
_POLICIES, _PORTFOLIOS = ("strict", "inclusive"), ("RushProof", "FEFO")


def _int(value, what, minimum=0):
    if type(value) is not int or value < minimum:
        raise ValueError(f"{what}: expected an integer >= {minimum}, got {value!r}")
    return value


def _iso(value, what):
    try:
        if type(value) is str and len(value) == 10 and date.fromisoformat(value).isoformat() == value:
            return value
    except ValueError:
        pass
    raise ValueError(f"{what}: expected a YYYY-MM-DD date, got {value!r}")


def _rows(r):
    rows = r.get("rows")
    if type(rows) is not list or not rows:
        raise ValueError("rows: expected a non-empty list")
    index = {}
    for k, row in enumerate(rows):
        if (type(row) is not list or len(row) != 7 or type(row[0]) is not str or not row[0]
                or any(type(row[i]) is not bool for i in (4, 5, 6))):
            raise ValueError(f"rows[{k}]: expected [id, ship_by, demand, short, greedy, protect, volume]")
        _iso(row[1], f"rows[{k}] ship_by")
        if _int(row[3], f"rows[{k}] short") > _int(row[2], f"rows[{k}] demand"):
            raise ValueError(f"rows[{k}]: shortfall above demand")
        if row[0] in index:
            raise ValueError(f"rows: repeated order ID {row[0]}")
        index[row[0]] = k
    return rows, index


def _first(r, rows, index):
    partial = r.get("partial")
    first = partial.get("first") if type(partial) is dict else None
    if first is None:
        raise ValueError("partial.first is empty: no partial shortage, out of scope")
    if type(first) is not list or len(first) != 3 or type(first[0]) is not str:
        raise ValueError(f"partial.first: expected [order ID, ISO date, units], got {first!r}")
    oid, day, short = first[0], _iso(first[1], "partial.first date"), _int(first[2], "partial.first short", 1)
    if oid not in index:
        clash = sorted(i for i in index if i[:8] == oid[:8])
        hint = f", {len(clash)} rows share the prefix {oid[:8]}" if clash else ""
        raise ValueError(f"partial.first: {oid!r} is not the full ID of a row{hint}")
    row = rows[index[oid]]
    if row[1] != day or row[3] != short:
        raise ValueError(f"partial.first disagrees with its row: {first!r} vs {row[:2] + row[3:4]!r}")
    earliest = next(i for i, x in enumerate(rows) if x[3] > 0)
    if earliest != index[oid]:
        raise ValueError(f"partial.first is not the earliest shortage, that is {rows[earliest][0]}")
    return oid, day, short, row


def _mode(r, name, rows, row, protected_count):
    plan = r.get(name)
    if type(plan) is not dict:
        raise ValueError(f"{name}: expected an object")
    complete = _int(plan.get("complete"), f"{name}.complete")
    kept, displaced = plan.get("kept"), plan.get("displaced")
    if type(kept) is not list or type(displaced) is not list or any(type(i) is not str for i in kept + displaced):
        raise ValueError(f"{name}: kept and displaced must be lists of order IDs")
    if len(set(kept)) != len(kept) or len(set(displaced)) != len(displaced) or set(kept) & set(displaced):
        raise ValueError(f"{name}: kept and displaced repeat or overlap")
    if len(kept) + len(displaced) != protected_count:
        raise ValueError(f"{name}: kept plus displaced is {len(kept) + len(displaced)}, not {protected_count}")
    flag = _FLAG[name]
    if complete != sum(x[flag] for x in rows):
        raise ValueError(f"{name}.complete is {complete} but {sum(x[flag] for x in rows)} rows are kept")
    by_id = {x[0]: x[flag] for x in rows}
    if any(by_id.get(i) is not True for i in kept) or any(by_id.get(i) is not False for i in displaced):
        raise ValueError(f"{name}: kept or displaced disagree with the row flags")
    return {"complete": complete, "kept": len(kept), "includes_first": row[flag]}


def decision(r):
    if type(r) is not dict:
        raise ValueError("receipt: expected a dict")
    if r.get("policy") not in _POLICIES or r.get("portfolio") not in _PORTFOLIOS:
        raise ValueError(f"unknown policy or portfolio: {r.get('policy')!r}, {r.get('portfolio')!r}")
    protected_count = _int(r.get("protected_count"), "protected_count")
    rows, index = _rows(r)
    oid, day, short, row = _first(r, rows, index)
    modes = {name: _mode(r, name, rows, row, protected_count) for name in MODES}
    cohorts = [set(r[name]["kept"]) | set(r[name]["displaced"]) for name in MODES]
    if any(ids != cohorts[0] for ids in cohorts[1:]):
        raise ValueError("Plans do not refer to the same original commitments")
    return {
        "policy": r["policy"], "portfolio": r["portfolio"], "protected_count": protected_count,
        "first_id": oid, "date": day, "short": short,
        **modes,
        "delta_complete": modes["protect"]["complete"] - modes["volume"]["complete"],
        "delta_kept": modes["protect"]["kept"] - modes["volume"]["kept"],
    }
