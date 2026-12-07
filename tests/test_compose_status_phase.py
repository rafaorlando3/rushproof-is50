"""The launcher's setup phase comes only from the markers the SCO bootstrap writes."""

from io import BytesIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import compose_status


class ComposeStatusPhaseTests(unittest.TestCase):
    def phase(self, markers, iris="ready", api=True):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for name, text in markers.items():
                (root / name).write_text(text)
            with patch.object(compose_status, "RUNTIME", root), \
                    patch.object(compose_status, "iris_state", return_value=iris), \
                    patch.object(compose_status, "panel_is_current", return_value=api):
                return compose_status.detailed_status(), compose_status.status()

    def test_each_phase_maps_to_one_marker_and_status_keeps_its_old_answer(self):
        cases = [
            ({}, "ready", True, "STARTING sco", "STARTING"),
            ({"bootstrap-in-progress": ""}, "ready", True, "STARTING data", "STARTING"),
            ({"bootstrap-complete": ""}, "starting", True, "STARTING panel", "STARTING"),
            ({"bootstrap-complete": ""}, "ready", False, "STARTING panel", "STARTING"),
            ({"bootstrap-complete": ""}, "ready", True, "READY", "READY"),
            ({"bootstrap-complete": ""}, "alert", True, "FAILED IRIS reports a system alert. Check docker compose logs rushproof.",
             "FAILED IRIS reports a system alert. Check docker compose logs rushproof."),
            ({"bootstrap-in-progress": "", "bootstrap-error": "import failed"}, "ready", True,
             "FAILED import failed", "FAILED import failed"),
        ]
        for markers, iris, api, detailed, plain in cases:
            with self.subTest(markers=sorted(markers), iris=iris, api=api):
                self.assertEqual(self.phase(markers, iris, api), (detailed, plain))


    def test_only_the_current_build_can_report_ready(self):
        source_sha = "a" * 64

        def response(url, body, status=200):
            stream = BytesIO(body)
            stream.status = status
            stream.geturl = lambda: url
            return stream

        origin = compose_status.PANEL_ORIGIN
        build_url = origin + compose_status.BUILD_ROUTE
        monday_url = origin + "/api/monday"
        identity = {"scope": "startup_source", "source_sha256": source_sha}
        cases = [
            ("valid", build_url, json.dumps(identity).encode(), 200, True),
            ("ordinary HTTP 200", build_url, b"<html>Other app</html>", 200, False),
            ("different build", build_url, json.dumps({**identity, "source_sha256": "b" * 64}).encode(), 200, False),
            ("redirected identity", origin + "/", json.dumps(identity).encode(), 200, False),
            ("Monday not healthy", build_url, json.dumps(identity).encode(), 503, False),
        ]
        for label, returned_url, body, monday_status, expected in cases:
            with self.subTest(label=label), \
                    patch.object(compose_status, "reviewer_manifest", return_value={"sha256": source_sha}), \
                    patch.object(compose_status, "urlopen", side_effect=[
                        response(returned_url, body), response(monday_url, b"{}", monday_status),
                    ]) as opened:
                self.assertEqual(compose_status.panel_is_current(), expected)
                self.assertEqual(opened.call_args_list[0].args, (build_url,))


if __name__ == "__main__":
    unittest.main()
