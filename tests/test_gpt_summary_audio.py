import base64
import io
import json
import time
import unittest
from unittest.mock import patch
import wave

from scripts import gpt_summary_audio


class FakeConnection:
    def __init__(self, events):
        self.events = iter(events)
        self.sent = []
        self.timeouts = []

    def send(self, message):
        self.sent.append(json.loads(message))

    def settimeout(self, timeout):
        self.timeouts.append(timeout)

    def recv(self):
        return json.dumps(next(self.events))


class GPTSummaryAudioTests(unittest.TestCase):
    def test_explicit_voice_and_locale_read_only_the_summary_and_return_valid_wav(self):
        sample = b"\x03\x00\x04\x00"
        connection = FakeConnection([
            {"type": "session.created"},
            {"type": "session.updated"},
            {"type": "response.output_audio.delta", "delta": base64.b64encode(sample).decode()},
            {"type": "response.done", "response": {"status": "completed"}},
        ])
        text = "Mantenha esta cesta bloqueada."
        output = gpt_summary_audio.render_realtime_wave(connection, "pt-BR", text, "marin", time.monotonic() + 10)
        session, message, response = connection.sent
        self.assertEqual(session["session"]["audio"]["output"]["voice"], "marin")
        self.assertIn("Brazilian Portuguese", session["session"]["instructions"])
        self.assertEqual(message["item"]["content"], [{"type": "input_text", "text": text}])
        self.assertEqual(response["response"]["output_modalities"], ["audio"])
        self.assertTrue(all(0 < value <= 10 for value in connection.timeouts))
        with wave.open(io.BytesIO(output), "rb") as decoded:
            self.assertEqual((decoded.getnchannels(), decoded.getsampwidth(), decoded.getframerate()), (1, 2, 24000))
            self.assertEqual(decoded.readframes(2), sample)

    def test_rejects_oversize_and_incomplete_audio(self):
        delta = {"type": "response.output_audio.delta", "delta": "AQACAA=="}
        ready = {"type": "session.updated"}
        completed = {"type": "response.done", "response": {"status": "completed"}}
        limit = time.monotonic() + 10
        with patch.object(gpt_summary_audio, "MAX_AUDIO_BYTES", 2):
            with self.assertRaisesRegex(ValueError, "output limit"):
                gpt_summary_audio.render_realtime_wave(FakeConnection([ready, delta]), "en", "Hold.", "cedar", limit)
        with self.assertRaisesRegex(RuntimeError, "incomplete"):
            gpt_summary_audio.render_realtime_wave(FakeConnection([ready, completed]), "en", "Hold.", "cedar", limit)
        incomplete = {**completed, "response": {"status": "incomplete"}}
        with self.assertRaisesRegex(RuntimeError, "incomplete"):
            gpt_summary_audio.render_realtime_wave(FakeConnection([ready, delta, incomplete]), "en", "Hold.", "cedar", limit)

    def test_rejects_expired_request_and_provider_error(self):
        with self.assertRaises(TimeoutError):
            gpt_summary_audio.render_realtime_wave(FakeConnection([]), "en", "Hold.", "cedar", time.monotonic() - 1)
        with self.assertRaisesRegex(RuntimeError, "Speech generation failed"):
            gpt_summary_audio.render_realtime_wave(
                FakeConnection([{"type": "error", "error": {"message": "private provider output"}}]),
                "en", "Hold.", "cedar", time.monotonic() + 10,
            )
