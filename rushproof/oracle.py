"""Holiday Rush oracle: exact optimum and independent plan check.

Owner: Claude (IS50-PROVA-R1). Standard library only. Does not import the
baseline, the decision module or Codex's validator/scorer.

Objective (lexicographic): maximise the number of complete orders, then
minimise the units left in lots whose ``expires_on`` lies in
``[as_of, risk_through]`` (inclusive).  "Remaining at risk" is a waste proxy,
not measured spoilage.

Method
------
Lots carry a single SKU and the at-risk flag belongs to the lot, so for a
fixed set ``S`` of accepted orders the problem decomposes by SKU into a
transportation problem (lots -> orders of ``S`` that demand the SKU, edges only
where the lot is eligible).  Each one is solved exactly as a min-cost flow
(successive shortest paths with Bellman-Ford; integral by total
unimodularity): it is feasible iff the max flow equals the SKU demand of ``S``,
and its cost (-1 per unit drawn from an at-risk lot) gives the maximum number
of at-risk units that can be consumed.  This explores *every* alternative lot
allocation implicitly, not just FEFO.

The combinatorial part -- which orders to accept atomically -- is NP-hard in
general (multi-SKU atomic baskets), so ``optimal_score`` enumerates order
subsets by depth-first search with two exact prunings: infeasibility is
inherited by supersets, and a branch is cut when it can no longer reach the
best order count.  Worst case is 2^n, so it is guarded by ``max_orders``;
larger snapshots must be reduced to a declared cohort by the caller.

``exhaustive_score`` is a second, deliberately naive engine that enumerates
every integer allocation matrix lot by lot.  It is only for tiny fixtures and
exists to cross-check the flow engine.

``check_plan`` / ``score_plan`` validate and score any candidate plan from
first principles.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta

__all__ = [
    "optimal_score",
    "optimal_plan",
    "exhaustive_score",
    "check_plan",
    "checker_for_snapshot",
    "score_plan",
    "DEFAULT_MAX_ORDERS",
]

DEFAULT_MAX_ORDERS = 20
_INF = float("inf")


# --------------------------------------------------------------------------
# Snapshot model (independent parsing)
# --------------------------------------------------------------------------

def _date(value, field):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    raise ValueError(f"{field}: expected an ISO date, got {value!r}")


def _pos_int(value, field):
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{field}: expected a positive integer, got {value!r}")
    return value


class _Model:
    """Parsed snapshot with eligibility and risk predicates."""

    def __init__(self, snapshot):
        self.as_of = _date(snapshot["as_of"], "as_of")
        self.risk_through = _date(snapshot["risk_through"], "risk_through")
        msl = snapshot["min_shelf_life_days"]
        if isinstance(msl, bool) or not isinstance(msl, int) or msl < 0:
            raise ValueError(f"min_shelf_life_days: expected a nonnegative integer, got {msl!r}")
        self.shelf = timedelta(days=msl)

        self.orders = {}  # id -> (ship_by, {sku: units})
        for raw in snapshot["orders"]:
            oid = raw["id"]
            if not isinstance(oid, str):
                raise ValueError(f"order id must be a string, got {oid!r}")
            if oid in self.orders:
                raise ValueError(f"duplicate order id {oid!r}")
            ship_by = _date(raw["ship_by"], f"order {oid}.ship_by")
            if ship_by < self.as_of:
                raise ValueError(f"order {oid}: ship_by {ship_by} is before as_of {self.as_of}")
            demand_raw = raw["demand"]
            if not isinstance(demand_raw, dict) or not demand_raw:
                raise ValueError(f"order {oid}: demand must be a non-empty SKU->units mapping")
            demand = {}
            for sku, units in demand_raw.items():
                if not isinstance(sku, str):
                    raise ValueError(f"order {oid}: SKU must be a string, got {sku!r}")
                demand[sku] = _pos_int(units, f"order {oid}.demand[{sku}]")
            self.orders[oid] = (ship_by, demand)

        self.lots = {}  # id -> (sku, qty, available_on, expires_on)
        for raw in snapshot["lots"]:
            lid = raw["id"]
            if not isinstance(lid, str):
                raise ValueError(f"lot id must be a string, got {lid!r}")
            if lid in self.lots:
                raise ValueError(f"duplicate lot id {lid!r}")
            sku = raw["sku"]
            if not isinstance(sku, str):
                raise ValueError(f"lot {lid}: SKU must be a string, got {sku!r}")
            qty = _pos_int(raw["quantity"], f"lot {lid}.quantity")
            if raw.get("available_on") is None or raw.get("expires_on") is None:
                raise ValueError(f"lot {lid}: undated lot reached the oracle")
            self.lots[lid] = (
                sku,
                qty,
                _date(raw["available_on"], f"lot {lid}.available_on"),
                _date(raw["expires_on"], f"lot {lid}.expires_on"),
            )

        self.order_ids = sorted(self.orders)
        self.lots_by_sku = {}
        for lid in sorted(self.lots):
            self.lots_by_sku.setdefault(self.lots[lid][0], []).append(lid)
        self.at_risk = {lid for lid, lot in self.lots.items() if self.as_of <= lot[3] <= self.risk_through}
        self.total_at_risk = sum(self.lots[lid][1] for lid in self.at_risk)

    def eligible(self, oid, lid):
        ship_by, demand = self.orders[oid]
        sku, _qty, available_on, expires_on = self.lots[lid]
        return sku in demand and available_on <= ship_by and expires_on > ship_by + self.shelf


# --------------------------------------------------------------------------
# Min-cost flow (successive shortest paths, Bellman-Ford)
# --------------------------------------------------------------------------

def _min_cost_flow(n_nodes, arcs, source, sink):
    """Return (flow, cost, flow_on_each_arc) of a min-cost maximum flow.

    ``arcs`` is a list of ``(u, v, capacity, cost)``.  The input network must
    have no negative-cost cycle (ours is a DAG), which SSP then preserves.
    """
    head, to, cap, cost = [], [], [], []
    for u, v, c, w in arcs:
        head += [u, v]
        to += [v, u]
        cap += [c, 0]
        cost += [w, -w]
    m = len(to)
    flow = total = 0
    while True:
        dist = [_INF] * n_nodes
        via = [-1] * n_nodes
        dist[source] = 0
        for _ in range(n_nodes - 1):
            changed = False
            for e in range(m):
                if cap[e] > 0:
                    du = dist[head[e]]
                    if du != _INF and du + cost[e] < dist[to[e]]:
                        dist[to[e]] = du + cost[e]
                        via[to[e]] = e
                        changed = True
            if not changed:
                break
        if dist[sink] == _INF:
            break
        push = _INF
        v = sink
        while v != source:
            e = via[v]
            push = min(push, cap[e])
            v = head[e]
        v = sink
        while v != source:
            e = via[v]
            cap[e] -= push
            cap[e ^ 1] += push
            v = head[e]
        flow += push
        total += push * dist[sink]
    return flow, total, [arcs[i][2] - cap[2 * i] for i in range(len(arcs))]


class _FlowEngine:
    def __init__(self, model):
        self.model = model
        self._memo = {}

    def sku(self, sku, oids):
        """Solve one SKU for the accepted orders ``oids`` (sorted tuple).

        Returns ``(feasible, at_risk_units_used, [(oid, lid, qty), ...])``.
        """
        key = (sku, oids)
        hit = self._memo.get(key)
        if hit is not None:
            return hit
        model = self.model
        lids = model.lots_by_sku.get(sku, [])
        n_l, n_o = len(lids), len(oids)
        source, sink = 0, n_l + n_o + 1
        arcs, pairs = [], []
        for i, lid in enumerate(lids):
            arcs.append((source, 1 + i, model.lots[lid][1], -1 if lid in model.at_risk else 0))
        need = 0
        for j, oid in enumerate(oids):
            units = model.orders[oid][1][sku]
            need += units
            arcs.append((1 + n_l + j, sink, units, 0))
            for i, lid in enumerate(lids):
                if model.eligible(oid, lid):
                    pairs.append((len(arcs), oid, lid))
                    arcs.append((1 + i, 1 + n_l + j, units, 0))
        flow, cost, arc_flow = _min_cost_flow(n_l + n_o + 2, arcs, source, sink)
        lines = [(oid, lid, arc_flow[a]) for a, oid, lid in pairs if arc_flow[a] > 0]
        result = (flow == need, -cost, lines)
        self._memo[key] = result
        return result

    def accepted_skus(self, selected, sku):
        return tuple(o for o in selected if sku in self.model.orders[o][1])

    def solve(self, max_orders, reference_ids=(), min_reference=0):
        model = self.model
        ids = model.order_ids
        n = len(ids)
        if max_orders is not None and n > max_orders:
            raise ValueError(
                f"oracle limited to {max_orders} orders (got {n}); evaluate a declared cohort"
            )
        reference_ids = set(reference_ids)
        if min_reference < 0 or min_reference > len(reference_ids) or not reference_ids <= model.orders.keys():
            raise ValueError("Invalid oracle order-retention constraint")
        best = {"count": -1, "risk": None, "set": ()}

        def evaluate(selected):
            skus = {s for o in selected for s in model.orders[o][1]}
            used = sum(self.sku(s, self.accepted_skus(selected, s))[1] for s in skus)
            count, risk = len(selected), model.total_at_risk - used
            if count > best["count"] or (count == best["count"] and risk < best["risk"]):
                best.update(count=count, risk=risk, set=tuple(selected))

        def dfs(i, selected):
            if len(selected) + (n - i) < best["count"]:
                return
            if i == n:
                if len(reference_ids.intersection(selected)) >= min_reference:
                    evaluate(selected)
                return
            oid = ids[i]
            trial = selected + [oid]
            if all(self.sku(s, self.accepted_skus(trial, s))[0] for s in model.orders[oid][1]):
                dfs(i + 1, trial)
            dfs(i + 1, selected)

        dfs(0, [])
        if best["count"] < 0:
            raise ValueError("No feasible plan satisfies the oracle order-retention constraint")
        return best["count"], best["risk"], best["set"]


# --------------------------------------------------------------------------
# Public API
# --------------------------------------------------------------------------

def optimal_score(snapshot, max_orders=DEFAULT_MAX_ORDERS, *, reference_ids=(), min_reference=0):
    """Exact ``(complete_orders, remaining_at_risk)`` optimum of ``snapshot``."""
    count, risk, _ = _FlowEngine(_Model(snapshot)).solve(max_orders, reference_ids, min_reference)
    return count, risk


def optimal_plan(snapshot, max_orders=DEFAULT_MAX_ORDERS):
    """One plan that attains ``optimal_score``.

    The score is unique; the witness is not.  Ties are broken toward the
    lexicographically first accepted-order set by ID (DFS includes earlier
    IDs first and only replaces on strict improvement).  Lines are sorted by
    ``(order_id, lot_id)``.
    """
    engine = _FlowEngine(_Model(snapshot))
    _, _, selected = engine.solve(max_orders)
    lines = []
    for sku in sorted({s for o in selected for s in engine.model.orders[o][1]}):
        lines.extend(engine.sku(sku, engine.accepted_skus(list(selected), sku))[2])
    return [
        {"order_id": o, "lot_id": l, "quantity": q} for o, l, q in sorted(lines)
    ]


def exhaustive_score(snapshot, max_leaves=500_000):
    """Brute-force optimum by enumerating every integer allocation matrix.

    Independent of the flow engine; only for tiny fixtures.  Raises
    ``RuntimeError`` if the search exceeds ``max_leaves`` complete plans.
    """
    model = _Model(snapshot)
    ids = model.order_ids
    remaining = {lid: lot[1] for lid, lot in model.lots.items()}
    at_risk = sorted(model.at_risk)
    best = [-1, None]
    leaves = [0]

    def finish(i, count):
        if i == len(ids):
            leaves[0] += 1
            if leaves[0] > max_leaves:
                raise RuntimeError("exhaustive search exceeded max_leaves")
            risk = sum(remaining[lid] for lid in at_risk)
            if count > best[0] or (count == best[0] and risk < best[1]):
                best[0], best[1] = count, risk
            return
        oid = ids[i]
        finish(i + 1, count)  # reject this order
        demand = model.orders[oid][1]
        skus = sorted(demand)

        def cover(k):
            if k == len(skus):
                finish(i + 1, count + 1)
                return
            sku = skus[k]
            pool = [lid for lid in model.lots_by_sku.get(sku, []) if model.eligible(oid, lid)]

            def place(j, need):
                if need == 0:
                    cover(k + 1)
                    return
                if j == len(pool):
                    return
                lid = pool[j]
                for q in range(min(need, remaining[lid]), -1, -1):
                    remaining[lid] -= q
                    place(j + 1, need - q)
                    remaining[lid] += q

            place(0, demand[sku])

        cover(0)

    finish(0, 0)
    return best[0], best[1]


def check_plan(snapshot, plan):
    """Return a list of human-readable violations (empty list == feasible)."""
    return _violations(_Model(snapshot), plan)


def checker_for_snapshot(snapshot):
    """Parse and validate ``snapshot`` once; return ``check(plan) -> violations``.

    ``check(plan)`` gives exactly ``check_plan(snapshot, plan)`` for the
    snapshot as it was when the checker was made. Snapshot errors are raised
    here, as ``check_plan`` raises them. Nothing is cached beyond the
    returned closure.
    """
    model = _Model(snapshot)
    return lambda plan: _violations(model, plan)


def _violations(model, plan):
    problems = []
    delivered = {}  # oid -> {sku: units}
    drawn = {}  # lid -> units
    seen_pairs = set()
    if not isinstance(plan, list):
        return [f"plan must be a list, got {type(plan).__name__}"]
    for n, line in enumerate(plan):
        if not isinstance(line, dict) or set(line) != {"order_id", "lot_id", "quantity"}:
            problems.append(f"line {n}: expected exactly order_id, lot_id, quantity")
            continue
        oid, lid, qty = line["order_id"], line["lot_id"], line["quantity"]
        if oid not in model.orders:
            problems.append(f"line {n}: unknown order {oid!r}")
            continue
        if lid not in model.lots:
            problems.append(f"line {n}: unknown lot {lid!r}")
            continue
        if isinstance(qty, bool) or not isinstance(qty, int) or qty <= 0:
            problems.append(f"line {n}: quantity must be a positive integer, got {qty!r}")
            continue
        if (oid, lid) in seen_pairs:
            problems.append(f"line {n}: duplicate line for order {oid} / lot {lid}")
        seen_pairs.add((oid, lid))
        sku = model.lots[lid][0]
        if sku not in model.orders[oid][1]:
            problems.append(f"line {n}: lot {lid} ({sku}) is not demanded by order {oid}")
        elif not model.eligible(oid, lid):
            problems.append(f"line {n}: lot {lid} is not eligible for order {oid}")
        delivered.setdefault(oid, {}).setdefault(sku, 0)
        delivered[oid][sku] += qty
        drawn[lid] = drawn.get(lid, 0) + qty
    for lid in sorted(drawn):
        if drawn[lid] > model.lots[lid][1]:
            problems.append(f"lot {lid}: allocated {drawn[lid]} > quantity {model.lots[lid][1]}")
    for oid in sorted(delivered):
        demand = model.orders[oid][1]
        got = delivered[oid]
        for sku in sorted(set(demand) | set(got)):
            want, have = demand.get(sku, 0), got.get(sku, 0)
            if want != have:
                problems.append(f"order {oid}: {sku} allocated {have}, demanded {want} (not atomic)")
    return problems


def score_plan(snapshot, plan):
    """Score a feasible plan; raise ``ValueError`` listing violations otherwise."""
    model = _Model(snapshot)
    problems = _violations(model, plan)
    if problems:
        raise ValueError("infeasible plan: " + "; ".join(problems))
    drawn = {}
    for line in plan:
        drawn[line["lot_id"]] = drawn.get(line["lot_id"], 0) + line["quantity"]
    complete = len({line["order_id"] for line in plan})
    risk = sum(model.lots[lid][1] - drawn.get(lid, 0) for lid in model.at_risk)
    return complete, risk
