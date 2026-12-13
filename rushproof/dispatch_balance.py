"""Balance of each purchase line at a warehouse on a cut-off day, split by shipment leg (simulation only).

partition(orders, legs, *, warehouse, as_of) takes the full normalized rows of
scripts.dispatch_reference.build_reference_rows or rushproof.dispatch_source.project_orders / project_legs,
already checked against their origin by the caller:

  orders: [line, po, supplier, warehouse, due, line_number, sku, units]
  legs:   [leg, shipment, po, line, sku, units, supplier, status, warehouse, eta, delivered_on]

For every purchase line it returns ordered = received + trace + watch + unassigned, in units:
  received    Delivered legs with a delivery day up to as_of.
  trace       Shipped legs whose ETA day is before as_of: overdue in transit, follow the shipment.
  watch       Shipped legs whose ETA day is as_of or later: expected, watch at receiving.
  unassigned  what no leg accounts for. It is not "not dispatched": the data only lacks a link.
A line split over several open legs lists each leg once in open_legs, so no unit is counted twice.
Nothing is added to stock, promised or scheduled, no shelf-life rule is applied to goods in transit and the
carrier is not inferred. Any duplicate, orphan, contradiction or malformed value raises ValueError with the
reason. Inputs are never modified and the result does not depend on their order.
"""
from __future__ import annotations

import re
from datetime import datetime

__all__ = ["partition"]

_DAY = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)
_STAMP = re.compile(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", re.ASCII)
_STATUS = {"Delivered", "Shipped"}


def _fail(message):
    raise ValueError(message)


def _id(value, what):
    if not isinstance(value, str) or not value.strip() or value != value.strip():
        _fail(f"{what} must be a non-empty identifier, got {value!r}")
    return value


def _units(value, what):
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        _fail(f"{what} must be a positive whole number, got {value!r}")
    return value


def _stamp(value, what, optional=False):
    """Canonical 'YYYY-MM-DD HH:MM:SS' or, when optional, None. Returns the day."""
    if value is None and optional:
        return None
    if not isinstance(value, str) or not _STAMP.fullmatch(value):
        _fail(f"{what} must be a canonical instant YYYY-MM-DD HH:MM:SS, got {value!r}")
    try:
        datetime.strptime(value, "%Y-%m-%d %H:%M:%S")
    except ValueError:
        _fail(f"{what} is not a calendar instant: {value!r}")
    return value[:10]


def _row(row, size, what):
    if not isinstance(row, (list, tuple)) or len(row) != size:
        _fail(f"{what} must be a row of {size} fields")
    return row


def partition(orders, legs, *, warehouse, as_of):
    if not isinstance(orders, (list, tuple)) or not isinstance(legs, (list, tuple)):
        _fail("expected complete purchase and shipment row lists")
    _id(warehouse, "warehouse")
    if not isinstance(as_of, str) or not _DAY.fullmatch(as_of):
        _fail(f"as_of must be YYYY-MM-DD, got {as_of!r}")
    _stamp(as_of + " 00:00:00", "as_of")

    lines, heads, numbers = {}, {}, {}
    for raw in orders:
        line, po, supplier, place, due, number, sku, units = _row(raw, 8, "purchase line")
        line = _id(line, "purchase line id")
        what = f"purchase line {line}"
        head = (_id(supplier, f"supplier of {what}"), _id(place, f"warehouse of {what}"), _stamp(due, f"due of {what}"))
        po, sku, units = _id(po, f"order of {what}"), _id(sku, f"sku of {what}"), _units(units, f"units of {what}")
        if line in lines:
            _fail(f"{what} appears twice")
        if head[1] != warehouse or head[2] > as_of:
            _fail(f"{what} is outside the scope: warehouse {head[1]}, due {head[2]}")
        purchase_header = (supplier, place, due)
        if heads.setdefault(po, purchase_header) != purchase_header:
            _fail(f"order {po} has contradictory supplier, warehouse or due date")
        key = (po, _units(number, f"line number of {what}"))
        if numbers.setdefault(key, line) != line:
            _fail(f"order {po} line number {number} is used by two lines")
        lines[line] = (po, sku, units)

    shipments, by_line, seen = {}, {}, set()
    for raw in legs:
        leg, shipment, po, line, sku, units, supplier, status, place, eta, delivered = _row(raw, 11, "shipment leg")
        leg = _id(leg, "shipment leg id")
        what = f"shipment leg {leg}"
        if leg in seen:
            _fail(f"{what} appears twice")
        seen.add(leg)
        shipment, po, line = _id(shipment, f"shipment of {what}"), _id(po, f"order of {what}"), _id(line, f"line of {what}")
        sku, units = _id(sku, f"sku of {what}"), _units(units, f"units of {what}")
        if line not in lines:
            _fail(f"{what} points to purchase line {line}, which is not in scope (orphan)")
        if lines[line][0] != po or lines[line][1] != sku:
            _fail(f"{what} disagrees with purchase line {line} on order or sku")
        if not isinstance(status, str) or status not in _STATUS:
            _fail(f"{what} has unknown status {status!r}")
        meta = (_id(supplier, f"supplier of {what}"), status, _id(place, f"destination of {what}"),
                _stamp(eta, f"ETA of {what}", optional=True), _stamp(delivered, f"delivery of {what}", optional=True))
        if meta[0] != heads[po][0] or meta[2] != warehouse:
            _fail(f"{what} has another supplier or destination than order {po}")
        if status == "Delivered" and (meta[4] is None or meta[4] > as_of):
            _fail(f"{what} is Delivered without a delivery date up to {as_of}")
        if status == "Shipped" and (meta[4] is not None or meta[3] is None):
            _fail(f"{what} is Shipped and must have an ETA and no delivery date")
        # Compare the full header instants even though the action is chosen by day.
        header = (supplier, status, place, eta, delivered)
        if shipments.setdefault(shipment, header) != header:
            _fail(f"shipment {shipment} carries contradictory metadata across its legs")
        by_line.setdefault(line, []).append((leg, shipment, units, meta))

    result = []
    for line in sorted(lines):
        po, sku, ordered = lines[line]
        received = trace = watch = 0
        open_legs = []
        for leg, shipment, units, (_, status, _, eta, _) in sorted(by_line.get(line, ())):
            if status == "Delivered":
                received += units
                continue
            if eta < as_of:
                action = "trace"
                trace += units
            else:
                action = "watch"
                watch += units
            open_legs.append({"leg": leg, "shipment": shipment, "eta": eta, "units": units, "action": action})
        unassigned = ordered - received - trace - watch
        if unassigned < 0:
            _fail(f"purchase line {line} has {ordered - unassigned} units on legs for {ordered} ordered")
        result.append({"po": po, "line": line, "sku": sku, "ordered": ordered, "received": received, "trace": trace,
                       "watch": watch, "unassigned": unassigned, "open_legs": open_legs})
    return result
