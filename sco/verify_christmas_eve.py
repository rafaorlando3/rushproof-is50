"""Optional, disposable Compose proof. Run only in the contest container."""
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from scripts.private_lot import require_isolation, COMPOSE_CONTAINER
from sco.christmas_eve import scenario

IRIS = Path(__file__).resolve().parent / "iris"
CHECKS = """
set sc=$system.OBJ.Load("/opt/rushproof/sco/iris/RushProof.ExpiryDecision.cls","ck")
if $system.Status.IsError(sc) { write "LOAD_FAILED",! halt }
write ##class(RushProof.ExpiryDecision).SelfTest(),!
write ##class(RushProof.ExpiryDecision).CompareAll("2026-12-11"),!
write ##class(RushProof.ExpiryDecision).CompareAll("2026-12-11","2026-12-22"),!
halt
"""


def ensure(condition, reason):
    if not condition:
        raise ValueError(reason)


def session(commands):
    result = subprocess.run(["iris", "session", "IRIS", "-U", "SC"], input=commands,
                            capture_output=True, text=True, check=True, timeout=90)
    ensure(not result.stderr.strip(), "IRIS session reported a diagnostic")
    text = result.stdout
    ensure(not re.search(r"ERROR|LOAD_FAILED|FIXTURE_BUSY|<[A-Z]", text), "IRIS command failed")
    return text


def verify(plan, checks, fixture):
    ensure(plan["oracle"]["candidate_matches"] is True and plan["oracle"]["complete_orders"] == 2
           and plan["candidate"]["complete_orders"] == plan["baseline"]["complete_orders"] == 2
           and plan["comparison"]["additional_complete_orders"] == 0, "planner or oracle mismatch")
    tests = [json.loads(line) for line in checks.splitlines() if line.startswith("{")]
    ensure(len(tests) == 3 and tests[0] == {"cases":10,"passed":10,"failed":[]}, "self-test failed")
    for item, ship in zip(tests[1:], ("", "2026-12-22")):
        ensure(item == {"as_of":"2026-12-11","ship_by":ship,"pairs":16,"mismatches":[]},
               "inventory comparison failed or contest snapshot changed")
    ensure(re.findall(r"^(?:COUNT|INSERT)=.*$", fixture, re.M) ==
           ["COUNT=0"] + ["INSERT=0"] * 6 + ["COUNT=6", "COUNT=0"], "row counts or rollback failed")
    results = [json.loads(line) for line in fixture.splitlines() if line.startswith("{")]
    ensure(len(results) == 2, "missing native decisions")
    for entry, day, lot, expiry in zip(results, ("23", "24"), ("star-plus-22","star-long"), ("14","20")):
        ensure(entry["match"] is True and entry["differences"] == [], "native and embedded differ")
        for method in ("native", "embedded"):
            row = entry[method]
            ensure(row["lot_id"] == lot and row["expires_on"] == "2027-01-"+expiry
                   and row["ship_by"] == "2026-12-"+day and row["as_of"] == "2026-12-20"
                   and row["status"] == "eligible" and row["warehouse"] == "WH-XMAS"
                   and row["sku"] == "star", "wrong date, lot or inventory")
    ensure("star-plus-22" in results[1]["embedded"]["evidence"]["boundary_excluded"],
           "missing exclusion on day 21")


def main():
    try:
        require_isolation(None, COMPOSE_CONTAINER)
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "eve.json"
            path.write_text(json.dumps(scenario()), encoding="utf-8")
            plan = json.loads(subprocess.check_output([sys.executable, "-m", "rushproof", str(path)],
                                                      text=True, timeout=25))
        checks = session(CHECKS)
        fixture = session((IRIS / "christmas-eve.os").read_text(encoding="utf-8"))
        verify(plan, checks, fixture)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        print("RESULT FAIL:", exc, file=sys.stderr)
        return 1
    print("Synthetic orders: FEFO 2, candidate 2, oracle 2. Embedded Python 10/10. SCO pairs 16 + 16.")
    print("Dec 23: star-plus-22. Dec 24: 21 days left, use star-long. WH-XMAS rows 0 -> 6 -> 0.")
    print("RESULT PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
