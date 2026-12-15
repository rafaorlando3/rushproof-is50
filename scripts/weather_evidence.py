"""Check a saved KMDT humidity card and its dashboard metric before the reviewer serves them.

Pure and offline: no SCO, Docker or network call. The expected card is recomputed from the local
NWS replay under sco/weather with the same functions that built it (analyze, regional_issue) and
the KPI definition in sco/iris/humidity-kpi.json. A verified card is served only if every field
matches. Otherwise the reviewer gets the minimal unavailable card and no dashboard proof.
"""
from copy import deepcopy
from datetime import timedelta
from hashlib import sha256
import json
import logging

from rushproof.triage import json_sha256
from scripts.humidity_weather import MINIMUM_DURATION, analyze, timestamp
from scripts.native_humidity_advisory import STATION, WAREHOUSE, regional_issue
from scripts.native_supplier_kpi import IRIS

LOGGER = logging.getLogger(__name__)
FIXED = ("state", "scope", "station_id", "warehouse_uid", "observed_at_utc", "weather_source",
         "weather_sha256", "receipt", "stock_action")
KPI_KEYS = {"server_verified", "name", "cube", "warehouse_open_advisories", "total_open_advisories"}


def unavailable():
    return {"state": "unavailable", "scope": "regional_outdoor"}


def replay_facts():
    """What a verified card must state, recomputed from the checksummed local replay."""
    folder = IRIS.parent / "weather"
    origin = json.loads((folder / "provenance.json").read_text(encoding="utf-8"))
    raw = (folder / "kmdt-historical-local-replay.json").read_bytes()
    digest = sha256(raw).hexdigest()
    if digest != origin["reduced_sha256"] or origin["station_url"] != STATION:
        raise ValueError("Local weather replay differs from its provenance")
    weather = analyze(json.loads(raw), timestamp(origin["adapter_as_of_utc"]))
    if weather["advisory"] is not True:
        raise ValueError("The local weather replay has no advisory")
    issue = regional_issue(weather)
    definition = json.loads((IRIS / "humidity-kpi.json").read_text(encoding="utf-8"))
    card = {
        "state": "verified", "scope": "regional_outdoor", "station_id": STATION.rstrip("/").rsplit("/", 1)[-1],
        "warehouse_uid": issue["impactedObjectId"], "observed_at_utc": weather["as_of_utc"],
        "weather_source": STATION, "weather_sha256": digest,
        "receipt": {"server_verified": True, "proof_id": issue["uid"]}, "stock_action": "none",
    }
    rule = {"threshold_percent": weather["threshold_percent"],
            "minimum_duration_minutes": MINIMUM_DURATION // timedelta(minutes=1),
            "qualified_window_utc": weather["qualified_window_utc"]}
    return {"card": card, "rule": rule, "kpi": (definition["name"], definition["deepseeKpiSpec"]["cube"])}


def _count(value):
    return type(value) is int


def card_matches(card, facts):
    """Exact fields and JSON types. Other open advisories elsewhere are allowed (total >= warehouse >= 1)."""
    allowed = set(FIXED) | {"kpi", "weather_rule"}
    if not (set(FIXED) | {"kpi"}) <= set(card) <= allowed:
        return False
    if json_sha256({key: card[key] for key in FIXED}) != json_sha256(facts["card"]):
        return False
    if "weather_rule" in card and json_sha256(card["weather_rule"]) != json_sha256(facts["rule"]):
        return False
    kpi = card["kpi"]
    if not isinstance(kpi, dict) or set(kpi) != KPI_KEYS or kpi["server_verified"] is not True:
        return False
    here, total = kpi["warehouse_open_advisories"], kpi["total_open_advisories"]
    return ((kpi["name"], kpi["cube"]) == facts["kpi"] and _count(here) and _count(total)
            and 1 <= here <= total)


def metric_matches(dashboard, card):
    metrics = dashboard.get("metrics")
    if not isinstance(metrics, dict):
        return False
    metric = metrics.get("open_weather_advisories")
    return (isinstance(metric, dict) and set(metric) == {"warehouse", "count"}
            and metric["warehouse"] == card["warehouse_uid"] and _count(metric["count"])
            and metric["count"] == card["kpi"]["warehouse_open_advisories"])


def checked(card, dashboard):
    """Validate once and detach the response from the source queue."""
    if not isinstance(card, dict):
        return unavailable(), None
    if card.get("state") != "verified":
        # A negative signal cannot also supply evidence of an open weather issue.
        if card.get("state") == "no_advisory" and "receipt" not in card and "kpi" not in card:
            return deepcopy(card), None
        return unavailable(), None
    try:
        facts = replay_facts()
        valid = card_matches(card, facts)
    except (OSError, ValueError, LookupError, TypeError, AttributeError, OverflowError, RecursionError) as exc:
        LOGGER.warning("Could not check the saved humidity evidence: %s", type(exc).__name__)
        return unavailable(), None
    if not valid:
        LOGGER.warning("Saved humidity evidence differs from the local weather replay; serving it as unavailable")
        return unavailable(), None
    if dashboard is not None and not metric_matches(dashboard, card):
        LOGGER.warning("Dashboard weather metric differs from the verified humidity card; dashboard withheld")
        dashboard = None
    return deepcopy(card), deepcopy(dashboard)
