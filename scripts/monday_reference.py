"""Reference payload for the Monday panel (Claude, IS50). Development reference, not the served route.

Usage: python3 -m scripts.monday_reference SNAPSHOT.json DATASET_DIR OUT.json

Reads the SCO stock snapshot and the official contest CSVs (the same files the launcher loads into SCO) and
writes the figures the panel contract expects. Every figure passes rushproof.monday_oracle.check. Incoming
lots have no expiry in the data, so recovery assumes a stated shelf life at arrival and the sensitivity to
that shelf life is reported; the native route must read shipments from SCO instead of the CSVs.
"""
import csv, json, sys, collections
from pathlib import Path
from datetime import date, timedelta
from rushproof.baseline import allocate
from rushproof.monday_oracle import recompute, check
from rushproof.arrival_risk import ArrivalModel

if len(sys.argv) != 4:
    raise SystemExit("usage: python3 -m scripts.monday_reference SNAPSHOT.json DATASET_DIR OUT.json")
DS = Path(sys.argv[2])
snap = json.load(open(sys.argv[1]))
as_of = date.fromisoformat(snap["as_of"]); shelf = snap["min_shelf_life_days"]
d = lambda s: date.fromisoformat(s[:10])
names = {r["ID"]: r["Name"] for r in csv.DictReader(open(DS / "suppliers.csv"))}
ships = {r["ID"]: r for r in csv.DictReader(open(DS / "supplyShipments.csv"))}
lines = list(csv.DictReader(open(DS / "supplyShipmentLines.csv")))
model = ArrivalModel([{"supplier_id": r["SupplierId"], "eta": r["ETA"], "delivered_on": r["DeliveryDate"],
                       "committed_on": r["CommittedDeliveryDate"]} for r in ships.values()
                      if r["Status"] == "Delivered" and r["DestinationId"] == "LOC-WARE-001"])
open_lines = [l for l in lines if ships.get(l["ShipmentId"], {}).get("Status") == "Shipped"
              and ships[l["ShipmentId"]]["DestinationId"] == "LOC-WARE-001" and d(ships[l["ShipmentId"]]["ETA"]) >= as_of]

truth = recompute(snap)
served = {l["order_id"] for l in allocate(snap)}

def eligible_qty(sku, ship):
    return sum(l["quantity"] for l in snap["lots"] if l["sku"] == sku and d(l["available_on"]) <= ship
               and d(l["expires_on"]) > ship + timedelta(days=shelf))

# Groups by cause
blocked = [o for o in snap["orders"] if o["id"] not in served]
missing = {o["id"]: [s for s, q in o["demand"].items() if eligible_qty(s, d(o["ship_by"])) < q] for o in blocked}
groups = collections.Counter()
for o in blocked:
    m = missing[o["id"]]
    groups["competition" if not m else "one_part" if len(m) == 1 else "two_parts" if len(m) == 2 else "many_parts"] += 1

# Inbound recovery (upper bound): add open shipment lines as lots available at ETA + delay, expiry assumed valid
def with_inbound(delay):
    extra = [{"id": "in-" + l["ID"], "sku": l["ProductId"], "quantity": int(l["Quantity"]),
              "available_on": (d(ships[l["ShipmentId"]]["ETA"]) + timedelta(days=delay)).isoformat(),
              "expires_on": "2099-12-31"} for l in open_lines]
    s2 = dict(snap, lots=snap["lots"] + extra)
    return len({l["order_id"] for l in allocate(s2)})
def with_life(life, delay=0):
    extra = [{"id": "in-" + l["ID"], "sku": l["ProductId"], "quantity": int(l["Quantity"]),
              "available_on": (d(ships[l["ShipmentId"]]["ETA"]) + timedelta(days=delay)).isoformat(),
              "expires_on": (d(ships[l["ShipmentId"]]["ETA"]) + timedelta(days=life)).isoformat()} for l in open_lines]
    return len({x["order_id"] for x in allocate(dict(snap, lots=snap["lots"] + extra))})
from rushproof.group_oracle import protected_joint
def guarded(life, delay=0):
    extra = [{"id": "in-" + l["ID"], "sku": l["ProductId"], "quantity": int(l["Quantity"]),
              "available_on": (d(ships[l["ShipmentId"]]["ETA"]) + timedelta(days=delay)).isoformat(),
              "expires_on": (d(ships[l["ShipmentId"]]["ETA"]) + timedelta(days=life)).isoformat()} for l in open_lines]
    return len(protected_joint(snap, extra)[1])
# Protected: baskets complete today keep their units. The unconstrained count is a reference only.
shelf_life = [{"days": L, "baskets_on_time": guarded(L), "reference_baskets_on_time": with_life(L)}
              for L in (22, 30, 45, 60, 66, 75)]
# Smallest whole number of days at arrival that completes every basket in the simulation, tested day by day.
all_days = next((L for L in range(22, 121) if guarded(L) == len(snap["orders"])), None)
sensitivity = [{"delay_days": k, "baskets_on_time": guarded(60, k)} for k in range(0, 8)]
net = guarded(60)

# Inbound rows: shipments carrying a SKU some blocked basket is missing; ship_by = earliest such basket
short_by_sku = collections.defaultdict(list)
for o in blocked:
    for s in missing[o["id"]]:
        short_by_sku[s].append(d(o["ship_by"]))
rows = {}
for l in open_lines:
    sku = l["ProductId"]
    if sku not in short_by_sku: continue
    sh = ships[l["ShipmentId"]]
    tight = min(x for x in short_by_sku[sku] if x >= d(sh["ETA"]) - timedelta(days=30))
    v = model.assess({"shipment_id": l["ShipmentId"], "supplier_id": sh["SupplierId"], "eta": sh["ETA"]}, tight.isoformat())
    key = l["ShipmentId"]
    if key not in rows or v["p_on_time"] < rows[key]["p_on_time"]:
        rows[key] = {**v, "supplier_name": names.get(sh["SupplierId"], sh["SupplierId"]), "sku": sku,
                     "quantity": int(l["Quantity"]), "baskets_waiting": len(short_by_sku[sku])}
inbound = sorted(rows.values(), key=lambda r: (r["p_on_time"], r["eta"]))[:6]

# Critical part curves: single-SKU FEFO over orders by ship date (demand vs covered, cumulative)
def curve(sku):
    rem = {l["id"]: l["quantity"] for l in snap["lots"] if l["sku"] == sku}
    lots = sorted([l for l in snap["lots"] if l["sku"] == sku], key=lambda l: (l["expires_on"], l["id"]))
    dem = cov = 0; pts = collections.OrderedDict(); first = None
    for o in sorted(snap["orders"], key=lambda o: (o["ship_by"], o["id"])):
        need = o["demand"].get(sku, 0)
        if not need: continue
        ship = d(o["ship_by"]); got = 0
        for l in lots:
            if got == need: break
            if d(l["available_on"]) <= ship and d(l["expires_on"]) > ship + timedelta(days=shelf) and rem[l["id"]]:
                t = min(need - got, rem[l["id"]]); rem[l["id"]] -= t; got += t
        dem += need; cov += got
        if got < need and first is None: first = o["ship_by"]
        pts[o["ship_by"]] = (dem, cov)
    return {"sku": sku, "shortage_from": first,
            "demand_cum": [{"date": k, "units": v[0]} for k, v in pts.items()],
            "supply_cum": [{"date": k, "units": v[1]} for k, v in pts.items()]}

top_parts = [s for s, _ in collections.Counter(s for m in missing.values() for s in m).most_common(3)]
payload = {
    "as_of": snap["as_of"],
    "waterfall": {**truth["waterfall"], "recoverable_inbound": net - truth["waterfall"]["served_today"], "net_on_time": net},
    "groups": dict(groups),
    "first_week": sum(1 for o in snap["orders"] if o["ship_by"] <= (as_of + timedelta(days=7)).isoformat()),
    "critical_parts": [curve(s) for s in top_parts],
    "expiry_cliff": [{"last_ship_date": k, "units": v} for k, v in truth["expiry_cliff"].items()],
    "already_ineligible": sum(l["quantity"] for l in snap["lots"] if d(l["expires_on"]) <= as_of + timedelta(days=shelf)),
    "inbound": inbound,
    "sensitivity": sensitivity,
    "shelf_life_sensitivity": shelf_life,
    "assumed_life_days": 60,
    "min_life_all_baskets": all_days,
    "notes": {"inbound_expiry": "Remessas contadas com 60 dias de validade na chegada, hipótese a confirmar com o fornecedor."},
}
problems = check(payload, snap)
payload["oracle_problems"] = problems
json.dump(payload, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
print("problems:", problems)
print("waterfall", payload["waterfall"], "groups", payload["groups"], "first_week", payload["first_week"])
print("sensitivity", [s["baskets_on_time"] for s in sensitivity])
for c in payload["critical_parts"]: print(c["sku"], c["shortage_from"], c["demand_cum"][-1], c["supply_cum"][-1])
for r in inbound: print(r["shipment_id"][:8], r["supplier_name"], r["sku"], r["eta"], r["ship_by"], r["p_on_time"], r["eta_p50"], r["eta_p90"], r["baskets_waiting"])
