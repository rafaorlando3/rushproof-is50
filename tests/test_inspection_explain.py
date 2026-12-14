"""Explanation must remain opt-in and sit behind receipt verification."""
import io
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch

from scripts import verify_inspection as cli


class InspectionExplanationTests(unittest.TestCase):
    args = ["--snapshot", "snapshot.json", "--policy", "strict", "--portfolio", "RushProof"]

    def test_requires_explicit_receipt(self):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err), self.assertRaises(SystemExit) as caught:
            cli.main(self.args + ["--explain"])
        self.assertEqual(caught.exception.code, 2)
        self.assertIn("--explain requires --verify", err.getvalue())
        self.assertEqual(out.getvalue(), "")

    def test_no_decision_on_failed_verification(self):
        out, err = io.StringIO(), io.StringIO()
        with patch.object(cli, "read_json", return_value={}), patch.object(
            cli, "checked_receipt", side_effect=ValueError("Receipt mismatch")
        ), patch.object(cli, "decision") as project, redirect_stdout(out), redirect_stderr(err):
            code = cli.main(self.args + ["--verify", "test.json", "--explain"])
        self.assertEqual(code, 1)
        project.assert_not_called()
        self.assertEqual(out.getvalue(), "")
        self.assertIn("Inspection refused", err.getvalue())

    def test_only_project_verified_result(self):
        submitted, snapshot, verified, facts = (object() for _ in range(4))
        out = io.StringIO()
        with patch.object(cli, "read_json", side_effect=[submitted, snapshot]), patch.object(
            cli, "checked_receipt", return_value=verified
        ) as check, patch.object(cli, "decision", return_value=facts) as project, patch.object(
            cli, "render", return_value="simulation"
        ) as render, redirect_stdout(out):
            code = cli.main(self.args + ["--verify", "test.json", "--explain"])
        self.assertIs(check.call_args.kwargs["submitted"], submitted)
        self.assertIs(check.call_args.args[0], snapshot)
        project.assert_called_once_with(verified)
        render.assert_called_once_with(facts)
        self.assertEqual(code, 0)
        self.assertEqual(out.getvalue(), "simulation\n")
