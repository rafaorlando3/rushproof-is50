"""Independent check of the lot rule example for basket dc6720f5.

The example claims two separate effects on the same order and stock:
* the shelf-life cutoff (Strict, more than 21 days, against Inclusive, at least 21) changes PART004 and PART007,
* the tie rule inside one expiry day (lot ID, as a date-only source orders it, against the CSV timestamp) changes
  PART006.
This module rebuilds the case from the contest CSV with its own FEFO and never imports the project allocator.
"""
import csv
from collections import defaultdict
from datetime import date
from hashlib import sha256
import json
import os
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
CONTRACT = ROOT / "operator" / "lot-rule.json"
CONTRACT_SHA256 = "378fca9c40789492e1d38dbcc22b0612d1b80142728f64e73f639ad079454eee"
# Scope of the registered SCO snapshot. The rebuilt snapshot must hash to the contract's snapshot_sha256.
AS_OF, THROUGH, WAREHOUSE, SHELF = date(2026, 12, 11), date(2027, 1, 31), "LOC-WARE-001", 21
CUTOFFS = {"strict": lambda days: days > SHELF, "inclusive": lambda days: days >= SHELF}
TIES = {"day": lambda lot: (lot["day"], lot["id"]), "instant": lambda lot: (lot["stamp"], lot["id"])}
DATASET = os.environ.get("IS50_DATASET")


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def read(dataset, name):
    with open(Path(dataset) / f"{name}.csv", encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def load_case(dataset):
    """Open orders shipping in scope, BOM-expanded, and positive whole-unit warehouse lots with their CSV stamps."""
    bom = defaultdict(lambda: defaultdict(int))
    for row in read(dataset, "BOM"):
        bom[row["ProductId"]][row["ItemId"]] += int(row["Quantity"])
    lines = defaultdict(list)
    for row in read(dataset, "salesOrderLines"):
        lines[row["OrderId"]].append(row)
    orders, header = [], {}
    for row in read(dataset, "salesOrders"):
        header[row["ID"]] = row
        ship = date.fromisoformat(row["CommittedShipDate"])
        if row["Status"] != "Open" or not AS_OF <= ship <= THROUGH:
            continue
        need = defaultdict(int)
        for line in lines[row["ID"]]:
            units = float(line["Quantity"])
            assert units > 0 and units == int(units), line["ID"]
            for part, per in bom[line["ProductId"]].items():
                need[part] += per * int(units)
        orders.append((ship, row["ID"], dict(sorted(need.items()))))
    lots, raw = [], {}
    for row in read(dataset, "productInventory"):
        raw[row["id"]] = row
        units = float(row["Quantity"] or 0)
        if row["LocationId"] != WAREHOUSE or not row["ProductId"] or units <= 0 or units != int(units):
            continue
        lots.append({"id": row["id"], "sku": row["ProductId"], "qty": int(units), "stamp": row["ExpirationDate"],
                     "day": date.fromisoformat(row["ExpirationDate"][:10])})
    return {"orders": sorted(orders), "lots": lots, "header": header, "raw": raw}


def snapshot_sha256(case):
    """Date-only snapshot in the registered layout: orders by (ship, id), lots by (expiry day, id)."""
    body = {
        "as_of": AS_OF.isoformat(), "risk_through": THROUGH.isoformat(), "min_shelf_life_days": SHELF,
        "orders": [{"id": oid, "ship_by": ship.isoformat(), "demand": need} for ship, oid, need in case["orders"]],
        "lots": [{"id": lot["id"], "sku": lot["sku"], "quantity": lot["qty"], "available_on": AS_OF.isoformat(),
                  "expires_on": lot["day"].isoformat()} for lot in sorted(case["lots"], key=TIES["day"])],
    }
    return sha256(canonical(body).encode()).hexdigest()


def run(case, cutoff, tie, *, stop_before=None):
    """Atomic FEFO by (ship, order id). Returns completed orders, their lot draws and the stock left."""
    eligible, order = CUTOFFS[cutoff], TIES[tie]
    left = {lot["id"]: lot["qty"] for lot in case["lots"]}
    by_sku = defaultdict(list)
    for lot in sorted(case["lots"], key=order):
        by_sku[lot["sku"]].append(lot)
    draws = {}
    for ship, oid, need in case["orders"]:
        if oid == stop_before:
            break
        taken, complete = [], True
        for sku, units in need.items():
            for lot in by_sku[sku]:
                if not units:
                    break
                if not eligible((lot["day"] - ship).days):
                    continue
                take = min(units, left[lot["id"]])
                if take:
                    left[lot["id"]] -= take
                    taken.append((sku, lot["id"], take))
                    units -= take
            if units:
                complete = False
                break
        if complete:
            draws[oid] = taken
        else:
            for _, lot_id, take in taken:
                left[lot_id] += take
    return draws, left


def picks(draws, oid):
    chosen = defaultdict(list)
    for sku, lot_id, _ in draws[oid]:
        chosen[sku].append(lot_id)
    return dict(chosen)


def problems(doc, case):
    """Everything in the document that the CSV does not support. Empty means confirmed."""
    found = []
    header = case["header"].get(doc["order"])
    if header is None or header["Status"] != "Open" or header["CommittedShipDate"] != doc["ship"]:
        return ["order or ship date differs from salesOrders.csv"]
    if snapshot_sha256(case) != doc["snapshot_sha256"]:
        found.append("snapshot fingerprint differs from the CSV rebuild")
    lots = {lot["id"]: lot for lot in case["lots"]}
    listed = [(row["sku"], side, row[side]) for row in doc["cutoff"] for side in ("strict", "inclusive")]
    listed += [(doc["tie"]["sku"], side, doc["tie"][side]) for side in ("day", "instant")]
    for sku, side, entry in listed:
        lot = lots.get(entry["id"])
        if lot is None or lot["sku"] != sku or lot["stamp"] != entry["expires"]:
            found.append(f"{sku} {side} lot is not a positive {sku} warehouse lot with that CSV expiry")
    if found:
        return found
    runs = {(c, t): run(case, c, t)[0] for c in CUTOFFS for t in TIES}
    if any(doc["order"] not in draws for draws in runs.values()):
        return ["order is not complete under every rule"]
    chosen = {key: picks(draws, doc["order"]) for key, draws in runs.items()}
    for row in doc["cutoff"]:
        for cutoff in CUTOFFS:
            if chosen[cutoff, "day"].get(row["sku"]) != [row[cutoff]["id"]]:
                found.append(f"{row['sku']} {cutoff} pick differs")
    tie = doc["tie"]
    for name in TIES:
        if chosen["strict", name].get(tie["sku"]) != [tie[name]["id"]]:
            found.append(f"{tie['sku']} {name} pick differs")
    return found


class LotRuleContractTests(unittest.TestCase):
    def setUp(self):
        self.raw = CONTRACT.read_bytes()
        self.doc = json.loads(self.raw)

    def test_displayed_reservations_match_the_receiving_plan(self):
        from scripts.serve_triage import LOT_RULE_HORIZON
        horizon = json.loads((ROOT / "operator" / "receiving-horizon.json").read_bytes())
        digest = horizon.pop("evidence_sha256")
        self.assertEqual(sha256(canonical(horizon).encode()).hexdigest(), digest)
        self.assertEqual(digest, LOT_RULE_HORIZON)
        self.assertEqual((horizon["total_orders"], horizon["protected_orders"],
                          horizon["verified_stock_orders"]), (389, 96, 96))

    def test_contract_is_the_pinned_canonical_document(self):
        self.assertEqual(sha256(self.raw).hexdigest(), CONTRACT_SHA256)
        self.assertEqual((canonical(self.doc) + "\n").encode(), self.raw)
        self.assertEqual(set(self.doc), {"cutoff", "order", "ship", "simulation", "snapshot_sha256", "tie"})
        self.assertIs(self.doc["simulation"], True)
        horizon = json.loads((ROOT / "operator" / "receiving-horizon.json").read_bytes())
        self.assertEqual(self.doc["snapshot_sha256"], horizon["snapshot_sha256"])
        self.assertEqual([row["sku"] for row in self.doc["cutoff"]], ["PART004", "PART007"])

    def test_documented_contrasts_are_internally_consistent(self):
        ship = date.fromisoformat(self.doc["ship"])
        days = lambda entry: (date.fromisoformat(entry["expires"][:10]) - ship).days
        for row in self.doc["cutoff"]:
            self.assertEqual(days(row["inclusive"]), SHELF, row["sku"])   # only the inclusive rule accepts it
            self.assertGreater(days(row["strict"]), SHELF, row["sku"])
        tie = self.doc["tie"]
        self.assertEqual(tie["day"]["expires"][:10], tie["instant"]["expires"][:10])  # same day: date-only sources tie
        self.assertLess(tie["instant"]["expires"], tie["day"]["expires"])
        self.assertLess(tie["day"]["id"], tie["instant"]["id"])
        self.assertGreater(days(tie["day"]), SHELF)       # the tie is shown under Strict, not mixed with the cutoff


@unittest.skipUnless(DATASET, "Needs the pinned contest CSVs in IS50_DATASET")
class LotRuleFromContestDataTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc = json.loads(CONTRACT.read_bytes())
        cls.case = load_case(DATASET)
        cls.order = cls.doc["order"]
        cls.runs = {(c, t): run(cls.case, c, t) for c in CUTOFFS for t in TIES}

    def test_csv_rebuilds_the_registered_snapshot(self):
        self.assertEqual((len(self.case["orders"]), len(self.case["lots"])), (389, 119))
        self.assertEqual(snapshot_sha256(self.case), self.doc["snapshot_sha256"])

    def test_every_claim_is_confirmed_by_the_csv(self):
        self.assertEqual(problems(self.doc, self.case), [])
        need = dict((oid, demand) for _, oid, demand in self.case["orders"])[self.order]
        self.assertGreater(len(need), 3)    # the example shows three of the basket's components, not all of them
        for sku in ("PART004", "PART006", "PART007"):
            self.assertIn(sku, need)

    def test_cutoff_and_tie_change_different_components(self):
        chosen = {key: picks(draws, self.order) for key, (draws, _) in self.runs.items()}
        base = chosen["strict", "day"]
        changed = lambda key: sorted(sku for sku in base if chosen[key][sku] != base[sku])
        self.assertEqual(changed(("inclusive", "day")), ["PART004", "PART007"])
        self.assertEqual(changed(("strict", "instant")), ["PART006"])
        self.assertEqual(changed(("inclusive", "instant")), ["PART004", "PART006", "PART007"])
        both = {**base, **{s: chosen["inclusive", "day"][s] for s in ("PART004", "PART007")},
                "PART006": chosen["strict", "instant"]["PART006"]}
        self.assertEqual(chosen["inclusive", "instant"], both)    # no interaction for this basket

    def test_tie_never_changes_coverage_but_the_cutoff_can(self):
        complete = {key: set(draws) for key, (draws, _) in self.runs.items()}
        for cutoff in CUTOFFS:
            self.assertEqual(complete[cutoff, "day"], complete[cutoff, "instant"])
        # This basket is complete either way, yet the horizon is not: "no gain" holds for the basket only.
        self.assertEqual((len(complete["strict", "day"]), len(complete["inclusive", "day"])), (95, 100))
        self.assertLessEqual(complete["strict", "day"], complete["inclusive", "day"])

    def test_prior_orders_consume_stock_without_exhausting_the_shown_lots(self):
        need = dict((oid, demand) for _, oid, demand in self.case["orders"])[self.order]
        shown = {("strict", "day"): {r["sku"]: r["strict"]["id"] for r in self.doc["cutoff"]},
                 ("inclusive", "day"): {r["sku"]: r["inclusive"]["id"] for r in self.doc["cutoff"]},
                 ("strict", "instant"): {"PART006": self.doc["tie"]["instant"]["id"]}}
        for (cutoff, tie), lots in shown.items():
            _, left = run(self.case, cutoff, tie, stop_before=self.order)
            for sku, lot_id in lots.items():
                self.assertGreaterEqual(left[lot_id], need[sku], (cutoff, tie, sku))
        # Earlier orders do matter elsewhere in the same basket: PART001 is split over two lots.
        self.assertEqual(len(picks(self.runs["strict", "day"][0], self.order)["PART001"]), 2)

    def test_altered_claims_are_refused(self):
        def changed(edit):
            doc = json.loads(CONTRACT.read_bytes())
            edit(doc)
            return problems(doc, self.case)
        swap = lambda row: row.update(strict=row["inclusive"], inclusive=row["strict"])
        for label, edit in {
            "cutoff sides swapped": lambda d: swap(d["cutoff"][0]),
            "tie sides swapped": lambda d: d["tie"].update(day=d["tie"]["instant"], instant=d["tie"]["day"]),
            "expiry minute": lambda d: d["tie"]["instant"].update(expires="2027-01-10 12:47:00"),
            "other lot": lambda d: d["cutoff"][1]["strict"].update(id=d["cutoff"][0]["strict"]["id"]),
            "other order": lambda d: d.update(order=self.case["orders"][0][1]),
            "other day": lambda d: d.update(ship="2026-12-12"),
            "other snapshot": lambda d: d.update(snapshot_sha256="0" * 64),
        }.items():
            with self.subTest(label):
                self.assertTrue(changed(edit))


# Reservations: the same FEFO, with each ship day ordered by PART001 demand before the order ID. Hashes pinned from the
# reviewed reference (policies[].fixed_lot_lines_sha256), so the test needs no private path.
RESERVATION_SHA256 = {
    "strict": "a917d7b28334649ab318c7b5e1c696ded895ae4ae5c2b0776d11a627bdc11fc1",
    "inclusive": "93e03df58231d9e6ac07bf08e53e8a1d9de2aa2219c76e1ca014c72d2f31cfa5",
}


def reservation_queue(case, keep=None):
    """Same case and FEFO, another processing order. `keep` limits the queue to fixed order IDs."""
    orders = [o for o in case["orders"] if keep is None or o[1] in keep]
    return {**case, "orders": sorted(orders, key=lambda o: (o[0], o[2].get("PART001", 0), o[1]))}


def lines_sha256(draws):
    lines = [{"order_id": oid, "lot_id": lot_id, "quantity": take} for oid, taken in draws.items()
             for _, lot_id, take in taken]
    return sha256(canonical(lines).encode()).hexdigest()


@unittest.skipUnless(DATASET, "Needs the pinned contest CSVs in IS50_DATASET")
class ReservationQueueTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc = json.loads(CONTRACT.read_bytes())
        cls.case = load_case(DATASET)
        cls.order = cls.doc["order"]
        cls.strict, _ = run(reservation_queue(cls.case), "strict", "day")
        cls.reserved = set(cls.strict)
        cls.inclusive, _ = run(reservation_queue(cls.case, cls.reserved), "inclusive", "day")

    def test_strict_queue_trade_is_one_for_two_on_the_same_day(self):
        shipped = {oid: ship for ship, oid, _ in self.case["orders"]}
        self.assertEqual(len(shipped), 389)
        self.assertEqual(len({oid[:8] for oid in shipped}), len(shipped))
        example = set(run(self.case, "strict", "day")[0])
        self.assertEqual(len(example), 95)
        out, incoming = example - self.reserved, self.reserved - example
        self.assertEqual({k[:8] for k in out}, {"2d98041d"})
        self.assertEqual({k[:8] for k in incoming}, {"4ffd0ee1", "b27fa38f"})
        self.assertEqual({shipped[k] for k in out | incoming}, {date(2026, 12, 17)})

    def test_reservation_lines_match_the_pinned_hashes(self):
        self.assertEqual(len(self.reserved), 96)
        self.assertEqual(lines_sha256(self.strict), RESERVATION_SHA256["strict"])
        # Inclusive reallocates the same 96 orders, it does not reopen the queue.
        self.assertEqual(set(self.inclusive), self.reserved)
        self.assertEqual(lines_sha256(self.inclusive), RESERVATION_SHA256["inclusive"])

    def test_example_basket_is_reserved_with_the_same_three_lots_but_not_the_same_part001(self):
        self.assertIn(self.order, self.reserved)
        for cutoff, reserved in (("strict", self.strict), ("inclusive", self.inclusive)):
            example = picks(run(self.case, cutoff, "day")[0], self.order)
            mine = picks(reserved, self.order)
            shown = {row["sku"]: [row[cutoff]["id"]] for row in self.doc["cutoff"]}
            shown[self.doc["tie"]["sku"]] = [self.doc["tie"]["day"]["id"]]
            for sku, lots in shown.items():
                self.assertEqual(mine[sku], lots, (cutoff, sku))
            # The example's queue splits PART001 over two lots; the reservation draws both units from the first.
            self.assertEqual(len(example["PART001"]), 2, cutoff)
            self.assertEqual(mine["PART001"], example["PART001"][:1], cutoff)
            self.assertEqual(sorted(s for s in mine if mine[s] != example[s]), ["PART001"], cutoff)


if __name__ == "__main__":
    unittest.main()
