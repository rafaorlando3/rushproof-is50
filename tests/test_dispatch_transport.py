"""Synthetic transport-integrity tests for sco.terminal.TerminalSQLClient (IS50-INTEGRIDADE-0133).

Mocks subprocess.run and verify_target so neither Docker nor IRIS is ever executed.
Uses synthetic data only and never alters production client or UI code.
"""

from __future__ import annotations

import json
import subprocess
import tempfile
import unittest
from unittest import mock

from rushproof.dispatch_check import build_dispatch
from sco.client import SCONativeError, SCOSchemaError
from sco.terminal import (
    IN_CONTAINER_MARKER,
    TerminalConfig,
    TerminalSQLClient,
    WORKSPACE,
    _DONE,
    _ROW,
    verify_target,
)


def _completed(stdout: str, *, returncode: int = 0, stderr: str = "") -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess(
        args=["docker", "exec", "iris"],
        returncode=returncode,
        stdout=stdout,
        stderr=stderr,
    )


def _frame(rows: list[dict], *, done_counts: list[int | str] | None = None, extra_lines: list[str] = ()) -> str:
    lines = [f"{_ROW}{json.dumps(r)}" for r in rows]
    lines.extend(extra_lines)
    if done_counts is None:
        done_counts = [len(rows)]
    for count in done_counts:
        lines.append(f"{_DONE}{count}")
    return "\n".join(lines) + ("\n" if lines else "")


class VerifyTargetTests(unittest.TestCase):
    def test_docker_target_verified_with_isolated_label(self) -> None:
        cfg = TerminalConfig("test-ctx", container="is50-synth")
        fake_run = mock.Mock(return_value=_completed(f"{WORKSPACE}\n"))
        verify_target(cfg, run=fake_run)
        fake_run.assert_called_once()

    def test_docker_target_rejected_on_wrong_label_or_nonzero(self) -> None:
        cfg = TerminalConfig("test-ctx", container="wrong-box")
        for res in (_completed("other-workspace\n"), _completed(f"{WORKSPACE}\n", returncode=1)):
            with self.assertRaises(SCOSchemaError):
                verify_target(cfg, run=mock.Mock(return_value=res))

    def test_local_target_verified_and_rejected_without_marker(self) -> None:
        cfg = TerminalConfig.in_container()
        with tempfile.TemporaryDirectory() as tmpdir:
            env = {IN_CONTAINER_MARKER: WORKSPACE, "ISC_PACKAGE_INSTALLDIR": tmpdir}
            verify_target(cfg, environ=env, which=lambda cmd: "/usr/bin/iris" if cmd == "iris" else None)

            with self.assertRaises(SCOSchemaError):
                verify_target(cfg, environ={"ISC_PACKAGE_INSTALLDIR": tmpdir}, which=lambda _: "/usr/bin/iris")


class TerminalSQLClientTransportTests(unittest.TestCase):
    def _make_client(self) -> TerminalSQLClient:
        cfg = TerminalConfig("synth-ctx", container="is50-synth")
        with mock.patch("sco.terminal.verify_target") as vt:
            client = TerminalSQLClient(cfg)
            vt.assert_called_once_with(cfg)
        return client

    def test_clean_result_returns_all_rows(self) -> None:
        client = self._make_client()
        expected = [
            {"po_id": "SYNTH-PO-1", "sku": "PART001", "quantity": 440},
            {"po_id": "SYNTH-PO-2", "sku": "PART001", "quantity": 210},
        ]
        with mock.patch("sco.terminal.subprocess.run", return_value=_completed(_frame(expected))) as run_mock:
            rows = client.query("SELECT po_id, sku, quantity FROM SC_Data.Synthetic WHERE warehouse = ?", ["LOC-SYNTH"])
        self.assertEqual(rows, expected)
        run_mock.assert_called_once()

    def test_valid_empty_result_returns_empty_list(self) -> None:
        client = self._make_client()
        with mock.patch("sco.terminal.subprocess.run", return_value=_completed(_frame([]))):
            rows = client.query("SELECT po_id FROM SC_Data.Synthetic")
        self.assertEqual(rows, [])

    def test_rejects_missing_done_marker_no_partial_leak(self) -> None:
        client = self._make_client()
        partial = _frame([{"po_id": "SYNTH-PO-1"}], done_counts=[])
        with mock.patch("sco.terminal.subprocess.run", return_value=_completed(partial)):
            with self.assertRaises(SCONativeError) as ctx:
                client.query("SELECT po_id FROM SC_Data.Synthetic")
        self.assertEqual(ctx.exception.code, "SCO_TERMINAL_SQL_ERROR")

    def test_rejects_repeated_done_marker(self) -> None:
        client = self._make_client()
        repeated = _frame([{"po_id": "SYNTH-PO-1"}], done_counts=[1, 1])
        with mock.patch("sco.terminal.subprocess.run", return_value=_completed(repeated)):
            with self.assertRaises(SCONativeError) as ctx:
                client.query("SELECT po_id FROM SC_Data.Synthetic")
        self.assertEqual(ctx.exception.code, "SCO_TERMINAL_SQL_ERROR")

    def test_rejects_wrong_done_count(self) -> None:
        client = self._make_client()
        mismatch = _frame([{"po_id": "SYNTH-PO-1"}], done_counts=[2])
        with mock.patch("sco.terminal.subprocess.run", return_value=_completed(mismatch)):
            with self.assertRaises(SCONativeError) as ctx:
                client.query("SELECT po_id FROM SC_Data.Synthetic")
        self.assertEqual(ctx.exception.code, "SCO_TERMINAL_SQL_ERROR")

    def test_rejects_broken_json_row(self) -> None:
        client = self._make_client()
        broken = f"{_ROW}{{\"po_id\": \"SYNTH-PO-1\", bad}}\n{_DONE}1\n"
        with mock.patch("sco.terminal.subprocess.run", return_value=_completed(broken)):
            with self.assertRaises(json.JSONDecodeError):
                client.query("SELECT po_id FROM SC_Data.Synthetic")

    def test_rejects_nonzero_exit_status(self) -> None:
        client = self._make_client()
        ok_stdout = _frame([{"po_id": "SYNTH-PO-1"}])
        with mock.patch("sco.terminal.subprocess.run", return_value=_completed(ok_stdout, returncode=1, stderr="killed")):
            with self.assertRaises(SCONativeError) as ctx:
                client.query("SELECT po_id FROM SC_Data.Synthetic")
        self.assertEqual(ctx.exception.code, "SCO_TERMINAL_SQL_ERROR")

    def test_rejects_explicit_iris_error_line_even_with_zero_exit(self) -> None:
        client = self._make_client()
        with_err = _frame([{"po_id": "SYNTH-PO-1"}], extra_lines=["<SYNTAX>zMain+3^%SQL"])
        with mock.patch("sco.terminal.subprocess.run", return_value=_completed(with_err, returncode=0)):
            with self.assertRaises(SCONativeError) as ctx:
                client.query("SELECT po_id FROM SC_Data.Synthetic")
        self.assertEqual(ctx.exception.code, "SCO_TERMINAL_SQL_ERROR")

    def test_rejects_non_select_without_invoking_subprocess(self) -> None:
        client = self._make_client()
        with mock.patch("sco.terminal.subprocess.run") as run_mock:
            with self.assertRaises(ValueError):
                client.query("DELETE FROM SC_Data.PurchaseOrder")
        run_mock.assert_not_called()

    def test_matching_final_count_alone_does_not_certify_semantic_completeness(self):
        client = self._make_client()
        # The wire parser correctly accepts a well-formed, empty result.
        with mock.patch("sco.terminal.subprocess.run", return_value=_completed(_frame([]))):
            self.assertEqual(client.query("SELECT uid FROM SC_Data.SupplyShipmentLine"), [])

        # The independent order query says one shipment link exists.
        po_rows = [
            {
                "po_id": "SYNTH-PO-99",
                "supplier_id": "SUP-SYNTH",
                "warehouse_id": "LOC-SYNTH",
                "due": "2026-12-11",
                "line_id": "SYNTH-PO-99-10",
                "line_po_id": "SYNTH-PO-99",
                "line_number": 10,
                "sku": "PART001",
                "quantity": 100, "due_count": 1, "order_line_count": 1,
                "legs_by_order": 1, "legs_by_line": 1,
            }
        ]
        # Recalculated DONE|0 after silent JOIN omission of the shipment leg:
        dropped_shipments_stdout = _frame([], done_counts=[0])

        with mock.patch(
            "sco.terminal.subprocess.run",
            side_effect=[
                _completed(_frame(po_rows, done_counts=[1])),
                _completed(dropped_shipments_stdout),
            ],
        ):
            with self.assertRaisesRegex(ValueError, "shipment lines in the database"):
                build_dispatch(client, "LOC-SYNTH", "2026-12-11", "PART001", {})


if __name__ == "__main__":
    unittest.main(verbosity=2)
