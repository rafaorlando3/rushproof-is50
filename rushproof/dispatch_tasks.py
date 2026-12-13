"""Grouped follow-up tasks for missing purchase units at a warehouse on a cut-off day (simulation only).

checked_tasks(client, warehouse, as_of, names) reads through dispatch_source._checked_snapshot, the only
verified path: the two known queries of dispatch_check.read_dispatch, its integrity checks and the comparison
of orders, legs and names with dispatch_source.PINS. No pin is accepted from the caller and no extra query is
made. The same recorded answers are projected again (dispatch_source.projections) and partitioned with
dispatch_balance.partition, so each missing unit sits in exactly one task:

  trace      one per Shipped shipment whose ETA day is before as_of: overdue in transit, follow it once
  watch      one per Shipped shipment whose ETA day is as_of or later: expected, watch at receiving
  reconcile  one per purchase order for units no shipment line accounts for: check the link, do not reorder

Task: {kind, shipment, eta, units, parts}. shipment and eta are None for reconcile. parts lists
{po, line, sku, leg, units}, leg None for reconcile. Received units and complete lines never appear.
The carrier is not inferred, nothing is added to stock, no promise changes and no shelf-life rule applies.
"""
from rushproof import dispatch_balance, dispatch_source

__all__ = ["checked_tasks"]
_ORDER = {"trace": 0, "watch": 1, "reconcile": 2}


def checked_tasks(client, warehouse, as_of, names):
    dispatch_balance.partition([], [], warehouse=warehouse, as_of=as_of)  # same argument rules, before any read
    recorder = dispatch_source._Recorder(client)
    dispatch_source._checked_snapshot(recorder, warehouse, as_of, names)  # raises unless the origin matches PINS
    sets = dispatch_source.projections(recorder.calls, warehouse, as_of)  # the answers just verified, no new read
    tasks, missing = {}, 0
    for row in dispatch_balance.partition(sets["orders"], sets["legs"], warehouse=warehouse, as_of=as_of):
        missing += row["ordered"] - row["received"]
        base = {"po": row["po"], "line": row["line"], "sku": row["sku"]}
        for leg in row["open_legs"]:
            task = tasks.setdefault((leg["action"], leg["shipment"]), {
                "kind": leg["action"], "shipment": leg["shipment"], "eta": leg["eta"], "units": 0, "parts": []})
            if task["eta"] != leg["eta"]:
                raise ValueError(f"shipment {leg['shipment']} has two ETAs")
            task["parts"].append({**base, "leg": leg["leg"], "units": leg["units"]})
        if row["unassigned"]:
            task = tasks.setdefault(("reconcile", row["po"]), {
                "kind": "reconcile", "shipment": None, "eta": None, "units": 0, "parts": []})
            task["parts"].append({**base, "leg": None, "units": row["unassigned"]})
    for task in tasks.values():
        task["parts"].sort(key=lambda p: (p["po"], p["line"], p["leg"] or ""))
        task["units"] = sum(p["units"] for p in task["parts"])
    shipments = [key[1] for key in tasks if key[0] != "reconcile"]
    if len(shipments) != len(set(shipments)) or sum(t["units"] for t in tasks.values()) != missing:
        raise ValueError("tasks do not cover each missing unit exactly once")
    return [tasks[key] for key in sorted(tasks, key=lambda k: (_ORDER[k[0]], tasks[k]["eta"] or "", k[1]))]
