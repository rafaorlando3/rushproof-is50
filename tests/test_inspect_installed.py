"""Synthetic unittest suite for scripts.inspect_installed.

Runs completely without Docker or /proof/runtime. Standard library only.
"""

from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import scripts.inspect_installed as mod


class InspectInstalledTests(unittest.TestCase):
    def _run_main(self, argv: list[str]) -> tuple[int, str, str]:
        out = io.StringIO()
        err = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = mod.main(argv)
        return code, out.getvalue(), err.getvalue()

    def _prepare_runtime(self, root: Path, payload: dict | None = None) -> Path:
        runtime = root / "runtime"
        runtime.mkdir()
        (runtime / "bootstrap-complete").write_text("ok\n", encoding="utf-8")
        data = payload if payload is not None else {"as_of": "2026-12-11", "orders": []}
        (runtime / "snapshot.json").write_text(json.dumps(data), encoding="utf-8")
        return runtime

    def test_default_runtime_path_is_fixed(self) -> None:
        self.assertEqual(mod.RUNTIME, Path("/proof/runtime"))

    def test_valid_installed_run_calls_installed_true_and_prints_only_render(self) -> None:
        for policy in ("strict", "inclusive"):
            for portfolio in ("RushProof", "FEFO"):
                with tempfile.TemporaryDirectory() as tmp:
                    runtime = self._prepare_runtime(Path(tmp), {"policy_hint": 1})
                    fake_receipt = {"schema": "inspection-v1", "policy": policy, "portfolio": portfolio}
                    fake_decision = {"policy": policy, "portfolio": portfolio}
                    rendered = f"PART004 lot hold simulation. {policy} {portfolio}."

                    with (
                        mock.patch.object(mod, "RUNTIME", runtime),
                        mock.patch.object(mod, "checked_receipt", return_value=fake_receipt) as m_checked,
                        mock.patch.object(mod, "decision", return_value=fake_decision) as m_dec,
                        mock.patch.object(mod, "render", return_value=rendered) as m_render,
                    ):
                        code, out, err = self._run_main(
                            ["--policy", policy, "--portfolio", portfolio]
                        )

                    self.assertEqual(code, 0)
                    self.assertEqual(out, rendered + "\n")
                    self.assertEqual(err, "")
                    m_checked.assert_called_once_with(
                        {"policy_hint": 1},
                        policy,
                        portfolio,
                        mod.read_json,
                        installed=True,
                    )
                    m_dec.assert_called_once_with(fake_receipt)
                    m_render.assert_called_once_with(fake_decision)

    def test_refuses_bootstrap_markers_missing_files_and_symlinks(self) -> None:
        scenarios = [
            "missing_runtime",
            "bootstrap_in_progress",
            "bootstrap_error",
            "bootstrap_error_dangling_symlink",
            "missing_bootstrap_complete",
            "missing_snapshot",
            "symlink_bootstrap_complete",
            "symlink_snapshot",
            "symlink_runtime_dir",
            "snapshot_is_dir",
        ]

        for name in scenarios:
            with self.subTest(scenario=name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                real_runtime = self._prepare_runtime(root)
                target_runtime = real_runtime

                if name == "missing_runtime":
                    target_runtime = root / "does-not-exist"
                elif name == "bootstrap_in_progress":
                    (real_runtime / "bootstrap-in-progress").write_text("1\n", encoding="utf-8")
                elif name == "bootstrap_error":
                    (real_runtime / "bootstrap-error").write_text("err\n", encoding="utf-8")
                elif name == "bootstrap_error_dangling_symlink":
                    (real_runtime / "bootstrap-error").symlink_to(root / "nonexistent-target")
                elif name == "missing_bootstrap_complete":
                    (real_runtime / "bootstrap-complete").unlink()
                elif name == "missing_snapshot":
                    (real_runtime / "snapshot.json").unlink()
                elif name == "symlink_bootstrap_complete":
                    other = root / "other-complete"
                    other.write_text("ok\n", encoding="utf-8")
                    (real_runtime / "bootstrap-complete").unlink()
                    (real_runtime / "bootstrap-complete").symlink_to(other)
                elif name == "symlink_snapshot":
                    other = root / "other-snap.json"
                    other.write_text("{}", encoding="utf-8")
                    (real_runtime / "snapshot.json").unlink()
                    (real_runtime / "snapshot.json").symlink_to(other)
                elif name == "symlink_runtime_dir":
                    link_dir = root / "runtime-link"
                    link_dir.symlink_to(real_runtime)
                    target_runtime = link_dir
                elif name == "snapshot_is_dir":
                    (real_runtime / "snapshot.json").unlink()
                    (real_runtime / "snapshot.json").mkdir()

                with (
                    mock.patch.object(mod, "RUNTIME", target_runtime),
                    mock.patch.object(mod, "checked_receipt") as m_checked,
                ):
                    code, out, err = self._run_main(
                        ["--policy", "strict", "--portfolio", "RushProof"]
                    )

                self.assertEqual(code, 1)
                self.assertEqual(out, "", "stdout must be empty on error")
                self.assertTrue(err.strip(), "stderr must contain a safe English message")
                self.assertNotIn(str(root), err, "stderr must not leak filesystem paths")
                self.assertNotIn("/proof/runtime", err, "stderr must not leak runtime path")
                self.assertNotIn("Traceback", err)
                m_checked.assert_not_called()

    def test_exceptions_never_leak_paths_data_or_exception_text(self) -> None:
        secret = "SECRET-TOKEN-98765 /private/path/snapshot.json"
        for target_attr in ("read_json", "checked_receipt", "decision", "render"):
            with self.subTest(failing=target_attr), tempfile.TemporaryDirectory() as tmp:
                runtime = self._prepare_runtime(Path(tmp))
                with (
                    mock.patch.object(mod, "RUNTIME", runtime),
                    mock.patch.object(mod, "checked_receipt", return_value={"ok": 1}),
                    mock.patch.object(mod, "decision", return_value={"ok": 1}),
                    mock.patch.object(mod, "render", return_value="ok"),
                    mock.patch.object(mod, target_attr, side_effect=ValueError(secret)),
                ):
                    code, out, err = self._run_main(
                        ["--policy", "strict", "--portfolio", "RushProof"]
                    )

                self.assertEqual(code, 1)
                self.assertEqual(out, "")
                self.assertEqual(
                    err.strip(),
                    "Inspection failed: could not verify the installed snapshot.",
                )
                self.assertNotIn("SECRET-TOKEN", err)
                self.assertNotIn("/private/path", err)
                self.assertNotIn("ValueError", err)

    def test_cli_rejects_extra_paths_or_missing_required_flags(self) -> None:
        bad_argvs = [
            [],
            ["--policy", "strict"],
            ["--portfolio", "RushProof"],
            ["--policy", "strict", "--portfolio", "RushProof", "--snapshot", "/tmp/s.json"],
            ["--policy", "strict", "--portfolio", "RushProof", "/tmp/extra"],
            ["--policy", "other", "--portfolio", "RushProof"],
            ["--policy", "strict", "--portfolio", "Other"],
        ]
        for argv in bad_argvs:
            with self.subTest(argv=argv):
                out = io.StringIO()
                err = io.StringIO()
                with (
                    contextlib.redirect_stdout(out),
                    contextlib.redirect_stderr(err),
                    self.assertRaises(SystemExit) as cm,
                ):
                    mod.main(argv)
                self.assertEqual(cm.exception.code, 2)
                self.assertEqual(out.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
