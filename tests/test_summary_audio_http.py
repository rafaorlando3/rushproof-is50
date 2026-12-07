import http.client
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import threading
import unittest
from unittest.mock import patch

from scripts import serve_triage


class SummaryAudioHTTPTests(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(
            ("127.0.0.1", 0), serve_triage.handler_for({"scenarios": []}, Path("operator"), voice_budget=2),
        )
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01})
        self.thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.thread.join)
        self.addCleanup(self.server.shutdown)

    def post(self, payload, extra_headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        try:
            headers = {"Content-Type": "application/json", **(extra_headers or {})}
            connection.request("POST", "/api/read-summary", json.dumps(payload), headers)
            response = connection.getresponse()
            return response.status, response.getheader("Content-Type"), response.read()
        finally:
            connection.close()

    def voices(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        try:
            connection.request("GET", "/api/summary-voices")
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            return json.loads(response.read())
        finally:
            connection.close()

    def test_summary_audio_uses_the_requested_locale_and_returns_wave(self):
        wave = b"RIFF" + b"0" * 4 + b"WAVE" + b"0" * 50
        with patch.object(serve_triage, "synthesize_summary", return_value=wave) as speech:
            response = self.post({"language": "pt-BR", "text": "  Mantenha a cesta bloqueada.\n  Confira a remessa.  "})
        self.assertEqual(response, (200, "audio/wav", wave))
        speech.assert_called_once_with("pt-BR", "Mantenha a cesta bloqueada. Confira a remessa.")

    def test_rejects_cross_site_or_invalid_input_before_synthesis(self):
        with patch.object(serve_triage, "synthesize_summary") as speech:
            self.assertEqual(self.post({"language": "en", "text": "Text"}, {"Sec-Fetch-Site": "cross-site"})[0], 403)
            for payload in (
                {"language": "en", "text": "x" * 901},
                {"language": "fr", "text": "Text"},
                {"language": "en", "text": ""},
                {"language": "en", "text": "Text", "extra": "field"},
            ):
                self.assertEqual(self.post(payload)[0], 400)
        speech.assert_not_called()

    def test_unavailable_voice_provides_status_without_process_details(self):
        with patch.object(serve_triage, "synthesize_summary", side_effect=OSError("local process detail")):
            status, content_type, payload = self.post({"language": "es", "text": "Mantén la cesta retenida."})
        self.assertEqual((status, content_type), (503, "application/json"))
        self.assertEqual(json.loads(payload), {"status": "summary_voice_unavailable"})

    def test_hosted_voice_requires_availability_and_explicit_valid_choice(self):
        request = {"language": "pt-BR", "text": "Mantenha a cesta bloqueada.", "voice": "marin"}
        wave = b"RIFF" + b"0" * 4 + b"WAVE" + b"0" * 50
        with (
            patch.object(serve_triage, "gpt_voice_available", return_value=False) as availability,
            patch.object(serve_triage, "synthesize_gpt_summary", return_value=wave) as speech,
            patch.object(serve_triage, "synthesize_summary") as device,
        ):
            self.assertEqual(self.post(request)[0], 503)
            availability.return_value = True
            self.assertEqual(self.post({**request, "voice": "custom-voice"})[0], 400)
            speech.assert_not_called()
            result = self.post(request)
        self.assertEqual(result, (200, "audio/wav", wave))
        speech.assert_called_once_with("pt-BR", "Mantenha a cesta bloqueada.", "marin")
        device.assert_not_called()

    def test_hosted_attempts_are_bounded_and_the_device_path_remains_available(self):
        local = {"language": "en", "text": "Keep the basket on hold."}
        hosted = {**local, "voice": "marin"}
        wave = b"RIFF" + b"0" * 4 + b"WAVE" + b"0" * 50
        with (
            patch.object(serve_triage, "gpt_voice_available", return_value=True),
            patch.object(
                serve_triage, "synthesize_gpt_summary", side_effect=[RuntimeError("provider offline"), wave],
            ) as speech,
            patch.object(serve_triage, "synthesize_summary", return_value=wave) as device,
        ):
            self.assertEqual(self.voices(), {"available": True, "default": "cedar",
                                             "voices": ["cedar", "marin", "coral"]})
            self.assertEqual(self.post({**hosted, "language": "invalid"})[0], 400)
            self.assertEqual(self.post(hosted)[0], 503)
            self.assertTrue(self.voices()["available"])
            self.assertEqual(self.post(hosted)[0], 200)
            self.assertEqual(self.voices(), {"available": False, "default": None, "voices": []})
            status, _, body = self.post(hosted)
            self.assertEqual((status, json.loads(body)), (429, {"status": "summary_voice_budget"}))
            self.assertEqual(self.post(local), (200, "audio/wav", wave))
        self.assertEqual(speech.call_count, 2)
        device.assert_called_once_with("en", "Keep the basket on hold.")

    def test_busy_speech_does_not_reserve_an_extra_hosted_attempt(self):
        entered = threading.Event()
        release = threading.Event()
        results = []
        hosted = {"language": "en", "text": "Keep the basket on hold.", "voice": "marin"}
        wave = b"RIFF" + b"0" * 4 + b"WAVE" + b"0" * 50

        def provider(*_args):
            entered.set()
            if not release.wait(3):
                raise TimeoutError("test did not release the speech slot")
            return wave

        with (
            patch.object(serve_triage, "gpt_voice_available", return_value=True),
            patch.object(serve_triage, "synthesize_gpt_summary", side_effect=provider) as speech,
        ):
            first = threading.Thread(target=lambda: results.append(self.post(hosted)))
            first.start()
            try:
                self.assertTrue(entered.wait(2))
                status, _, body = self.post(hosted)
                self.assertEqual((status, json.loads(body)), (503, {"status": "summary_busy"}))
                self.assertTrue(self.voices()["available"])
            finally:
                release.set()
                first.join(timeout=3)
            self.assertEqual(results, [(200, "audio/wav", wave)])
            self.assertEqual(self.post(hosted)[0], 200)
            self.assertEqual(self.post(hosted)[0], 429)
        self.assertEqual(speech.call_count, 2)
