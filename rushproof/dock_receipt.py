"""Re-runnable simulation receipt for one hypothetical secondary PART004 receipt. Pure, standard library, no disk.

build_receipt(packet, lead_id, before, after) -> dict, verify_receipt(packet, lead_id, before, after, receipt) -> bool

Inputs. packet is the IS50 evidence packet, with exactly seven keys (snapshot of 389 historical orders and 119 lots, protected ids, paired lines,
baskets, hypothetical primary PART001 lot, hypothetical secondary PART004 lot without available_on, leads). It must hash
to PACKET_SHA256 with the same canonical JSON as rushproof.triage.json_sha256, so a packet edited and re-hashed is
refused. Independently of the pin, both hypotheses must be present (the secondary without an available_on of its own)
and the primary must be linked to lead PRIMARY_LEAD with the same SKU and quantity. The receipt repeats both
hypotheses with their availability and expiry dates and the primary link. ASSUMPTIONS is an immutable tuple and every
receipt gets a fresh list, so editing a receipt never changes the next one. lead_id is the short id of a PART004 lead. Its availability day is D = max(eta, committed) + 2 days (one day
of delay and one of dock), a hypothesis, not a receipt. before and after are complete plans: lists of dicts with exactly
order_id, lot_id and a positive int quantity.

Checks (any failure refuses, nothing partial is returned):
1. reference: before hashes (sorted order_id, lot_id, quantity) to REFERENCE_SHA256[D], the strong FEFO comparator
   of round doca-1120. A gain cannot be invented by weakening the comparator.
2. oracle, both plans: known orders and lots, lot SKU demanded by the order, available_on <= ship_by (secondary on D,
   primary on its date), strict expiry: (expires_on - ship_by) in days > min_shelf_life_days, lot capacity, and every
   served order receives exactly its demand in every SKU. No repeated order-lot pair.
3. protection: all paired ids served, the protected orders keep their paired lines.
4. prefix: every order shipping before D keeps its paired lines and no order outside paired ships before D.
5. same orders: before and after serve the same ids.
6. other SKUs: every line outside the secondary SKU is identical in before and after.
7. lot balances: every lot is consumed by the same total in before and after.
Counts: changed_before and changed_after are paired ids whose lines differ from paired, saved is their difference, gain
is saved > 0 (a tie is not a gain). orders and baskets come from the packet.
The receipt is a simulation record only: simulation_only is True and release_allowed is False. It never credits a
release, a delivery, a real action or time saved. verify_receipt rebuilds the receipt and compares canonical JSON, so
any change of value or type (1 versus True, 1 versus 1.0, extra or missing key) makes it False.
"""
import json
from datetime import date, timedelta
from hashlib import sha256

__all__ = ["build_receipt", "verify_receipt", "DockReceiptRefused", "PACKET_SHA256", "REFERENCE_SHA256", "PRIMARY_LEAD"]

PACKET_SHA256 = "0ac537961a8732176603d207bd43d01bba42c704e9f34bf6cc5cbc343c830e90"
# sha256 of compact JSON of sorted [order_id, lot_id, quantity] of the strong FEFO plan (doca-1120 local.json, mode
# shortage, plans in local-plans.json) for each availability day. 20/12 and 22/12 equal the paired plan.
REFERENCE_SHA256 = {
    "2026-12-18": "4b2ddf0fcb461fcec708e433f7039c6a0c13e859decad39c56659737a04ba610",
    "2026-12-19": "69f7e583dcf99ef877a575eae7ba43456c3eb8f78ecd168c738b61eb0eb8843a",
    "2026-12-20": "63ca2c951d08748ec5cae9aa235b7cb2622fc2be86ab6e5aa0a0a7f7305b5507",
    "2026-12-22": "63ca2c951d08748ec5cae9aa235b7cb2622fc2be86ab6e5aa0a0a7f7305b5507",
}
MAX_LINES = 20000
RULE = "strict: expires_on more than min_shelf_life_days after ship_by"
ASSUMPTIONS = ("availability and expiry of both receipts are hypotheses, not stock",
               "secondary available_on = max(eta, committed) + 1 day delay + 1 day dock",
               "no release, delivery, real action or time saving is credited")
PRIMARY_LEAD = "a91f55ee"
_PACKET_KEYS = {"baskets", "leads", "paired", "primary", "protected", "secondary", "snapshot"}
_PRIMARY_KEYS = {"id", "sku", "quantity", "available_on", "expires_on"}
_SECONDARY_KEYS = {"id", "sku", "quantity", "expires_on"}


class DockReceiptRefused(ValueError):
    """The inputs do not support a receipt. The message names the first failed check."""


def _json_sha256(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def _lines_sha256(lines):
    rows = sorted([x["order_id"], x["lot_id"], x["quantity"]] for x in lines)
    return sha256(json.dumps(rows, separators=(",", ":")).encode("utf-8")).hexdigest()


def _day(value, what):
    if not isinstance(value, str) or len(value) != 10:
        raise DockReceiptRefused(f"{what} must be a YYYY-MM-DD date")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise DockReceiptRefused(f"{what} is not a valid date") from None


def _need(cond, message):
    if not cond:
        raise DockReceiptRefused(message)


def _lines(lines, name):
    _need(isinstance(lines, list) and len(lines) <= MAX_LINES, f"{name} must be a list of at most {MAX_LINES} lines")
    seen, out = set(), {}
    for k, x in enumerate(lines):
        _need(isinstance(x, dict) and set(x) == {"order_id", "lot_id", "quantity"},
              f"{name} line {k} must have exactly order_id, lot_id and quantity")
        o, l, q = x["order_id"], x["lot_id"], x["quantity"]
        _need(isinstance(o, str) and isinstance(l, str), f"{name} line {k} ids must be text")
        _need(isinstance(q, int) and not isinstance(q, bool) and q > 0, f"{name} line {k} quantity must be a positive int")
        _need((o, l) not in seen, f"{name} repeats order {o} on lot {l}")
        seen.add((o, l))
        out.setdefault(o, {})[l] = q
    return out


def _structure(packet):
    """Shape checks that hold whatever the pin, so a re-pinned packet still needs both hypotheses and their link."""
    _need(isinstance(packet, dict) and set(packet) == _PACKET_KEYS, "packet must have exactly the seven evidence keys")
    pr, sec, leads = packet["primary"], packet["secondary"], packet["leads"]
    _need(isinstance(pr, dict) and set(pr) == _PRIMARY_KEYS, "primary hypothesis must have id, sku, quantity, dates")
    _need(isinstance(sec, dict) and set(sec) == _SECONDARY_KEYS,
          "secondary hypothesis must have id, sku, quantity and expires_on, and no available_on of its own")
    for name, lot in (("primary", pr), ("secondary", sec)):
        _need(isinstance(lot["quantity"], int) and not isinstance(lot["quantity"], bool) and lot["quantity"] > 0,
              f"{name} quantity must be a positive int")
    _need(isinstance(leads, dict) and isinstance(leads.get(PRIMARY_LEAD), dict), f"primary lead {PRIMARY_LEAD} is missing")
    link = leads[PRIMARY_LEAD]
    _need(link.get("sku") == pr["sku"] and link.get("quantity") == pr["quantity"],
          f"primary lead {PRIMARY_LEAD} does not match the primary hypothesis")


def _packet(packet, pin):
    _structure(packet)
    try:
        digest = _json_sha256(packet)
    except (TypeError, ValueError, RecursionError):
        raise DockReceiptRefused("packet is not canonical JSON") from None
    _need(digest == pin, "packet does not match the pinned sha256")
    snap = packet["snapshot"]
    shelf = snap["min_shelf_life_days"]
    _need(isinstance(shelf, int) and not isinstance(shelf, bool) and shelf >= 0, "min_shelf_life_days invalid")
    orders = {o["id"]: (_day(o["ship_by"], "ship_by"), o["demand"]) for o in snap["orders"]}
    lots = {}
    for l in snap["lots"]:
        lots[l["id"]] = (l["sku"], l["quantity"], _day(l["available_on"], "available_on"), _day(l["expires_on"], "expires_on"))
    pr = packet["primary"]
    _need(pr["id"] not in lots, "primary id collides with a snapshot lot")
    lots[pr["id"]] = (pr["sku"], pr["quantity"], _day(pr["available_on"], "primary available_on"),
                      _day(pr["expires_on"], "primary expires_on"))
    return snap, shelf, orders, lots


def _build(packet, lead_id, before, after, pin, reference):
    snap, shelf, orders, lots = _packet(packet, pin)
    sec = packet["secondary"]
    _need(isinstance(lead_id, str) and lead_id in packet["leads"], "unknown lead")
    lead = packet["leads"][lead_id]
    _need(lead.get("sku") == sec["sku"], f"lead {lead_id} is not a {sec['sku']} receipt")
    avail = max(_day(lead["eta"], "eta"), _day(lead["committed"], "committed")) + timedelta(days=2)
    D = avail.isoformat()
    _need(sec["id"] not in lots, "secondary id collides with another lot")
    lots[sec["id"]] = (sec["sku"], sec["quantity"], avail, _day(sec["expires_on"], "secondary expires_on"))
    B, A = _lines(before, "before"), _lines(after, "after")
    _need(D in reference, f"no anchored reference for availability day {D}")
    before_sha = _lines_sha256(before)
    _need(before_sha == reference[D], "before is not the anchored FEFO reference")
    paired = _lines(packet["paired"], "paired")
    protected = set(packet["protected"])
    for name, plan in (("before", B), ("after", A)):
        used = {}
        for o, ls in plan.items():
            _need(o in orders, f"{name} serves unknown order {o}")
            ship, demand = orders[o]
            got = {}
            for l, q in ls.items():
                _need(l in lots, f"{name} uses unknown lot {l}")
                sku, _, av, ex = lots[l]
                _need(sku in demand, f"{name}: order {o} does not demand {sku}")
                _need(av <= ship, f"{name}: lot {l} is not available for order {o}")
                _need((ex - ship).days > shelf, f"{name}: lot {l} fails the strict shelf rule for order {o}")
                got[sku] = got.get(sku, 0) + q
                used[l] = used.get(l, 0) + q
            _need(got == demand, f"{name}: order {o} is not served exactly")
            if ship < avail:
                _need(o in paired and ls == paired[o], f"{name}: order {o} ships before {D} and differs from paired")
        for l, q in used.items():
            _need(q <= lots[l][1], f"{name}: lot {l} is overdrawn")
        _need(set(paired) <= set(plan), f"{name} drops a paired order")
        _need(all(plan[o] == paired[o] for o in protected), f"{name} changes a protected order")
    _need(set(A) == set(B), "after does not serve the same orders as before")
    sku2 = sec["sku"]
    other = lambda plan: {(o, l, q) for o, ls in plan.items() for l, q in ls.items() if lots[l][0] != sku2}
    _need(other(A) == other(B), f"after changes lines outside {sku2}")
    totals = lambda plan: {l: sum(ls.get(l, 0) for ls in plan.values()) for l in lots}
    tb, ta = totals(B), totals(A)
    _need(tb == ta, "after changes the consumption of a lot")
    changed = lambda plan: sorted(o for o in paired if plan[o] != paired[o])
    cb, ca = changed(B), changed(A)
    baskets = packet["baskets"]
    pr = packet["primary"]
    receipt = {
        "simulation_only": True, "release_allowed": False, "lead_id": lead_id,
        "shipment_id": lead.get("shipment_id"), "available_on": D, "rule": RULE, "assumptions": list(ASSUMPTIONS),
        "primary": {"lead_id": PRIMARY_LEAD, "shipment_id": packet["leads"][PRIMARY_LEAD].get("shipment_id"),
                    "lot_id": pr["id"], "sku": pr["sku"], "quantity": pr["quantity"],
                    "available_on": pr["available_on"], "expires_on": pr["expires_on"], "hypothesis": True},
        "secondary": {"lead_id": lead_id, "shipment_id": lead.get("shipment_id"), "lot_id": sec["id"],
                      "sku": sec["sku"], "quantity": sec["quantity"], "available_on": D,
                      "expires_on": sec["expires_on"], "hypothesis": True},
        "packet_sha256": pin, "reference_sha256": before_sha, "after_sha256": _lines_sha256(after),
        "lot_totals_sha256": _json_sha256(sorted([l, q] for l, q in ta.items() if q)),
        "orders": len(A), "baskets": sum(baskets[o] for o in A),
        "new_orders": sorted(o for o in A if o not in paired),
        "prefix_orders": sum(1 for o in A if orders[o][0] < avail),
        "secondary_units": ta[sec["id"]], "primary_units": ta[packet["primary"]["id"]],
        "changed_before": len(cb), "changed_after": len(ca), "saved": len(cb) - len(ca),
        "gain": len(cb) - len(ca) > 0, "changed_before_ids": cb, "changed_after_ids": ca,
    }
    receipt["receipt_sha256"] = _json_sha256(receipt)
    return receipt


def build_receipt(packet, lead_id, before, after):
    try:
        return _build(packet, lead_id, before, after, PACKET_SHA256, REFERENCE_SHA256)
    except DockReceiptRefused:
        raise
    except (KeyError, TypeError, AttributeError, ValueError) as exc:
        raise DockReceiptRefused(f"malformed input: {type(exc).__name__}") from None


def verify_receipt(packet, lead_id, before, after, receipt):
    try:
        expected = build_receipt(packet, lead_id, before, after)
        return isinstance(receipt, dict) and _json_sha256(receipt) == _json_sha256(expected)
    except Exception:
        return False
