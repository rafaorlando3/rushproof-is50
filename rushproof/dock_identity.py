"""Same total, different orders: the identity receipt of a late PART004 receipt. Pure, standard library.

build_identity(packet, fefo_ids) -> dict
* packet: the verified dock packet (canonical sha256 must equal PACKET_SHA256, the pin of rushproof.dock_inputs).
* fefo_ids: set of the 126 order ids of the strict FEFO reference (sorted canonical sha256 FEFO_IDS_SHA256).
No file is read and no plan is embedded. Only fixed scenario ids and sha256 pins are constants.

1. Rebuild the two plans of 137 kept before picking on 2026-12-19, both from the same hypothetical receipt
   (9 PART004, available 2026-12-19, expiry 2027-01-10, strict >21):
   paired allocations (131) plus an explicit set of 6 extra orders. The extras' other parts come from
   rushproof.baseline.allocate on the residual of paired for the pool of eight, their PART004 from the original lot
   dc6f93ce or the extra lot, and donor swaps from rushproof.dock_window (planned view). "advance" anticipates
   5dd8951b on 2026-12-17, "wait" adds 57d6d227 instead. Each rebuilt plan must hash to its pin.
2. For the 8 cases {advance, wait} x {strict 21, inclusive 20} x {arrival 19, 20}, expiry 2027-01-10, 9 units:
   freeze the 96 protected orders and every line before 2026-12-19, call rushproof.dock_breach.breach with
   prior_new = the plan's extra units, and rebuild the repaired plan. Each repair is checked: same frozen lines and
   prefix, bill of materials of every kept order, lot eligibility and capacity, and rushproof.recovery_verify.
3. Report per case: orders, baskets, reference_131, fefo_126, previous_131_missing, source_plan, closed_sha,
   new_plan, stock_sha, changed_lot_orders.
The two receipts are hypotheses: nothing is confirmed, picked or released. Errors raise ValueError (IdentityRefused).
verify_identity rebuilds everything and compares with typed canonical equality.
"""
from collections import Counter
from datetime import date

from rushproof.baseline import allocate
from rushproof.dock_breach import breach
from rushproof.dock_inputs import PACKET_SHA256
from rushproof.dock_window import dock_window
from rushproof.inbound_recovery import PRIORITY_SKU
from rushproof.oracle import score_plan
from rushproof.recovery import residual_snapshot
from rushproof.recovery_verify import verify
from rushproof.triage import json_sha256

__all__ = ["build_identity", "verify_identity", "IdentityRefused", "PACKET_SHA256", "FEFO_IDS_SHA256",
           "SOURCE_PLAN_SHA256", "FORMAT"]
FORMAT = "rushproof_dock_identity_v1"
FEFO_IDS_SHA256 = "8d95688cc402c8341e6220f40b4051f4c3c56a3217f236b2cbd347726bc471c7"
SOURCE_PLAN_SHA256 = {"advance": "4e8d3b2fc850297b397e791fa5ddab1aac98f522e6152367881bb5d8cbce9903",
                      "wait": "4e080f2f48ed48bfb05ab2f5a130ff2cfc4ed1874828fefaaae5b562d00e594b"}
SKU = "PART004"
POOL = ("5dd8951b-60b0-4d25-847c-741a3a5fadbe", "b6e91426-7a31-403d-a68d-487e4df18dd3",
        "f43b0052-bf32-4527-8fd3-e762343e0610", "3865e46e-7cdd-48ec-a91c-442ef2a08940",
        "57d6d227-1734-4af6-9353-1dff4cad071e", "e0bd01df-9f27-43bd-940b-2bed2b83e026",
        "2eb6feb2-c1bb-47a3-97e8-2a7217ab1996", "6edd1874-c8d1-4c6e-99b8-2f896c4fcb81")
_COMMON = ("2eb6feb2-c1bb-47a3-97e8-2a7217ab1996", "3865e46e-7cdd-48ec-a91c-442ef2a08940",
           "6edd1874-c8d1-4c6e-99b8-2f896c4fcb81", "e0bd01df-9f27-43bd-940b-2bed2b83e026",
           "f43b0052-bf32-4527-8fd3-e762343e0610")
EXTRAS = {"advance": _COMMON + ("5dd8951b-60b0-4d25-847c-741a3a5fadbe",),
          "wait": _COMMON + ("57d6d227-1734-4af6-9353-1dff4cad071e",)}
PLANNED = ("2026-12-19", "2027-01-10", 9, 21)          # the receipt both plans of 137 were built on
CUTOFF = "2026-12-19"                                   # picking of this day not started, everything before closed
CASES = tuple((n, t, d) for n in ("advance", "wait") for t in (21, 20) for d in (19, 20))
FIELDS = ("orders", "baskets", "reference_131", "fefo_126", "previous_131_missing", "source_plan", "closed_sha",
          "new_plan", "stock_sha", "changed_lot_orders")


class IdentityRefused(ValueError):
    """The packet, the FEFO ids or an intermediate check failed. The message names the cause."""


def _need(cond, message):
    if not cond:
        raise IdentityRefused(message)


def _ids(lines):
    return {x["order_id"] for x in lines}


def _canonical(plan):
    return sorted(plan, key=lambda x: (x["order_id"], x["lot_id"]))


def _line(order_id, lot_id, quantity):
    return {"order_id": order_id, "lot_id": lot_id, "quantity": quantity}


def _eligible(available, day, expiry, shelf):
    return available <= day and (date.fromisoformat(expiry) - date.fromisoformat(day)).days > shelf


class _World:
    def __init__(self, packet, fefo_ids):
        _need(isinstance(packet, dict), "packet must be a dict")
        _need(json_sha256(packet) == PACKET_SHA256, "packet does not match the pinned packet sha256")
        _need(isinstance(fefo_ids, (set, frozenset)) and all(isinstance(i, str) for i in fefo_ids),
              "fefo_ids must be a set of order ids")
        _need(json_sha256(sorted(fefo_ids)) == FEFO_IDS_SHA256, "fefo_ids do not match the pinned FEFO ids sha256")
        self.p = packet
        S = packet["snapshot"]
        self.D = {o["id"]: o["ship_by"] for o in S["orders"]}
        self.M = {o["id"]: o["demand"] for o in S["orders"]}
        self.P = packet["paired"]
        self.A, self.B, self.C = _ids(self.P), set(packet["protected"]), set(fefo_ids)
        _need((len(self.A), len(self.B), len(self.C), len(self.C - self.A)) == (131, 96, 126, 3),
              "paired, protected or FEFO sets have unexpected sizes")
        _need(self.B <= self.A and set(POOL) <= set(self.D) and not set(POOL) & self.A, "pool or protected ids invalid")
        self.base = dict(S, lots=S["lots"] + [packet["primary"]])
        self.new = packet["secondary"]["id"]
        _need(packet["secondary"]["sku"] == SKU, "secondary lot is not PART004")
        fixed = [r for r in self.P if r["order_id"] in self.B]
        rem = residual_snapshot(self.base, fixed, set(self.D) - self.B)
        lots = [l for l in rem["lots"] if l["sku"] == SKU and _eligible(l["available_on"], "2026-12-17", l["expires_on"], 20)]
        _need(len(lots) == 1, "expected exactly one original PART004 lot eligible through the horizon")
        self.lot = lots[0]
        self.old = self.lot["id"]
        self.donors = sorted([[j["order_id"], self.D[j["order_id"]], j["quantity"]] for j in self.P
                              if j["order_id"] not in self.B and j["lot_id"] == self.old])
        _need(self.lot["quantity"] == sum(n for *_, n in self.donors) == 26, "original lot is not fully reserved to donors")
        res = residual_snapshot(self.base, self.P, set(POOL))
        res["orders"] = [dict(o, demand={a: b for a, b in o["demand"].items() if a != SKU}) for o in res["orders"]]
        self.tail = allocate(res, priority_sku=PRIORITY_SKU)
        _need(_ids(self.tail) == set(POOL), "other parts of the pool of eight cannot be allocated")

    def supply(self, shelf, arrival, expiry, quantity):
        extra = [dict(self.p["secondary"], quantity=quantity, expires_on=expiry, available_on=arrival)] if quantity else []
        return dict(self.base, min_shelf_life_days=shelf, lots=self.base["lots"] + extra)

    def losses(self, xs):
        return [[i, self.D[i], self.M[i][SKU]] for i in sorted(xs, key=lambda i: (self.D[i], i))]

    def source_plan(self, name):
        xs = EXTRAS[name]
        arrival, expiry, quantity, shelf = PLANNED
        z = dock_window(self.donors, self.losses(xs), arrival, expiry, quantity, shelf)["planned"]
        _need(z["feasible"], f"{name}: planned receipt cannot carry the extras")
        direct, swaps = dict(z["direct"]), {i: q for i, _, q, _ in z["swaps"]}
        plan = []
        for line in self.P:
            i = line["order_id"]
            if i in swaps and line["lot_id"] == self.old:
                rest = line["quantity"] - swaps[i]
                _need(rest >= 0, f"{name}: swap larger than the donor line of {i}")
                if rest:
                    plan.append(_line(i, self.old, rest))
                plan.append(_line(i, self.new, swaps[i]))
            else:
                plan.append(line)
        for i in xs:
            plan.append(_line(i, self.new if i in direct else self.old, self.M[i][SKU]))
        plan.extend(l for l in self.tail if l["order_id"] in xs)
        plan = _canonical(plan)
        _need(_ids(plan) == self.A | set(xs) and len(_ids(plan)) == 137, f"{name}: plan is not 137 orders")
        _need(json_sha256(plan) == SOURCE_PLAN_SHA256[name], f"{name}: rebuilt plan does not match its pin")
        data = self.supply(shelf, arrival, expiry, quantity)
        _need(not verify(data, self.P, plan, self.B), f"{name}: rebuilt plan fails verification")
        return plan

    def check(self, data, plan, label):
        lots = {l["id"]: l for l in data["lots"]}
        used, per = Counter(), {}
        for line in plan:
            lot = lots.get(line["lot_id"])
            _need(lot is not None, f"{label}: unknown lot {line['lot_id']}")
            i = line["order_id"]
            _need(_eligible(lot["available_on"], self.D[i], lot["expires_on"], data["min_shelf_life_days"]),
                  f"{label}: lot {lot['id']} not eligible for {i}")
            used[lot["id"]] += line["quantity"]
            per.setdefault(i, Counter())[lot["sku"]] += line["quantity"]
        _need(all(used[k] <= lots[k]["quantity"] for k in used), f"{label}: a lot is over its quantity")
        _need(all(dict(per[i]) == self.M[i] for i in per), f"{label}: bill of materials differs for some order")

    def case(self, name, source, shelf, day):
        arrival, expiry, quantity = f"2026-12-{day}", PLANNED[1], PLANNED[2]
        label = f"{name}|{shelf}|{day}|10|9"
        lock = self.B | {i for i in _ids(source) if self.D[i] < CUTOFF}
        locked = [j for j in source if j["order_id"] in lock]
        _need(all(j["lot_id"] != self.new for j in locked), f"{label}: a closed line uses the extra lot")
        rows = [[i, self.D[i], self.M[i][SKU], i in self.A, i in self.C, self.p["baskets"][i]]
                for i in sorted(_ids(source) - lock) if SKU in self.M[i]]
        free = self.lot["quantity"] - sum(j["quantity"] for j in locked if j["lot_id"] == self.old and j["order_id"] not in self.B)
        prior = {}
        for j in source:
            if j["lot_id"] == self.new:
                prior[j["order_id"]] = prior.get(j["order_id"], 0) + j["quantity"]
        _need(set(prior) <= {r[0] for r in rows}, f"{label}: extra units planned on a closed order")
        r = breach(rows, free, arrival, expiry, quantity, shelf, prior_new=prior)
        _need(r["simulation_only"] is True and r["release_allowed"] is False, f"{label}: breach result not a simulation")
        omitted = set(r["dropped"])
        plan = [j for j in source if j["order_id"] not in omitted and (j["order_id"] in lock or j["lot_id"] not in (self.old, self.new))]
        for i, _, need, *_ in rows:
            if i in omitted:
                continue
            got = r["new_units"].get(i, 0)
            if got:
                plan.append(_line(i, self.new, got))
            if got < need:
                plan.append(_line(i, self.old, need - got))
        plan = _canonical(plan)
        data = self.supply(shelf, arrival, expiry, quantity)
        before = lambda pl: _canonical([j for j in pl if self.D[j["order_id"]] < CUTOFF])
        _need(_ids(plan) == _ids(source) - omitted, f"{label}: repaired orders differ from source minus dropped")
        _need(before(plan) == before(source), f"{label}: lines before {CUTOFF} changed")
        _need(all(j in plan for j in locked), f"{label}: a closed or protected line changed")
        self.check(data, plan, label)
        _need(not verify(data, locked, plan, lock), f"{label}: closed lines fail verification")
        _need(not verify(data, self.P, plan, self.B), f"{label}: protected orders fail verification")
        changed = sorted(i for i in _ids(plan) if r["new_units"].get(i, 0) != prior.get(i, 0))
        _need(changed == sorted(r["reallocated"]), f"{label}: reallocation report differs from the plan")
        x = _ids(plan)
        orders, _ = score_plan(data, plan)
        return {"orders": orders, "baskets": sum(self.p["baskets"][i] for i in x), "reference_131": len(x & self.A),
                "fefo_126": len(x & self.C), "previous_131_missing": sorted(self.A - x),
                "source_plan": json_sha256(source), "closed_sha": json_sha256(_canonical(locked)),
                "new_plan": json_sha256(plan), "stock_sha": json_sha256(data), "changed_lot_orders": changed}


def build_identity(packet, fefo_ids):
    w = _World(packet, fefo_ids)
    sources = {name: w.source_plan(name) for name in EXTRAS}
    cases = {f"{n}|{t}|{d}|10|9": w.case(n, sources[n], t, d) for n, t, d in CASES}
    return {"format": FORMAT, "simulation_only": True, "release_allowed": False, "physical_confirmation": False,
            "packet_sha256": PACKET_SHA256, "cases": cases,
            "hypothesis": {"sku": SKU, "quantity": PLANNED[2], "expires_on": PLANNED[1], "arrivals": ["2026-12-19", "2026-12-20"],
                           "policies": {"21": "strict expiry > ship + 21 days", "20": "inclusive expiry >= ship + 21 days"},
                           "cutoff": CUTOFF}}


def _typed_equal(a, b):
    if type(a) is not type(b):
        return False
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(_typed_equal(a[k], b[k]) for k in a)
    if isinstance(a, list):
        return len(a) == len(b) and all(_typed_equal(x, y) for x, y in zip(a, b))
    return a == b


def verify_identity(packet, fefo_ids, identity):
    """Rebuild everything and require typed canonical equality. Returns True or raises IdentityRefused."""
    expected = build_identity(packet, fefo_ids)
    _need(isinstance(identity, dict) and json_sha256(identity) == json_sha256(expected) and _typed_equal(identity, expected),
          "identity receipt differs from the full rebuild")
    return True
