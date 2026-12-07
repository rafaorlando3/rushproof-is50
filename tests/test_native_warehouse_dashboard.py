"""Native IRIS BI warehouse dashboard: container format, session parsing, reconciliation and controls.

These tests need no IRIS engine. They check the container class against the official BI container
format and against the cubes the review install builds, and they drive the parsing and reconciliation
with the exact line protocol the read step writes. Compiling and executing in SCO is a separate rehearsal.
"""

from contextlib import redirect_stderr, redirect_stdout
import io
from pathlib import Path
import re
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

from scripts import native_warehouse_dashboard as dashboard


IRIS = Path(__file__).resolve().parents[1] / "sco" / "iris"
LIBRARY = "{http://www.intersystems.com/deepsee/library}"


def xdata(path, block):
    text = path.read_text(encoding="utf-8")
    match = re.search(r"XData " + block + r" \[ XMLNamespace = \"([^\"]+)\" \]\s*\{\s*(<.*>)\s*\}\s*(?:\n\s*ClassMethod|\n\}\s*$)", text, re.S)
    assert match, f"{path.name} has no XData {block}"
    return match.group(1), ET.fromstring(match.group(2))


def cube_levels():
    """Every [Dimension].[Hierarchy].[Level] spec the two existing cubes define."""
    specs = {}
    for name in ("RushProof.SupplierDeliveryCube.cls", "RushProof.HumidityIssueCube.cls"):
        _, cube = xdata(IRIS / name, "Cube")
        levels = set()
        def children(node, tag):
            return [child for child in node.iter() if child.tag.rsplit("}", 1)[-1] == tag]
        for dimension in children(cube, "dimension"):
            for hierarchy in children(dimension, "hierarchy"):
                for level in children(hierarchy, "level"):
                    levels.add(f"[{dimension.get('name')}].[{hierarchy.get('name')}].[{level.get('name')}].Members")
        specs[cube.get("name")] = levels
    return specs


def session(supplier_cells, weather_cells, *, widgets=None):
    widgets = widgets or [("SupplierTiming", dashboard.SUPPLIER_PIVOT), ("WeatherAdvisories", dashboard.WEATHER_PIVOT)]
    lines = [f"SC>IS50_DASHBOARD|7|{dashboard.DASHBOARD}|%DeepSee.Dashboard.Definition|{len(widgets)}"]
    lines += [f"IS50_WIDGET|{name}|pivot|{source}" for name, source in widgets]
    lines.append(f"IS50_PIVOT|{dashboard.SUPPLIER_PIVOT}|8|IS50SupplierDelivery|SELECT NON EMPTY x ON 0,NON EMPTY y ON 1 FROM [IS50SupplierDelivery]")
    lines += [f"IS50_CELL|{dashboard.SUPPLIER_PIVOT}|{s}|{t}|{n}" for (s, t), n in supplier_cells.items()]
    lines.append(f"IS50_PIVOT|{dashboard.WEATHER_PIVOT}|9|IS50HumidityIssues|SELECT NON EMPTY [Measures].[%COUNT] ON 0,NON EMPTY w ON 1 FROM [IS50HumidityIssues]")
    lines += [f"IS50_CELL|{dashboard.WEATHER_PIVOT}|{w}|%COUNT|{n}" for w, n in weather_cells.items()]
    lines.append("IS50_DASHBOARD_READ")
    return [line[line.index("IS50_"):] for line in lines]


SHIPMENTS = [
    {"uid": "S1", "supplierId": "SUP-A", "delivered": "2026-12-01 18:00:00", "committed": "2026-12-01 09:00:00"},
    {"uid": "S2", "supplierId": "SUP-A", "delivered": "2026-12-03 08:00:00", "committed": "2026-12-02 23:00:00"},
    {"uid": "S3", "supplierId": "SUP-B", "delivered": "2026-11-28 10:00:00", "committed": "2026-11-30 10:00:00"},
]
CELLS = {("SUP-A", "ONTIME"): 1, ("SUP-A", "LATE"): 1, ("SUP-B", "ONTIME"): 1}
WEATHER_ROWS = [{"WAREHOUSE": "LOC-WARE-001", "ISSUES": 1}]
SUPPLIER_KPI = {"kpiName": dashboard.SUPPLIER_KPI, "expandDimension": "supplier", "values": [
    {"label": "SUP-A", "details": {"rawValue": 1, "baseValue": 2}},
    {"label": "SUP-B", "details": {"rawValue": 1, "baseValue": 1}},
]}
WEATHER_KPI = {"kpiName": dashboard.WEATHER_KPI, "expandDimension": "warehouse",
               "values": [{"label": "LOC-WARE-001", "value": 1}]}


class ContainerFormatTests(unittest.TestCase):
    def test_class_is_a_bi_container_with_one_dashboard_and_the_pivots_it_shows(self):
        text = dashboard.CONTAINER_CLASS.read_text(encoding="utf-8")
        self.assertIn("Class RushProof.WarehouseDashboard Extends %DeepSee.UserLibrary.Container", text)
        namespace, items = xdata(dashboard.CONTAINER_CLASS, "Contents")
        self.assertEqual(namespace, "http://www.intersystems.com/deepsee/library")
        self.assertEqual(items.tag, "items")
        dashboards = items.findall(LIBRARY + "dashboard")
        pivots = {f"{p.get('folderName')}/{p.get('name')}.pivot": p for p in items.findall(LIBRARY + "pivot")}
        self.assertEqual(len(dashboards), 1)
        self.assertEqual(f"{dashboards[0].get('folderName')}/{dashboards[0].get('name')}.dashboard", dashboard.DASHBOARD)
        sources = [widget.get("dataSource") for widget in dashboards[0].findall(LIBRARY + "widget")]
        self.assertEqual(sorted(sources), sorted([dashboard.SUPPLIER_PIVOT, dashboard.WEATHER_PIVOT]))
        self.assertEqual(set(pivots), set(sources), "every widget reads a pivot shipped in the same container")

    def test_pivots_only_use_existing_cubes_and_levels(self):
        _, items = xdata(dashboard.CONTAINER_CLASS, "Contents")
        levels = cube_levels()
        for pivot in items.findall(LIBRARY + "pivot"):
            with self.subTest(pivot=pivot.get("name")):
                self.assertIn(pivot.get("cubeName"), levels)
                self.assertIsNone(pivot.get("userMDX"), "no manual MDX: the pivot uses cube levels only")
                for tag in ("rowLevel", "columnLevel"):
                    for level in pivot.findall(LIBRARY + tag):
                        self.assertIn(level.get("spec"), levels[pivot.get("cubeName")])
                self.assertEqual([m.get("spec") for m in pivot.findall(LIBRARY + "measure")], ["[Measures].[%COUNT]"])

    def test_items_are_portable_between_systems(self):
        _, items = xdata(dashboard.CONTAINER_CLASS, "Contents")
        for item in items:
            with self.subTest(item=item.get("name")):
                for attribute in ("owner", "resource", "createdBy", "timeCreated", "lastAccessed"):
                    self.assertIn(item.get(attribute), (None, ""), attribute)
                self.assertIsNone(item.find(LIBRARY + "filterState"))
                self.assertNotIn("localDataSource", ET.tostring(item, encoding="unicode"))
                self.assertEqual(item.get("folderName"), "RushProof")

    def test_only_the_attributes_rushproof_sets_are_written(self):
        _, items = xdata(dashboard.CONTAINER_CLASS, "Contents")
        allowed = {
            "pivot": {"name", "folderName", "title", "cubeName"},
            "dashboard": {"name", "folderName", "title"},
            "widget": {"name", "type", "subtype", "title", "dataSource", "homeRowL", "homeColL", "colSpanL", "rowSpanL"},
            "rowLevel": {"spec"}, "columnLevel": {"spec"}, "measure": {"spec"},
        }
        for node in items.iter():
            tag = node.tag.rsplit("}", 1)[-1]
            if tag in allowed:
                with self.subTest(tag=tag, name=node.get("name") or node.get("spec")):
                    self.assertLessEqual(set(node.attrib), allowed[tag])

    def test_iris_steps_write_one_line_commands_and_the_documented_tokens(self):
        install = dashboard.INSTALL.read_text(encoding="utf-8")
        read = dashboard.READ.read_text(encoding="utf-8")
        self.assertIn('/tmp/RushProof.WarehouseDashboard.cls","ck"', install)
        self.assertEqual(read.count("__DASHBOARD__"), 1)
        for token in ("IS50_DASHBOARD_MISSING|", "IS50_DASHBOARD|", "IS50_WIDGET|", "IS50_PIVOT|", "IS50_CELL|",
                      "IS50_PIVOT_ERROR|", "IS50_DASHBOARD_READ"):
            self.assertIn(token, read)
        for line in (install + read).splitlines():
            self.assertRegex(line, r"^(set|write|for|halt)\b", "iris session runs one command line at a time")
        self.assertNotRegex(install + read, r"(?i)\bkill \^|\bdelete\b|%KillCube|zn ", "the steps only add and read")


class ParseAndReconcileTests(unittest.TestCase):
    def test_matching_dashboard_reports_two_metrics(self):
        parsed = dashboard.parse_session(session(CELLS, {"LOC-WARE-001": 1}))
        self.assertEqual(parsed["id"], "7")
        metrics = dashboard.reconcile(parsed, SHIPMENTS, WEATHER_ROWS, SUPPLIER_KPI, WEATHER_KPI)
        self.assertEqual(metrics["supplier_on_time"], {"on_time": 2, "shipments": 3, "suppliers": 2, "percent": 66.7})
        self.assertEqual(metrics["open_weather_advisories"], {"warehouse": "LOC-WARE-001", "count": 1})

    def test_day_rule_matches_the_cube_timing_method(self):
        counts = dashboard.supplier_reference(SHIPMENTS)
        self.assertEqual(counts["SUP-A"]["ONTIME"], 1, "later hour on the committed day is on time")
        self.assertEqual(counts["SUP-A"]["LATE"], 1)

    def test_any_difference_stops_with_its_source(self):
        cases = [
            ("dashboard vs SQL", session({**CELLS, ("SUP-B", "ONTIME"): 2}, {"LOC-WARE-001": 1}),
             SUPPLIER_KPI, WEATHER_KPI, "direct SCO query"),
            ("KPI vs SQL", session(CELLS, {"LOC-WARE-001": 1}),
             {**SUPPLIER_KPI, "values": [{"label": "SUP-A", "details": {"rawValue": 2, "baseValue": 2}},
                                         {"label": "SUP-B", "details": {"rawValue": 1, "baseValue": 1}}]},
             WEATHER_KPI, "Business KPI"),
            ("weather vs SQL", session(CELLS, {"LOC-WARE-001": 2}), SUPPLIER_KPI, WEATHER_KPI, "issue query"),
            ("weather KPI", session(CELLS, {"LOC-WARE-001": 1}), SUPPLIER_KPI,
             {**WEATHER_KPI, "values": [{"label": "LOC-WARE-001", "value": 0}]}, "Business KPI"),
            ("unknown timing", session({**CELLS, ("SUP-B", "EARLY"): 1}, {"LOC-WARE-001": 1}),
             SUPPLIER_KPI, WEATHER_KPI, "Unexpected delivery timing"),
            ("extra widget", session(CELLS, {"LOC-WARE-001": 1}, widgets=[
                ("SupplierTiming", dashboard.SUPPLIER_PIVOT), ("WeatherAdvisories", dashboard.WEATHER_PIVOT),
                ("Other", "RushProof/Other.pivot")]), SUPPLIER_KPI, WEATHER_KPI, "exactly the two"),
            ("wrong KPI", session(CELLS, {"LOC-WARE-001": 1}), {**SUPPLIER_KPI, "kpiName": "Other"},
             WEATHER_KPI, "identity"),
        ]
        for label, lines, supplier_kpi, weather_kpi, reason in cases:
            with self.subTest(label):
                with self.assertRaisesRegex(ValueError, reason):
                    dashboard.reconcile(dashboard.parse_session(lines), SHIPMENTS, WEATHER_ROWS, supplier_kpi, weather_kpi)

    def test_session_protocol_failures_are_specific(self):
        with self.assertRaisesRegex(dashboard.DashboardMissing, "No dashboard RushProof/Warehouse.dashboard in namespace USER"):
            dashboard.parse_session(["IS50_DASHBOARD_MISSING|RushProof/Warehouse.dashboard"], "USER")
        lines = session(CELLS, {"LOC-WARE-001": 1})
        for broken, reason in (
            ([line for line in lines if line != "IS50_DASHBOARD_READ"], "did not finish"),
            (lines[:-1] + [f"IS50_PIVOT_ERROR|{dashboard.WEATHER_PIVOT}|execute", "IS50_DASHBOARD_READ"], "pivot failed"),
            (lines[:-1] + [f"IS50_CELL|{dashboard.SUPPLIER_PIVOT}|SUP-A|LATE|1", "IS50_DASHBOARD_READ"], "Repeated"),
            ([line.replace("|1", "|1.5") if line.startswith("IS50_CELL") else line for line in lines], "exact count"),
            ([line.replace("|2", "|3") if line.startswith("IS50_DASHBOARD|") else line for line in lines], "widget count"),
        ):
            with self.subTest(reason=reason):
                with self.assertRaisesRegex(ValueError, reason):
                    dashboard.parse_session(broken)


OVERALL_KPI = {"kpiName": dashboard.SUPPLIER_KPI, "values": [
    {"label": "kpi", "value": 66.67, "details": {"rawValue": 2, "baseValue": 3}}]}


class OnTimeKpiTests(unittest.TestCase):
    def metrics(self):
        parsed = dashboard.parse_session(session(CELLS, {"LOC-WARE-001": 1}))
        return dashboard.reconcile(parsed, SHIPMENTS, WEATHER_ROWS, SUPPLIER_KPI, WEATHER_KPI)

    def test_numerator_and_denominator_agree_in_all_three_sources(self):
        receipt = dashboard.on_time_reconciliation(self.metrics(), SHIPMENTS, SUPPLIER_KPI, OVERALL_KPI)
        self.assertEqual((receipt["numerator"], receipt["denominator"], receipt["percent"]), (2, 3, 66.7))
        self.assertEqual(receipt["dashboard"], receipt["sql"])
        self.assertEqual(receipt["sql"], receipt["business_kpi"])
        self.assertIn("committed civil day", receipt["rule"])
        self.assertNotIn("external", receipt)

    def test_external_claim_is_reported_never_enforced(self):
        same = dashboard.on_time_reconciliation(self.metrics(), SHIPMENTS, SUPPLIER_KPI, OVERALL_KPI, "2/3")
        self.assertEqual(same["external"]["matches"], True)
        other = dashboard.on_time_reconciliation(self.metrics(), SHIPMENTS, SUPPLIER_KPI, OVERALL_KPI, "994/1667")
        self.assertEqual(other["external"], {"claim": "994/1667", "matches": False,
                                             "note": "Outside claim, compared only; its population and rule may differ."})
        with self.assertRaisesRegex(ValueError, "must look like"):
            dashboard.on_time_reconciliation(self.metrics(), SHIPMENTS, SUPPLIER_KPI, OVERALL_KPI, "59.6%")

    def test_overall_kpi_must_match_the_counts(self):
        for overall, reason in (
            ({**OVERALL_KPI, "values": [{"label": "kpi", "value": 70.0, "details": {"rawValue": 2, "baseValue": 3}}]}, "value 70.0"),
            ({**OVERALL_KPI, "values": [{"label": "kpi", "value": 66.67, "details": {"rawValue": 2, "baseValue": 4}}]}, "2/4"),
            ({**OVERALL_KPI, "kpiName": "Other"}, "one overall value"),
            ({**OVERALL_KPI, "values": []}, "one overall value"),
        ):
            with self.subTest(reason=reason):
                with self.assertRaisesRegex(ValueError, reason):
                    dashboard.on_time_reconciliation(self.metrics(), SHIPMENTS, SUPPLIER_KPI, overall)
        without_details = {**OVERALL_KPI, "values": [{"label": "kpi", "value": 66.7}]}
        self.assertEqual(dashboard.on_time_reconciliation(self.metrics(), SHIPMENTS, SUPPLIER_KPI, without_details)["numerator"], 2)

    def test_dashboard_sql_and_kpi_totals_must_be_identical(self):
        metrics = self.metrics()
        metrics["supplier_on_time"]["shipments"] = 4
        with self.assertRaisesRegex(ValueError, "On-time counts differ"):
            dashboard.on_time_reconciliation(metrics, SHIPMENTS, SUPPLIER_KPI, OVERALL_KPI)

    def test_sco_whole_percentage_keeps_the_more_precise_ratio_in_the_receipt(self):
        overall = {**OVERALL_KPI, "values": [{
            "label": "kpi", "value": 67, "details": {"rawValue": 2, "baseValue": 3},
        }]}
        receipt = dashboard.on_time_reconciliation(self.metrics(), SHIPMENTS, SUPPLIER_KPI, overall)
        self.assertEqual(receipt["business_kpi_overall"], 67)
        self.assertEqual(receipt["percent"], 66.7)


class SessionAndControlTests(unittest.TestCase):
    def fake(self, output, code=0):
        script = f"import sys; sys.stdout.write({output!r}); sys.exit({code})"
        return patch.object(dashboard, "container_command", return_value=["python3", "-c", script])

    def test_iris_errors_and_failed_sessions_keep_their_reason(self):
        with self.fake("SC>\n<SYNTAX>zDo+1^%DeepSee\n"):
            with self.assertRaisesRegex(ValueError, "IRIS reported <SYNTAX>"):
                dashboard.run_session(None, "c", "SC", "")
        with self.fake("", 3):
            with self.assertRaisesRegex(ValueError, "exited with 3"):
                dashboard.run_session(None, "c", "SC", "")
        with self.fake("SC>IS50_DASHBOARD_INSTALLED\n"):
            self.assertEqual(dashboard.run_session(None, "c", "SC", ""), ["IS50_DASHBOARD_INSTALLED"])

    def test_install_reports_a_compile_error(self):
        with patch.object(dashboard, "copy_source"), self.fake("\nIS50_DASHBOARD_LOAD_ERROR\n"):
            with self.assertRaisesRegex(ValueError, "could not compile"):
                dashboard.install(None, "c")

    def test_negative_control_requires_both_absences(self):
        missing = dashboard.DashboardMissing("absent")
        with patch.object(dashboard, "require_isolation"), patch.object(dashboard, "read_dashboard", side_effect=[missing, missing]):
            result = dashboard.negative_control(None, "c")
        self.assertTrue(result["passed"])
        self.assertEqual([row["namespace"] for row in result["negative_control"]], ["SC", "USER"])
        with patch.object(dashboard, "require_isolation"), patch.object(dashboard, "read_dashboard", side_effect=[missing, {"id": "1"}]):
            with self.assertRaisesRegex(ValueError, "Negative control failed"):
                dashboard.negative_control(None, "c")

    def test_command_line_reports_the_reason_and_exit_code(self):
        error = io.StringIO()
        with patch.object(dashboard, "docker_args", return_value=None), \
                patch.object(dashboard, "install_and_verify", side_effect=ValueError("Business KPI X is not installed")), \
                redirect_stderr(error):
            self.assertEqual(dashboard.main([]), 1)
        self.assertIn("Native warehouse dashboard not verified: Business KPI X is not installed", error.getvalue())
        with patch.object(dashboard, "docker_args", return_value=None), \
                patch.object(dashboard, "install_and_verify", return_value={"verified": True}) as run, \
                redirect_stdout(io.StringIO()):
            self.assertEqual(dashboard.main(["--compare-external", "994/1667"]), 0)
        self.assertEqual(run.call_args.args[-1], "994/1667")


if __name__ == "__main__":
    unittest.main()
