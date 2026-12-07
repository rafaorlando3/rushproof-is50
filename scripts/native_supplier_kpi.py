"""Reconcile the review snapshot's supplier performance with an installed SCO Business KPI."""

from contextlib import contextmanager
import json
from pathlib import Path
import secrets
import subprocess
from urllib.parse import urlencode

from sco.terminal import TerminalConfig, TerminalSQLClient
from scripts.private_lot import container_command, copy_source, iris_session, require_isolation


IRIS = Path(__file__).resolve().parents[1] / "sco" / "iris"
WAREHOUSE = "LOC-WARE-001"
CUTOFF = "2026-12-11"
BASE = "http://127.0.0.1:52773/api/SC/scbi/v1/kpi"
ROLE = "SC_SC_API_Analytics"


def validated_counts(raw, base):
    if type(raw) is not int or type(base) is not int or not 0 <= raw <= base:
        raise ValueError("Supplier KPI requires a valid pair of exact counts")
    return raw, base


def reconcile_counts(reference, overall, expanded, kpi_name):
    """Verify exact counts and return the number of suppliers with eligible shipments."""
    if overall.get("kpiName") != kpi_name or expanded.get("kpiName") != kpi_name:
        raise ValueError("Unexpected Business KPI identity")
    if expanded.get("expandDimension") != "supplier":
        raise ValueError("Expected Business KPI values by supplier")

    expected = {}
    for row in reference["suppliers"]:
        supplier_id = row["supplier_id"]
        if supplier_id in expected:
            raise ValueError("Reference returned a repeated supplier")
        expected[supplier_id] = validated_counts(row["on_time"], row["eligible"])
    total = validated_counts(reference["overall"]["on_time"], reference["overall"]["eligible"])
    if total != (sum(raw for raw, _ in expected.values()), sum(base for _, base in expected.values())):
        raise ValueError("Reference totals differ from its supplier counts")

    def exact(row):
        details = row.get("details")
        if not isinstance(details, dict):
            raise ValueError("Business KPI did not return exact counts")
        return validated_counts(details.get("rawValue"), details.get("baseValue"))

    aggregate = overall.get("values", [])
    if len(aggregate) != 1 or exact(aggregate[0]) != total:
        raise ValueError("Business KPI overall counts differ from the independent SCO query")

    seen = set()
    for row in expanded.get("values", []):
        supplier_id = row.get("label")
        if not isinstance(supplier_id, str) or not supplier_id:
            raise ValueError("Business KPI row has no supplier ID")
        if supplier_id in seen:
            raise ValueError("Business KPI returned a repeated supplier")
        seen.add(supplier_id)
        if exact(row) != expected.get(supplier_id):
            raise ValueError("Business KPI supplier counts differ from the independent SCO query")

    # SCO can omit suppliers with no eligible shipments from the dimension expansion.
    eligible_suppliers = {supplier_id for supplier_id, (_, base) in expected.items() if base}
    if not eligible_suppliers <= seen:
        raise ValueError("Business KPI omitted an eligible supplier")
    return len(eligible_suppliers)


@contextmanager
def temporary_analytics_user(docker, container):
    user = "ISFiftyKPI" + secrets.token_hex(8)
    secret = "Q!1" + secrets.token_hex(24)
    create = f'''
set sc=##class(Security.Users).Create("{user}","{ROLE}","{secret}","Transient review KPI","SC","","",0,1) if $SYSTEM.Status.IsError(sc) halt
write "IS50_KPI_USER_READY",!
halt
'''
    remove = f'''
if ##class(Security.Users).Exists("{user}") {{ set sc=##class(Security.Users).Delete("{user}") if $SYSTEM.Status.IsError(sc) halt }}
write "IS50_KPI_USER_REMOVED",!
halt
'''
    try:
        iris_session(docker, container, "%SYS", create, ("IS50_KPI_USER_READY",))
        yield user, secret
    finally:
        iris_session(docker, container, "%SYS", remove, ("IS50_KPI_USER_REMOVED",))


def request(docker, container, credentials, path, *, query=None, data=None):
    url = BASE + path + ("?" + urlencode(query) if query else "")
    user, secret = credentials
    settings = f'user = "{user}:{secret}"\nurl = "{url}"\n'
    if data is not None:
        body = json.dumps(data, separators=(",", ":"))
        settings += 'header = "Content-Type: application/json"\ndata = ' + json.dumps(body) + "\n"
    result = subprocess.run(
        container_command(docker, container, "curl", "-sS", "--max-time", "10",
                          "--write-out", "\n%{http_code}", "--config", "-"),
        input=settings, capture_output=True, text=True, timeout=15, check=True,
    )
    body, status = result.stdout.rsplit("\n", 1)
    try:
        parsed = json.loads(body)
    except ValueError as exc:
        raise ValueError(f"Business KPI returned a non-JSON response (HTTP {status})") from exc
    if not isinstance(parsed, dict):
        raise ValueError("Business KPI expected a JSON object")
    return int(status), parsed


def install_and_reconcile(docker, context, container, reference):
    if reference.get("as_of") != CUTOFF:
        return None
    require_isolation(docker, container)
    client = TerminalSQLClient(TerminalConfig.for_target(context, container))
    identity = client.query(
        "SELECT COUNT(*) AS SourceRows, COUNT(DISTINCT uid) AS UniqueUids "
        "FROM SC_Data.SupplyShipment WHERE destinationLocationId = ?", [WAREHOUSE],
    )[0]
    if not identity["SourceRows"] or identity["SourceRows"] != identity["UniqueUids"]:
        raise ValueError("Business KPI requires a unique ID for every shipment")
    copy_source(docker, container, IRIS / "RushProof.SupplierDeliveryCube.cls",
                "/tmp/RushProof.SupplierDeliveryCube.cls", 20)
    installer = (IRIS / "install-supplier-kpi.os").read_text(encoding="utf-8")
    iris_session(docker, container, "SC", installer, ("IS50_CUBE_READY",))
    definition = json.loads((IRIS / "supplier-kpi.json").read_text(encoding="utf-8"))
    name = definition["name"]
    definitions = "/definitions"
    values = "/values/" + name
    with temporary_analytics_user(docker, container) as credentials:
        status, saved = request(docker, container, credentials, definitions + "/" + name)
        if status == 404:
            status, _ = request(docker, container, credentials, definitions, data=definition)
            if status not in (200, 201):
                raise ValueError(f"Business KPI registration returned HTTP {status}")
            status, saved = request(docker, container, credentials, definitions + "/" + name)
        if status != 200 or saved != definition:
            raise ValueError("Business KPI registration could not be verified")
        overall_status, overall = request(docker, container, credentials, values)
        supplier_status, suppliers = request(docker, container, credentials, values,
                                             query={"expandDimension": "supplier"})
    if overall_status != 200 or supplier_status != 200:
        raise ValueError("Business KPI values could not be read")
    count = reconcile_counts(reference, overall, suppliers, name)
    return {
        "source": "InterSystems SCO Community Edition · Business KPI",
        "cube": definition["deepseeKpiSpec"]["cube"], "as_of": CUTOFF,
        "warehouse_id": WAREHOUSE, "supplier_count": count,
    }
