"""Create a regional weather issue and reconcile its native Business KPI in reviewer SCO."""

from collections import Counter
from contextlib import contextmanager
import csv
from datetime import timedelta
from hashlib import sha256
import json
import re
import secrets
import subprocess

from sco.terminal import TerminalConfig, TerminalSQLClient
from scripts.humidity_weather import MINIMUM_DURATION, NORMAL, analyze, timestamp
from scripts.native_supplier_kpi import IRIS, request as request_kpi, temporary_analytics_user
from scripts.private_lot import container_command, copy_source, iris_session, require_isolation


WAREHOUSE = "LOC-WARE-001"
STATION = "https://api.weather.gov/stations/KMDT"
PREFIX = "IS50-HUMIDITY-"
DATA_API = "http://127.0.0.1:52773/api/SC/scdata/v1"
ISSUE_FIELDS = ("uid", "description", "triggerType", "status", "impactedObjectType", "impactedObjectId")


def regional_issue(weather):
    window = weather.get("qualified_window_utc")
    if not (weather.get("advisory") is True and weather.get("scope") == "regional_outdoor"
            and weather.get("operational_effect") == "none" and weather.get("source") == STATION
            and weather.get("location_uid") == WAREHOUSE and isinstance(window, list)
            and len(window) == 2 and all(isinstance(value, str) for value in window)):
        raise ValueError("Expected verified regional weather evidence for the reviewer warehouse")
    start, end = map(timestamp, window)
    if end - start < timedelta(hours=1) or end > timestamp(weather.get("as_of_utc")):
        raise ValueError("The qualifying humidity window is outside the replay time")
    identity = sha256(json.dumps([WAREHOUSE, STATION, *window]).encode()).hexdigest()[:22]
    return {
        "uid": PREFIX + identity,
        "description": "Historical regional NWS KMDT humidity advisory. Check the warehouse sensor. Stock is unchanged.",
        "triggerType": "API", "status": "open", "impactedObjectType": "Location",
        "impactedObjectId": WAREHOUSE,
    }


@contextmanager
def temporary_issue_writer(docker, container):
    suffix = secrets.token_hex(8)
    user, role, secret = "ISFiftyWeather" + suffix, "ISFiftyWeatherRole" + suffix, "Q!1" + secrets.token_hex(24)
    create = f'''
set sc=##class(Security.Roles).Create("{role}","Transient reviewer weather issue","%DB_SC:RW,SC_Data_API:RW","") if $SYSTEM.Status.IsError(sc) halt
set sc=##class(Security.Users).Create("{user}","{role}","{secret}","Transient reviewer weather issue","SC","","",0,1) if $SYSTEM.Status.IsError(sc) halt
write "IS50_WEATHER_WRITER_READY",!
halt
'''
    remove = f'''
if ##class(Security.Users).Exists("{user}") {{ set sc=##class(Security.Users).Delete("{user}") if $SYSTEM.Status.IsError(sc) halt }}
if ##class(Security.Roles).Exists("{role}") {{ set sc=##class(Security.Roles).Delete("{role}") if $SYSTEM.Status.IsError(sc) halt }}
write "IS50_WEATHER_WRITER_REMOVED",!
halt
'''
    try:
        iris_session(docker, container, "%SYS", create, ("IS50_WEATHER_WRITER_READY",))
        yield user, secret
    finally:
        iris_session(docker, container, "%SYS", remove, ("IS50_WEATHER_WRITER_REMOVED",))


def post_data(docker, container, credentials, path, data):
    user, secret = credentials
    body = json.dumps(data, separators=(",", ":"))
    settings = (f'url = "{DATA_API}{path}"\nuser = "{user}:{secret}"\n'
                + 'header = "Content-Type: application/json"\ndata-binary = ' + json.dumps(body) + "\n")
    result = subprocess.run(
        container_command(docker, container, "curl", "-sS", "--max-time", "10",
                          "--write-out", "\n%{http_code}", "--config", "-"),
        input=settings, capture_output=True, text=True, timeout=15, check=True,
    )
    response, code = result.stdout.rsplit("\n", 1)
    return int(code), json.loads(response) if response else None


def exact_count(value):
    if type(value) is not int or value < 0:
        raise ValueError("Native humidity KPI requires exact non-negative counts")
    return value


def reconcile_kpi(name, overall, expanded, expected):
    if (overall["kpiName"], expanded["kpiName"], expanded["expandDimension"]) != (name, name, "warehouse"):
        raise ValueError("Native humidity KPI identity or dimension differs")
    totals = overall["values"]
    if len(totals) != 1 or totals[0]["label"] != "kpi":
        raise ValueError("Expected one native humidity KPI total")
    observed = {}
    for row in expanded["values"]:
        warehouse = row["label"]
        if warehouse in observed:
            raise ValueError("Repeated warehouse in the native humidity KPI")
        observed[warehouse] = exact_count(row["value"])
    total = exact_count(totals[0]["value"])
    if observed != expected or total != sum(expected.values()):
        raise ValueError("Native humidity KPI and direct issue counts differ")
    return total, observed


def verify_kpi(docker, container, client):
    cube = IRIS / "RushProof.HumidityIssueCube.cls"
    copy_source(docker, container, cube, f"/tmp/{cube.name}", 20)
    installer = (IRIS / "install-humidity-kpi.os").read_text(encoding="utf-8")
    iris_session(docker, container, "SC", installer + "\nhalt\n", ("IS50_HUMIDITY_CUBE_READY",))
    definition = json.loads((IRIS / "humidity-kpi.json").read_text(encoding="utf-8"))
    name = definition["name"]
    with temporary_analytics_user(docker, container) as credentials:
        path = "/definitions/" + name
        status, saved = request_kpi(docker, container, credentials, path)
        if status == 404:
            status, _ = request_kpi(docker, container, credentials, "/definitions", data=definition)
            if status not in (200, 201):
                raise ValueError(f"Native humidity KPI registration returned HTTP {status}")
            status, saved = request_kpi(docker, container, credentials, path)
        if status != 200 or saved != definition:
            raise ValueError("Could not verify the native humidity KPI definition")
        overall_status, overall = request_kpi(docker, container, credentials, "/values/" + name)
        expanded_status, expanded = request_kpi(docker, container, credentials, "/values/" + name,
                                                query={"expandDimension": "warehouse"})
    if overall_status != 200 or expanded_status != 200:
        raise ValueError("Could not read the native humidity KPI values")
    rows = client.query("SELECT uid, status, impactedObjectType, impactedObjectId FROM SC_Data.Issue")
    normalized = [{key.casefold(): value for key, value in row.items()} for row in rows]
    expected = Counter(row["impactedobjectid"] for row in normalized
                       if isinstance(row.get("uid"), str) and row["uid"].startswith(PREFIX)
                       and row.get("status") == "open" and row.get("impactedobjecttype") == "Location")
    total, warehouses = reconcile_kpi(name, overall, expanded, expected)
    return {"name": name, "cube": definition["deepseeKpiSpec"]["cube"], "total": total,
            "by_warehouse": warehouses, "verified": True}


def install_and_reconcile(docker, context, container, weather, locations_csv):
    issue = regional_issue(weather)
    require_isolation(docker, container)
    if docker is not None:
        owner = subprocess.check_output(
            docker + ["inspect", "-f", '{{index .Config.Labels "org.odin.review-launch"}}', container],
            text=True, timeout=15,
        ).strip()
        if not re.fullmatch(r"[a-f0-9]{32}", owner):
            raise ValueError("Weather issues require an isolated container created by the reviewer launcher")
    with locations_csv.open(encoding="utf-8-sig", newline="") as stream:
        locations = [row for row in csv.DictReader(stream) if row.get("ID") == WAREHOUSE and row.get("Type") == "Warehouse"]
    if len(locations) != 1:
        raise ValueError("The warehouse is absent or ambiguous in the official locations CSV")
    client = TerminalSQLClient(TerminalConfig.for_target(context, container))
    sql = "SELECT " + ", ".join(ISSUE_FIELDS) + " FROM SC_Data.Issue WHERE uid = ?"
    def read_issue():
        rows = client.query(sql, [issue["uid"]])
        return [{key.casefold(): value for key, value in row.items()} for row in rows]

    current = read_issue()
    if not current:
        existing = client.query("SELECT uid FROM SC_Data.Location WHERE uid = ?", [WAREHOUSE])
        if existing and [{key.casefold(): value for key, value in row.items()} for row in existing] != [{"uid": WAREHOUSE}]:
            raise ValueError("Unexpected SCO warehouse identity")
        with temporary_issue_writer(docker, container) as credentials:
            if not existing:
                status, _ = post_data(docker, container, credentials, "/locations", {"uid": WAREHOUSE})
                if status not in (200, 201):
                    raise ValueError(f"SCO warehouse registration returned HTTP {status}")
            status, created = post_data(docker, container, credentials, "/issues", issue)
            if status not in (201, 400, 409) or (status == 201 and (
                    not isinstance(created, dict) or created.get("uid") != issue["uid"])):
                raise ValueError(f"SCO issue creation could not be verified (HTTP {status})")
    first = read_issue()
    second = read_issue()
    expected = {key.casefold(): value for key, value in issue.items()}
    if first != [expected] or second != first:
        raise ValueError("The persisted SCO issue differs from the weather advisory")
    return {"issue": issue, "issue_verified": True, "kpi": verify_kpi(docker, container, client),
            "stock_action": "none"}


def read_weather_replay(fixture_dir):
    """Use the same station, bytes and decision clock for both signs of the signal."""
    origin = json.loads((fixture_dir / "provenance.json").read_text(encoding="utf-8"))
    raw = (fixture_dir / "kmdt-historical-local-replay.json").read_bytes()
    digest = sha256(raw).hexdigest()
    if digest != origin["reduced_sha256"] or origin.get("station_url") != STATION:
        raise ValueError("Historical weather artifact differs from its provenance")
    return analyze(json.loads(raw), timestamp(origin["adapter_as_of_utc"])), digest


def weather_envelope(weather):
    negative = weather["status"] == NORMAL and weather["confirmed_below_threshold"] is True
    return {
        "state": "no_advisory" if negative else "unavailable",
        "scope": "regional_outdoor", "station_id": "KMDT", "warehouse_uid": WAREHOUSE,
        "observed_at_utc": weather["as_of_utc"],
    }


def reviewer_card(docker, context, container, locations_csv):
    weather, digest = read_weather_replay(IRIS.parent / "weather")
    envelope = weather_envelope(weather)
    if not weather["advisory"]:
        return envelope
    native = install_and_reconcile(docker, context, container, weather, locations_csv)
    kpi = native["kpi"]
    return {**envelope, "state": "verified", "weather_source": STATION,
            "weather_sha256": digest,
            "weather_rule": {
                "threshold_percent": weather["threshold_percent"],
                "minimum_duration_minutes": MINIMUM_DURATION // timedelta(minutes=1),
                "qualified_window_utc": weather["qualified_window_utc"],
            },
            "receipt": {"server_verified": True, "proof_id": native["issue"]["uid"]},
            "kpi": {"server_verified": True, "name": kpi["name"], "cube": kpi["cube"],
                    "warehouse_open_advisories": kpi["by_warehouse"].get(WAREHOUSE, 0),
                    "total_open_advisories": kpi["total"]},
            "stock_action": "none"}
