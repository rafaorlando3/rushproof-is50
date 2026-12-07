"""Install and verify the native IRIS BI warehouse dashboard in the reviewer SCO container.

The dashboard and its two pivot tables live in sco/iris/RushProof.WarehouseDashboard.cls, a Business
Intelligence container class (%DeepSee.UserLibrary.Container). Compiling it creates the folder items
RushProof/Warehouse.dashboard, RushProof/Supplier delivery timing.pivot and
RushProof/Open weather advisories.pivot in the SC namespace, over the cubes the review install already
builds (IS50SupplierDelivery, IS50HumidityIssues).

Verification reads the dashboard back from IRIS, executes each widget's pivot in IRIS, and requires
every cell to match two independent sources: a direct SQL count over SC_Data and the installed SCO
Business KPIs (RushProofSupplierPunctuality, RushProofOpenWeatherAdvisories). Any difference stops
with its reason. Nothing here calls an AI provider or changes stock.

The receipt also states the supplier on-time rule with its numerator and denominator from all three
sources, and the overall Business KPI value. An outside figure (for example another team's on-time
count) can be passed with --compare-external N/D; it is reported as matching or not, never enforced.

Inside the running demo:
    docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.native_warehouse_dashboard
    docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.native_warehouse_dashboard --negative-control
"""

import argparse
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys

from sco.terminal import COMPOSE_CONTAINER, COMPOSE_CONTEXT, TerminalConfig, TerminalSQLClient
from scripts.native_supplier_kpi import request as request_kpi, temporary_analytics_user
from scripts.private_lot import container_command, copy_source, docker_args, require_isolation


IRIS = Path(__file__).resolve().parents[1] / "sco" / "iris"
CONTAINER_CLASS = IRIS / "RushProof.WarehouseDashboard.cls"
INSTALL = IRIS / "RushProof.WarehouseDashboard.install.os"
READ = IRIS / "RushProof.WarehouseDashboard.read.os"
NAMESPACE = "SC"
DASHBOARD = "RushProof/Warehouse.dashboard"
SUPPLIER_PIVOT = "RushProof/Supplier delivery timing.pivot"
WEATHER_PIVOT = "RushProof/Open weather advisories.pivot"
SUPPLIER_KPI = "RushProofSupplierPunctuality"
WEATHER_KPI = "RushProofOpenWeatherAdvisories"
WAREHOUSE = "LOC-WARE-001"
CUTOFF = "2026-12-11"
VIEWER = "/csp/sc/_DeepSee.UserPortal.DashboardViewer.zen?DASHBOARD=RushProof/Warehouse.dashboard"
ON_TIME_RULE = ("Supply shipments delivered at LOC-WARE-001 by 2026-12-11, linked to a purchase order line of the same "
                "supplier and product; on time when delivered no later than the committed civil day.")

# Same population as the IS50SupplierDelivery cube's buildRestriction; the timing rule is the cube's
# Timing() method: delivered on or before the committed civil day.
SUPPLIER_SQL = " ".join("""
SELECT sh.uid AS uid, sh.supplierId AS supplierId, sh.deliveredDateTime AS delivered,
       sh.committedTimeOfArrival AS committed
FROM SC_Data.SupplyShipment sh
WHERE sh.destinationLocationId = ? AND UPPER(TRIM(sh.status)) = 'DELIVERED'
  AND LENGTH(TRIM(sh.uid)) > 0 AND LENGTH(TRIM(sh.supplierId)) > 0
  AND sh.committedTimeOfArrival IS NOT NULL AND sh.deliveredDateTime IS NOT NULL
  AND CAST(sh.deliveredDateTime AS DATE) <= CAST(? AS DATE)
  AND sh.uid IN (SELECT link.supplyShipmentId FROM SC_Data.SupplyShipmentLine link
    JOIN SC_Data.PurchaseOrder po ON po.uid = link.purchaseOrderId
    JOIN SC_Data.PurchaseOrderLine pol ON pol.uid = link.purchaseOrderLineId AND pol.purchaseOrderId = po.uid
      AND pol.productId = link.productId
    JOIN SC_Data.SupplyShipment s2 ON s2.uid = link.supplyShipmentId AND s2.supplierId = po.supplierId)
""".split())
# Same population as the IS50HumidityIssues cube's buildRestriction.
WEATHER_SQL = " ".join("""
SELECT impactedObjectId AS warehouse, COUNT(*) AS issues FROM SC_Data.Issue
WHERE status = 'open' AND triggerType = 'API' AND impactedObjectType = 'Location'
  AND uid LIKE 'IS50-HUMIDITY-%' AND LENGTH(TRIM(impactedObjectId)) > 0
GROUP BY impactedObjectId
""".split())


class DashboardMissing(LookupError):
    """The dashboard folder item does not exist in the namespace that was read."""


# ---------------------------------------------------------------------------------------------------
# IRIS sessions
# ---------------------------------------------------------------------------------------------------
def run_session(docker, container, namespace, source, timeout=60):
    """Run ObjectScript in `iris session` and return the IS50_* lines it wrote, or raise with the reason."""
    args = container_command(docker, container, "iris", "session", "IRIS", "-U", namespace)
    completed = subprocess.run(args, input=source, capture_output=True, text=True, timeout=timeout)
    lines = [line[line.index("IS50_"):] for line in completed.stdout.splitlines() if "IS50_" in line]
    errors = [line.strip() for line in completed.stdout.splitlines() if line.strip().startswith("<")]
    if errors:
        raise ValueError(f"IRIS reported {errors[0][:160]} in namespace {namespace}")
    if completed.returncode != 0 and not lines:
        raise ValueError(f"iris session exited with {completed.returncode}: {completed.stderr.strip()[:160]}")
    return lines


def install(docker, container):
    copy_source(docker, container, CONTAINER_CLASS, "/tmp/" + CONTAINER_CLASS.name, 20)
    lines = run_session(docker, container, NAMESPACE, INSTALL.read_text(encoding="utf-8"))
    if "IS50_DASHBOARD_LOAD_ERROR" in lines:
        raise ValueError("IRIS could not compile RushProof.WarehouseDashboard; see the session output above")
    if "IS50_DASHBOARD_INSTALLED" not in lines:
        raise ValueError("IRIS did not confirm the dashboard container class")


def read_dashboard(docker, container, namespace=NAMESPACE, name=DASHBOARD):
    source = READ.read_text(encoding="utf-8").replace("__DASHBOARD__", name)
    return parse_session(run_session(docker, container, namespace, source), namespace)


# ---------------------------------------------------------------------------------------------------
# Pure parsing and reconciliation (unit tested)
# ---------------------------------------------------------------------------------------------------
def exact_count(text):
    value = float(text)
    if value < 0 or value != int(value):
        raise ValueError(f"Dashboard cell is not an exact count: {text!r}")
    return int(value)


def parse_session(lines, namespace=NAMESPACE):
    """Turn the IS50_* lines of the read step into the dashboard, its pivots and their cells."""
    missing = [line for line in lines if line.startswith("IS50_DASHBOARD_MISSING|")]
    if missing:
        raise DashboardMissing(f"No dashboard {missing[0].split('|', 1)[1]} in namespace {namespace}")
    if "IS50_DASHBOARD_READ" not in lines:
        raise ValueError("IRIS did not finish reading the dashboard")
    for line in lines:
        if line.startswith(("IS50_PIVOT_MISSING|", "IS50_PIVOT_ERROR|")):
            raise ValueError("Dashboard pivot failed in IRIS: " + line.split("|", 1)[1])
    heads = [line.split("|") for line in lines if line.startswith("IS50_DASHBOARD|")]
    if len(heads) != 1 or len(heads[0]) != 5:
        raise ValueError("Expected one dashboard header from IRIS")
    _, item_id, full_name, class_name, widget_count = heads[0]
    dashboard = {"id": item_id, "name": full_name, "class": class_name, "widgets": [], "pivots": {}}
    for line in lines:
        parts = line.split("|")
        if parts[0] == "IS50_WIDGET" and len(parts) == 4:
            dashboard["widgets"].append({"name": parts[1], "type": parts[2], "data_source": parts[3]})
        elif parts[0] == "IS50_PIVOT" and len(parts) >= 5:
            dashboard["pivots"][parts[1]] = {"id": parts[2], "cube": parts[3], "mdx": "|".join(parts[4:]), "cells": {}}
        elif parts[0] == "IS50_CELL" and len(parts) == 5:
            pivot = dashboard["pivots"].get(parts[1])
            if pivot is None:
                raise ValueError("Dashboard cell for an unknown pivot")
            key = (parts[2], parts[3])
            if key in pivot["cells"]:
                raise ValueError("Repeated dashboard cell " + "/".join(key))
            pivot["cells"][key] = exact_count(parts[4])
    if str(len(dashboard["widgets"])) != widget_count:
        raise ValueError("IRIS reported a different widget count than it listed")
    return dashboard


def supplier_reference(rows):
    """Count on-time and late shipments by supplier with the cube's own day rule."""
    counts = {}
    seen = set()
    for row in rows:
        row = {key.casefold(): value for key, value in row.items()}
        uid, supplier = row["uid"], row["supplierid"]
        if uid in seen:
            raise ValueError("Repeated shipment in the direct SCO query")
        seen.add(uid)
        timing = "ONTIME" if str(row["delivered"])[:10] <= str(row["committed"])[:10] else "LATE"
        counts.setdefault(supplier, Counter())[timing] += 1
    return counts


def kpi_counts(response, name, dimension, *, ratio):
    if response.get("kpiName") != name or response.get("expandDimension") != dimension:
        raise ValueError(f"Unexpected Business KPI identity for {name}")
    counts = {}
    for row in response.get("values", []):
        label = row.get("label")
        if not isinstance(label, str) or not label or label in counts:
            raise ValueError(f"Business KPI {name} has a missing or repeated label")
        if ratio:
            details = row.get("details") or {}
            raw, base = details.get("rawValue"), details.get("baseValue")
            if type(raw) is not int or type(base) is not int or not 0 <= raw <= base:
                raise ValueError(f"Business KPI {name} did not return exact counts")
            counts[label] = (raw, base)
        else:
            value = row.get("value")
            if type(value) is not int or value < 0:
                raise ValueError(f"Business KPI {name} did not return an exact count")
            counts[label] = value
    return counts


def reconcile(dashboard, supplier_rows, weather_rows, supplier_kpi, weather_kpi):
    """Every dashboard cell must equal the direct SQL count and the Business KPI. Returns the metrics."""
    if dashboard["name"] != DASHBOARD:
        raise ValueError("IRIS returned a different dashboard")
    sources = {widget["data_source"] for widget in dashboard["widgets"]}
    if sources != {SUPPLIER_PIVOT, WEATHER_PIVOT} or set(dashboard["pivots"]) != sources:
        raise ValueError("The dashboard must show exactly the two RushProof pivots")

    reference = supplier_reference(supplier_rows)
    cells = dashboard["pivots"][SUPPLIER_PIVOT]["cells"]
    observed = {}
    for (supplier, timing), count in cells.items():
        if timing not in ("ONTIME", "LATE"):
            raise ValueError(f"Unexpected delivery timing {timing!r} in the dashboard")
        observed.setdefault(supplier, Counter())[timing] = count
    expected = {supplier: Counter({k: v for k, v in counter.items() if v}) for supplier, counter in reference.items()}
    observed = {supplier: Counter({k: v for k, v in counter.items() if v}) for supplier, counter in observed.items()}
    if observed != expected:
        raise ValueError("Dashboard supplier counts differ from the direct SCO query")
    kpi = kpi_counts(supplier_kpi, SUPPLIER_KPI, "supplier", ratio=True)
    by_kpi = {supplier: (counter["ONTIME"], counter["ONTIME"] + counter["LATE"]) for supplier, counter in expected.items()}
    if kpi != by_kpi:
        raise ValueError("Dashboard supplier counts differ from the SCO Business KPI")

    weather_expected = {}
    for row in weather_rows:
        row = {key.casefold(): value for key, value in row.items()}
        weather_expected[row["warehouse"]] = int(row["issues"])
    weather_cells = {}
    for (warehouse, column), count in dashboard["pivots"][WEATHER_PIVOT]["cells"].items():
        if warehouse in weather_cells:
            raise ValueError("Repeated warehouse in the weather pivot")
        weather_cells[warehouse] = count
    weather_expected = {key: value for key, value in weather_expected.items() if value}
    weather_cells = {key: value for key, value in weather_cells.items() if value}
    if weather_cells != weather_expected:
        raise ValueError("Dashboard weather advisories differ from the direct SCO issue query")
    weather_by_kpi = {key: value for key, value in kpi_counts(weather_kpi, WEATHER_KPI, "warehouse", ratio=False).items() if value}
    if weather_by_kpi != weather_expected:
        raise ValueError("Dashboard weather advisories differ from the SCO Business KPI")

    on_time = sum(counter["ONTIME"] for counter in expected.values())
    shipments = sum(counter["ONTIME"] + counter["LATE"] for counter in expected.values())
    if not shipments:
        raise ValueError("No delivered shipments to show; the supplier cube may not be built")
    return {
        "supplier_on_time": {"on_time": on_time, "shipments": shipments, "suppliers": len(expected),
                             "percent": round(100 * on_time / shipments, 1)},
        "open_weather_advisories": {"warehouse": WAREHOUSE, "count": weather_expected.get(WAREHOUSE, 0)},
    }


def on_time_reconciliation(metrics, supplier_rows, supplier_kpi, overall_kpi, external=None):
    """Numerator and denominator of the on-time rule from the dashboard, SQL and the Business KPI.

    `external` is an outside claim such as "994/1667". It is compared and reported, never enforced:
    a different population or rule gives a different count.
    """
    reference = supplier_reference(supplier_rows)
    sql = (sum(c["ONTIME"] for c in reference.values()), sum(c["ONTIME"] + c["LATE"] for c in reference.values()))
    pairs = kpi_counts(supplier_kpi, SUPPLIER_KPI, "supplier", ratio=True).values()
    kpi = (sum(raw for raw, _ in pairs), sum(base for _, base in pairs))
    dashboard_counts = (metrics["supplier_on_time"]["on_time"], metrics["supplier_on_time"]["shipments"])
    if not dashboard_counts == sql == kpi:
        raise ValueError(f"On-time counts differ: dashboard {dashboard_counts}, SQL {sql}, KPI {kpi}")
    totals = overall_kpi.get("values") or []
    if overall_kpi.get("kpiName") != SUPPLIER_KPI or len(totals) != 1:
        raise ValueError("Expected one overall value from the supplier Business KPI")
    value = totals[0].get("value")
    details = totals[0].get("details") or {}
    if (details.get("rawValue"), details.get("baseValue")) not in ((None, None), sql):
        raise ValueError(f"Overall Business KPI counts {details.get('rawValue')}/{details.get('baseValue')} differ from {sql[0]}/{sql[1]}")
    percent = 100 * sql[0] / sql[1]
    # SCO CE returns the overall percentage rounded to a whole point on this endpoint.
    # Keep the reconciled integer counts as the source of the unrounded rate.
    rounded_display = (200 * sql[0] + sql[1]) // (2 * sql[1])
    if type(value) not in (int, float) or (value != rounded_display and not abs(value - percent) <= 0.05):
        raise ValueError(f"Overall Business KPI value {value!r} differs from {percent:.2f}%")
    receipt = {"rule": ON_TIME_RULE, "numerator": sql[0], "denominator": sql[1], "percent": round(percent, 1),
               "dashboard": list(dashboard_counts), "sql": list(sql), "business_kpi": list(kpi),
               "business_kpi_overall": value}
    if external:
        try:
            numerator, denominator = (int(part) for part in external.split("/"))
        except ValueError:
            raise ValueError(f"External figure must look like 994/1667, not {external!r}") from None
        receipt["external"] = {"claim": f"{numerator}/{denominator}", "matches": (numerator, denominator) == sql,
                               "note": "Outside claim, compared only; its population and rule may differ."}
    return receipt


# ---------------------------------------------------------------------------------------------------
# End to end in the reviewer container
# ---------------------------------------------------------------------------------------------------
def kpi_values(docker, container):
    with temporary_analytics_user(docker, container) as credentials:
        results = {}
        for key, name, query in ((SUPPLIER_KPI, SUPPLIER_KPI, {"expandDimension": "supplier"}),
                                 (WEATHER_KPI, WEATHER_KPI, {"expandDimension": "warehouse"}),
                                 ("overall", SUPPLIER_KPI, None)):
            status, body = request_kpi(docker, container, credentials, "/values/" + name, query=query)
            if status == 404:
                raise ValueError(f"Business KPI {name} is not installed; run the review install first")
            if status != 200:
                raise ValueError(f"Business KPI {name} returned HTTP {status}")
            results[key] = body
    return results[SUPPLIER_KPI], results[WEATHER_KPI], results["overall"]


def install_and_verify(docker, context, container, external=None):
    require_isolation(docker, container)
    install(docker, container)
    dashboard = read_dashboard(docker, container)
    client = TerminalSQLClient(TerminalConfig.for_target(context, container))
    supplier_rows = client.query(SUPPLIER_SQL, [WAREHOUSE, CUTOFF])
    weather_rows = client.query(WEATHER_SQL)
    supplier_kpi, weather_kpi, overall_kpi = kpi_values(docker, container)
    metrics = reconcile(dashboard, supplier_rows, weather_rows, supplier_kpi, weather_kpi)
    on_time = on_time_reconciliation(metrics, supplier_rows, supplier_kpi, overall_kpi, external)
    return {
        "source": "InterSystems SCO Community Edition · IRIS BI dashboard",
        "namespace": NAMESPACE, "dashboard": DASHBOARD, "dashboard_id": dashboard["id"],
        "dashboard_class": dashboard["class"], "viewer_path": VIEWER,
        "widgets": [{"name": w["name"], "pivot": w["data_source"], "pivot_id": dashboard["pivots"][w["data_source"]]["id"],
                     "cube": dashboard["pivots"][w["data_source"]]["cube"]} for w in dashboard["widgets"]],
        "metrics": metrics, "on_time_kpi": on_time, "reconciled_with": ["direct SQL over SC_Data", SUPPLIER_KPI, WEATHER_KPI],
        "as_of": CUTOFF, "verified": True,
    }


def negative_control(docker, container):
    """A missing dashboard name in SC, and the real name in USER, must both be reported as missing."""
    require_isolation(docker, container)
    results = []
    for namespace, name in ((NAMESPACE, "RushProof/Absent control.dashboard"), ("USER", DASHBOARD)):
        try:
            read_dashboard(docker, container, namespace, name)
        except DashboardMissing as exc:
            results.append({"namespace": namespace, "dashboard": name, "result": "missing", "reason": str(exc)})
            continue
        raise ValueError(f"Negative control failed: {name} was found in {namespace}")
    return {"negative_control": results, "passed": True}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--context", default=COMPOSE_CONTEXT)
    parser.add_argument("--container", default=COMPOSE_CONTAINER)
    parser.add_argument("--negative-control", action="store_true")
    parser.add_argument("--compare-external", metavar="N/D", help="report whether an outside on-time count matches")
    args = parser.parse_args(argv)
    docker = docker_args(args.context, args.container)
    try:
        if args.negative_control:
            result = negative_control(docker, args.container)
        else:
            result = install_and_verify(docker, args.context, args.container, args.compare_external)
    except (OSError, LookupError, ValueError, subprocess.SubprocessError) as exc:
        print(f"Native warehouse dashboard not verified: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
