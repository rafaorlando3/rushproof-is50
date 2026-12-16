"""B4 parity test. Runs the exact DecideJson body of RushProof.ExpiryDecision offline. Stdlib only.

Synthetic data only. Before the class exists this module fails (missing file), which is the RED step.
"""
import json
import random
import textwrap
import unittest
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLS = ROOT / "sco" / "iris" / "RushProof.ExpiryDecision.cls"
METHOD_HEADER = "ClassMethod DecideJson(payload As %String) As %String [ Language = python ]"
XDATA_HEADER = "XData SampleCases [ MimeType = application/json ]"
MISSING = object()


def block_after(lines, header):
    start = lines.index(header)
    if lines[start + 1] != "{":
        raise AssertionError(header + " must be followed by a line holding only an opening brace")
    end = lines.index("}", start + 2)
    return "\n".join(lines[start + 2:end])


def load_class():
    text = CLS.read_text(encoding="utf-8")
    lines = text.splitlines()
    body = textwrap.dedent(block_after(lines, METHOD_HEADER))
    source = "def DecideJson(payload):\n" + textwrap.indent(body, "    ") + "\n"
    namespace = {}
    exec(compile(source, str(CLS), "exec"), namespace)
    cases = json.loads(block_after(lines, XDATA_HEADER))
    return text, body, namespace["DecideJson"], cases


TEXT, BODY, DECIDE_JSON, CASES = load_class()


def decide(request):
    return json.loads(DECIDE_JSON(json.dumps(request)))


def get_path(obj, dotted):
    for part in dotted.split("."):
        if not isinstance(obj, dict) or part not in obj:
            return MISSING
        obj = obj[part]
    return obj


def reference(request):
    """Independent oracle: ISO strings compared as text, min() instead of sort."""
    ship_by = request.get("ship_by") or request["as_of"]
    cutoff = (date.fromisoformat(ship_by) + timedelta(days=21)).isoformat()
    candidates = []
    for lot in request["lots"]:
        if lot["sku"] != request["sku"] or lot["warehouse"] != request["warehouse"]:
            continue
        if lot["quantity"] <= 0:
            continue
        if lot["available_on"] is not None and lot["available_on"] > request["as_of"]:
            continue
        if lot["expires_on"] is None or lot["expires_on"] <= cutoff:
            continue
        candidates.append((lot["expires_on"], lot["lot_id"].upper(), lot["lot_id"], lot["quantity"]))
    if not candidates:
        return {"status": "no_eligible_lot", "lot_id": None, "expires_on": None,
                "quantity": None, "cutoff_exclusive": cutoff}
    expires_on, _, lot_id, quantity = min(candidates)
    return {"status": "eligible", "lot_id": lot_id, "expires_on": expires_on,
            "quantity": quantity, "cutoff_exclusive": cutoff}


def operator_accepts(result, request):
    """Port of validLiveLot in the operator page: ship_by == as_of, cutoff = as_of + 21, strict expiry."""
    if any(result.get(key) != request[key] for key in ("sku", "warehouse", "as_of")):
        return False
    if result.get("ship_by") != result.get("as_of"):
        return False
    if result.get("cutoff_exclusive") != (date.fromisoformat(result["as_of"]) + timedelta(days=21)).isoformat():
        return False
    if result["status"] == "no_eligible_lot":
        return result["lot_id"] is None and result["expires_on"] is None and result["quantity"] is None
    quantity = result["quantity"]
    return (result["status"] == "eligible" and isinstance(result["lot_id"], str) and result["lot_id"].strip() != ""
            and result["expires_on"] > result["cutoff_exclusive"]
            and isinstance(quantity, int) and not isinstance(quantity, bool) and 0 < quantity <= 2 ** 53 - 1)


def random_request(rng, index):
    as_of = date(2026, 12, 11) + timedelta(days=rng.randint(0, 8))
    ship_by = None if rng.random() < 0.5 else as_of + timedelta(days=rng.randint(0, 12))
    cutoff = (ship_by or as_of) + timedelta(days=21)
    lots = []
    for n in range(rng.randint(0, 7)):
        lots.append({
            "lot_id": rng.choice(["lot", "LOT", "Lot"]) + "-" + rng.choice("abc") + str(index) + "-" + str(n),
            "sku": "PART001" if rng.random() < 0.85 else "PART002",
            "warehouse": "WH-1" if rng.random() < 0.9 else "WH-2",
            "quantity": rng.choice([-1, 0, 1, 4, 117]),
            "available_on": None if rng.random() < 0.15 else (as_of + timedelta(days=rng.randint(-5, 2))).isoformat(),
            "expires_on": None if rng.random() < 0.05 else (cutoff + timedelta(days=rng.randint(-3, 3))).isoformat(),
        })
    request = {"sku": "PART001", "warehouse": "WH-1", "as_of": as_of.isoformat(), "lots": lots}
    if ship_by is not None:
        request["ship_by"] = ship_by.isoformat()
    return request


def base_request(**overrides):
    request = {"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11", "lots": []}
    request.update(overrides)
    return request


def lot(lot_id, expires_on, quantity=5, available_on="2026-12-01", sku="PART001", warehouse="WH-1"):
    return {"lot_id": lot_id, "sku": sku, "warehouse": warehouse, "quantity": quantity,
            "available_on": available_on, "expires_on": expires_on}


class EmbeddedExpiryParity(unittest.TestCase):
    def test_sample_cases_give_the_same_answer_inside_and_outside_iris(self):
        self.assertGreaterEqual(len(CASES), 10)
        self.assertEqual(len({case["name"] for case in CASES}), len(CASES))
        for case in CASES:
            got = decide(case["input"])
            for path, want in case["expect"].items():
                self.assertEqual(get_path(got, path), want, case["name"] + ":" + path)

    def test_parity_with_independent_reference_on_600_synthetic_requests(self):
        rng = random.Random(5012)
        for index in range(600):
            request = random_request(rng, index)
            got = decide(request)
            want = reference(request)
            for key, value in want.items():
                self.assertEqual(got[key], value, str(index) + ":" + key)

    def test_default_ship_by_output_satisfies_the_operator_contract(self):
        rng = random.Random(1840)
        checked = 0
        for index in range(400):
            request = random_request(rng, index)
            request.pop("ship_by", None)
            result = decide(request)
            self.assertTrue(operator_accepts(result, request), str(index))
            checked += 1
        self.assertEqual(checked, 400)

    def test_strict_cutoff_day_by_day(self):
        cutoff = date(2027, 1, 1)
        for offset in range(-2, 3):
            expires_on = (cutoff + timedelta(days=offset)).isoformat()
            result = decide(base_request(lots=[lot("L-ONE", expires_on)]))
            self.assertEqual(result["status"], "eligible" if offset >= 1 else "no_eligible_lot", expires_on)
            self.assertEqual(result["evidence"]["boundary_excluded"], ["L-ONE"] if offset == 0 else [])

    def test_invalid_requests_keep_the_native_error_texts(self):
        cases = [
            (base_request(sku=""), "sku and warehouse are required"),
            (base_request(sku="X" * 81), "sku and warehouse are required"),
            ({"sku": "PART001", "as_of": "2026-12-11", "lots": []}, "sku and warehouse are required"),
            (base_request(as_of="2026-12-1"), "as_of and ship_by must be ISO dates"),
            (base_request(as_of="20261211"), "as_of and ship_by must be ISO dates"),
            (base_request(ship_by="2026-02-30"), "as_of and ship_by must be ISO dates"),
            (base_request(ship_by="2026-12-10"), "ship_by must be on or after as_of"),
            (base_request(ship_by="9999-12-25"), "ship_by is out of range"),
            ({"sku": "PART001", "warehouse": "WH-1", "as_of": "2026-12-11"}, "lots must be a list"),
        ]
        for request, error in cases:
            result = decide(request)
            self.assertEqual((result["status"], result["error"]), ("invalid_request", error), json.dumps(request))
        for payload in ("not json", "[]"):
            result = json.loads(DECIDE_JSON(payload))
            self.assertEqual(result["error"], "payload must be a JSON object")

    def test_malformed_lot_records_are_counted_and_never_chosen(self):
        lots = [
            "not a lot",
            lot(" ", "2027-01-10"),
            lot("L-BOOL", "2027-01-10", quantity=True),
            lot("L-TEXT", "2027-01-10", quantity="5"),
            lot("L-DAY", "2027-02-30"),
            lot("L-AVAIL", "2027-01-10", available_on="2026-12-1"),
        ]
        result = decide(base_request(lots=lots))
        self.assertEqual(result["status"], "no_eligible_lot")
        self.assertEqual(result["evidence"]["rejected"]["invalid_record"], 6)
        payload = json.dumps(base_request(lots=[lot("L-NAN", "2027-01-10")])).replace('"quantity": 5', '"quantity": NaN')
        nan_result = json.loads(DECIDE_JSON(payload))
        self.assertEqual(nan_result["evidence"]["rejected"]["invalid_record"], 1)

    def test_case_insensitive_tie_mimics_sql_upper_collation(self):
        # Assumption to confirm in the isolated container: uid ORDER BY uses SQLUPPER collation.
        result = decide(base_request(lots=[lot("Lot-b", "2027-01-05"), lot("lot-a", "2027-01-05")]))
        self.assertEqual(result["lot_id"], "lot-a")

    def test_output_is_canonical_json(self):
        raw = DECIDE_JSON(json.dumps(CASES[0]["input"]))
        self.assertEqual(raw, json.dumps(json.loads(raw), sort_keys=True, separators=(",", ":")))

    def test_core_is_pure_and_the_native_route_is_untouched(self):
        self.assertNotIn("import iris", BODY)
        self.assertIn("Class RushProof.ExpiryDecision Extends %RegisteredObject", TEXT)
        self.assertNotIn("%CSP.REST", TEXT)
        self.assertNotIn("UrlMap", TEXT)
        for method in ("DecideFromInventory", "CompareWithNative", "CompareAll", "SelfTest"):
            self.assertIn("ClassMethod " + method + "(", TEXT)


if __name__ == "__main__":
    unittest.main()
