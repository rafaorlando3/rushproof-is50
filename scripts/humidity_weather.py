"""Turn a saved local NWS station feed into a regional outdoor humidity signal.

The feed is external to IRIS. This module does not call the network, write server
state, create a native record, measure the indoor environment, or release stock.
A regional warning only recommends checking the indoor sensor.
"""

import argparse
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path


SOURCE = "https://api.weather.gov/stations/KMDT"
LOCATION_UID = "LOC-WARE-001"
THRESHOLD = 80.0
QUALITY = "V"
MINIMUM_DURATION = timedelta(hours=1)
MAX_SAMPLE_GAP = timedelta(minutes=45)
LOOKBACK = timedelta(hours=6)
ORIGIN = "external_nws_local_feed"

REGIONAL_WARNING = "regional_warning"
NORMAL = "normal"
INSUFFICIENT_DATA = "insufficient_data"


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError("Timestamp is missing")
    dt = datetime.fromisoformat(value.removesuffix("Z") + "+00:00" if value.endswith("Z") else value)
    if dt.utcoffset() is None:
        raise ValueError("Timestamp needs a UTC offset")
    return dt.astimezone(timezone.utc)


def observations(features, as_of):
    return _scan(features, as_of)[:2]


def _scan(features, as_of):
    values = {}
    unusable = 0
    last_rejected = None
    unknown_time = False
    for feature in features:
        fields = feature.get("properties") if isinstance(feature, dict) else None
        if not isinstance(fields, dict) or fields.get("station") != SOURCE:
            unusable += 1
            continue
        try:
            at = timestamp(fields.get("timestamp"))
        except ValueError:
            # We cannot establish that this station sample predates a low reading.
            unknown_time = True
            unusable += 1
            continue
        if not as_of - LOOKBACK <= at <= as_of:
            continue
        reading = fields.get("relativeHumidity")
        val = reading.get("value") if isinstance(reading, dict) else None
        if (type(val) not in (int, float) or not 0 <= val <= 100
                or reading.get("unitCode") != "wmoUnit:percent" or reading.get("qualityControl") != QUALITY):
            # A later failed sample at this station makes an earlier low reading
            # inconclusive. Ignore different stations and times outside the replay.
            last_rejected = at if last_rejected is None else max(at, last_rejected)
            unusable += 1
            continue
        values.setdefault(at, set()).add(val)
    return values, unusable, last_rejected, unknown_time


def analyze(feed, as_of):
    """Return a pure regional reading for an explicit UTC instant.

    A qualified window is the latest run at or above the threshold, with no
    sample gap above 45 minutes, lasting at least one hour. It becomes a
    regional warning only when the newest accepted sample is still inside that
    same gap. A fresh feed with a unique latest value but no active warning
    is normal for the alert engine. A negative reviewer card additionally
    needs a fresh reading strictly below the threshold. A short high run
    does not prove that condition. A stale or absent feed provides
    insufficient data. Different
    accepted readings at the latest instant also provide insufficient data,
    even if both exceed the threshold. current_feed measures freshness only.
    """
    if not isinstance(as_of, datetime) or as_of.utcoffset() is None:
        raise ValueError("Expected an aware UTC decision time")
    as_of = as_of.astimezone(timezone.utc)
    if not isinstance(feed, dict) or feed.get("type") != "FeatureCollection" or not isinstance(feed.get("features"), list):
        raise ValueError("Expected the NWS GeoJSON observation collection")
    values, unusable, last_rejected, unknown_time = _scan(feed["features"], as_of)
    conflicts = sum(len(candidates) > 1 for candidates in values.values())
    latest = max(values, default=None)
    run_start = None
    previous = None
    latest_qualified = None
    for at, candidates in sorted(values.items()):
        eligible = len(candidates) == 1 and next(iter(candidates)) >= THRESHOLD
        if not eligible:
            run_start = None
        elif run_start is None or at - previous > MAX_SAMPLE_GAP:
            run_start = at
        if run_start is not None and at - run_start >= MINIMUM_DURATION:
            latest_qualified = (run_start, at)
        previous = at

    fresh = latest is not None and as_of - latest <= MAX_SAMPLE_GAP
    latest_conflict = latest is not None and len(values[latest]) > 1
    advisory = (not latest_conflict and latest_qualified is not None and fresh
                and latest_qualified[1] == latest)
    if advisory:
        status = REGIONAL_WARNING
        suggested_action = "check_indoor_humidity_sensor"
    elif fresh and not latest_conflict:
        status = NORMAL
        suggested_action = "no_regional_advisory"
    else:
        status = INSUFFICIENT_DATA
        suggested_action = "insufficient_external_observations"
    return {
        "origin": ORIGIN,
        "source": SOURCE,
        "station": SOURCE,
        "location_uid": LOCATION_UID,
        "scope": "regional_outdoor",
        "as_of_utc": as_of.isoformat(),
        "threshold_percent": THRESHOLD,
        "max_sample_gap_minutes": int(MAX_SAMPLE_GAP.total_seconds() // 60),
        "quality_control": QUALITY,
        "observation_count": len(values),
        "unusable_count": unusable,
        "conflicts": conflicts,
        "current_feed": fresh,
        "confirmed_below_threshold": (
            fresh and not latest_conflict and not unknown_time
            and (last_rejected is None or last_rejected < latest)
            and next(iter(values[latest])) < THRESHOLD
        ),
        "advisory": advisory,
        "status": status,
        "qualified_window_utc": [at.isoformat() for at in latest_qualified] if latest_qualified else None,
        "suggested_action": suggested_action,
        "operational_effect": "none",
        "measures_indoor_environment": False,
        "creates_native_record": False,
        "releases_stock": False,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("feed", type=Path, help="Local NWS GeoJSON file. No network fetch.")
    parser.add_argument("--as-of", required=True, help="Explicit UTC decision time.")
    args = parser.parse_args(argv)
    raw = args.feed.read_bytes()
    result = analyze(json.loads(raw), timestamp(args.as_of))
    result["source_sha256"] = sha256(raw).hexdigest()
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
