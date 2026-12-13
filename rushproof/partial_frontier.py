"""How many complete orders a hypothetical PART001 arrival could add while keeping the original promises
(simulation only, offline, not live SCO and never an on-time delivery claim). Stdlib.

plan(dataset, *, units, policy, expiry, available="2026-12-14", allow_deferral=False) -> dict

Case. The four official CSV files (pinned in rushproof.lot_replay) and the audited selection give the open
orders due by its risk date at its warehouse and stock date. Lots expiring on or before as_of + 21 days are left
out. The original plan is the chronological FEFO plan of rushproof.lot_replay (expiry instant, then lot id).
`units` hypothetical PART001 units become available on `available` and expire on `expiry`.

Each proposal is checked by running the unchanged rushproof.baseline.allocate on exactly its orders: atomic
FEFO over the full BOM, every order on max(commit, as_of), validity per `policy` (strict: more than 21 days
left on the ship day, inclusive: at least 21). A proposal counts only if every one of its orders is complete.

Selection (no order IDs or expected results in this module):
1. maximise the number of complete orders;
2. keep every original order, unless allow_deferral=True; then at most ONE original that ships after
   `available` may be deferred, and only if that strictly raises the count;
3. among plans with the same count, prefer added orders with earlier commit dates (input order), then the
   earliest deferred order; the result is deterministic.
The search is greedy with a completion check (exact only up to the PART001 bound below), so each result also
reports nothing it cannot prove: the PART001 bound is kept internally and tests compare against it.

Returned keys: simulation, orders, original_kept, added, deferred, baskets, cents, frozen_without (orders still
complete if the arrival never comes and every lot already assigned stays frozen), replay_without (orders
complete if FEFO is recomputed for the same orders without the arrival), exposed (orders that take arrival
units). Values come from salesOrders.csv (face value), not from SCO.
"""
from datetime import date, timedelta
import json
from pathlib import Path
import re

from rushproof import lot_replay as LR
from rushproof.baseline import allocate

SKU = "PART001"
ARRIVAL = "hypothetical-arrival"
POLICIES = ("strict", "inclusive")
MAX_UNITS = 7
SELECTION = Path(__file__).resolve().parent / "lot_selection.json"
_ISO = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def _fail(message):
    raise ValueError(message)


def _day(value, what):
    if type(value) is not str or not _ISO.fullmatch(value):
        _fail(f"{what} must be an ISO date YYYY-MM-DD, got {value!r}")
    try:
        return date.fromisoformat(value)
    except ValueError:
        _fail(f"{what} is not a calendar date: {value!r}")


class _Case:
    """The official universe, read once per call; every proposal is simulated with baseline.allocate."""

    def __init__(self, dataset, policy):
        selection = json.loads(SELECTION.read_text(encoding="utf-8"))
        self.as_of, through, warehouse = LR._selection(selection)          # selection digest is pinned
        self.orders, self.need, stock, self.table = LR._universe(dataset, self.as_of, through, warehouse)
        cutoff = (self.as_of + timedelta(days=LR.SHELF["strict"])).isoformat()
        self.stock = {lid: row for lid, row in stock.items() if row["ExpirationDate"][:10] > cutoff}
        self.policy = policy
        self.index = {oid: i for i, oid in enumerate(self.orders)}
        self.original = self._complete(set(self.orders), None, ship="now")
        replayed, _ = LR._run(set(self.orders), "now", policy, "timestamp_first",
                              (self.orders, self.need, self.stock, self.as_of))
        if replayed != self.original:
            _fail("the original plan differs from rushproof.lot_replay; refusing to compare")

    def _lots(self, arrival):
        lots = [{"id": f"{row['ExpirationDate']}|{lid}", "sku": row["ProductId"], "quantity": LR._whole(row["Quantity"], lid),
                 "expires_on": row["ExpirationDate"][:10], "available_on": self.as_of.isoformat()}
                for lid, row in self.stock.items()]
        if arrival:
            units, available, expiry = arrival
            lots.append({"id": f"{expiry} 00:00:00|{ARRIVAL}", "sku": SKU, "quantity": units,
                         "expires_on": expiry, "available_on": available})
        return lots

    def run(self, ids, arrival, ship="schedule"):
        """Atomic FEFO on exactly these orders; returns (complete order ids, plan lines)."""
        orders = [{"id": oid, "demand": dict(self.need[oid]),
                   "ship_by": self.as_of.isoformat() if ship == "now" else max(self.as_of.isoformat(), self.table[oid][0])}
                  for oid in self.orders if oid in ids]
        plan = allocate({"as_of": self.as_of.isoformat(), "min_shelf_life_days": LR.SHELF[self.policy],
                         "lots": self._lots(arrival), "orders": orders}, order_priority=self.index)
        return {line["order_id"] for line in plan}, plan

    def _complete(self, ids, arrival, ship="schedule"):
        return self.run(ids, arrival, ship)[0]

    def feasible(self, ids, arrival):
        return self._complete(ids, arrival) == ids


def _fill(case, keep, arrival, candidates, limit):
    """Largest feasible set of added orders found by trying the cheapest PART001 users first (count oracle)."""
    chosen = []
    for oid in sorted(candidates, key=lambda o: (case.need[o][SKU], case.index[o])):
        if len(chosen) == limit:
            break
        if case.feasible(keep | set(chosen) | {oid}, arrival):
            chosen.append(oid)
    return chosen


def _earliest(case, keep, arrival, candidates, target):
    """Among sets of `target` added orders, prefer earlier commit dates: lexicographic greedy with a check that
    the target is still reachable after each pick."""
    picked, pool = [], sorted(candidates, key=lambda o: case.index[o])
    for oid in pool:
        if len(picked) == target:
            break
        trial = picked + [oid]
        if not case.feasible(keep | set(trial), arrival):
            continue
        rest = [o for o in pool if o not in trial and case.index[o] > case.index[oid]]
        if len(trial) + len(_fill(case, keep | set(trial), arrival, rest, target - len(trial))) >= target:
            picked = trial
    return picked


def _best(case, keep, arrival, candidates, units, freed):
    # Every added order needs at least one PART001 unit and the originals use all units on hand, so at most
    # units + freed orders can be added; stop searching there.
    limit = units + freed
    count = len(_fill(case, keep, arrival, candidates, limit))
    return _earliest(case, keep, arrival, candidates, count) if count else []


def plan(dataset, *, units, policy, expiry, available="2026-12-14", allow_deferral=False):
    if not isinstance(dataset, Path):
        _fail("dataset must be a pathlib.Path")
    if type(units) is not int or not 0 <= units <= MAX_UNITS:
        _fail(f"units must be an int from 0 to {MAX_UNITS}, got {units!r}")
    if type(policy) is not str or policy not in POLICIES:
        _fail(f"policy must be one of {POLICIES}, got {policy!r}")
    _day(expiry, "expiry")
    arrive_on = _day(available, "available")
    if type(allow_deferral) is not bool:
        _fail(f"allow_deferral must be a bool, got {allow_deferral!r}")
    case = _Case(dataset, policy)
    if arrive_on < case.as_of:
        _fail(f"available must not be before the stock date {case.as_of}")
    arrival = (units, available, expiry) if units else None
    base = case.original
    if case._complete(base, arrival) != base:
        _fail("the original orders are not all complete with this arrival; nothing to compare")
    on_hand = sum(LR._whole(r["Quantity"], lid) for lid, r in case.stock.items() if r["ProductId"] == SKU)
    slack = on_hand - sum(case.need[o][SKU] for o in base)               # 0 in the official case
    outside = [o for o in case.orders if o not in base]
    added = _best(case, base, arrival, outside, units + slack, 0)
    deferred = []
    if allow_deferral:
        best_count = len(added)
        options = sorted((o for o in base if case.table[o][0] > available), key=lambda o: case.index[o])
        for oid in options:
            freed = case.need[oid][SKU]
            if freed - 1 + units + slack <= best_count:                   # PART001 bound: cannot beat the best
                continue
            keep = base - {oid}
            trial = _best(case, keep, arrival, outside, units + slack, freed)
            if len(trial) - 1 > best_count:                               # strictly more complete orders
                best_count, added, deferred = len(trial) - 1, trial, [oid]
    chosen = (base - set(deferred)) | set(added)
    complete, lines = case.run(chosen, arrival)
    if complete != chosen:
        _fail("internal error: the selected plan is not complete")      # never expected
    exposed = sorted({line["order_id"] for line in lines if line["lot_id"].endswith("|" + ARRIVAL)})
    frozen = len(chosen) - len(exposed)
    replay = len(case._complete(chosen, None))
    return {"simulation": True, "orders": len(chosen), "original_kept": len(base) - len(deferred),
            "added": sorted(added), "deferred": sorted(deferred),
            "baskets": sum(case.table[o][1] for o in chosen), "cents": sum(case.table[o][2] for o in chosen),
            "frozen_without": frozen, "replay_without": replay, "exposed": exposed}
