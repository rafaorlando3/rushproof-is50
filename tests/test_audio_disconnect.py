"""Portable unittest suite for POST /api/read-summary client disconnect handling (IS50-AUDIO-1829).

Designed to be installed in tests/test_audio_disconnect.py. Standard library only, zero open ports.
Instantiates serve_triage.handler_for(...) handlers directly without sockets, injects errors into
send_data, and mocks the audio synthesizers.

Covers:
  - BrokenPipeError and ConnectionResetError during final 200 audio/wav send_data:
      sets close_connection=True, returns cleanly, emits NO second response
  - Unrelated OSError (e.g. PermissionError) during send_data propagates untouched
  - Synthesis failure (RuntimeError and BrokenPipeError during synthesis) still returns 503 JSON
  - Subsequent request after disconnect succeeds (speech_slot semaphore intact)
  - Hosted voice budget is NOT refunded when disconnect occurs after synthesis (next request gets 429).
"""
from __future__ import annotations

import email.message
import io
import json
import unittest
from pathlib import Path
from unittest import mock

from scripts import serve_triage as ST

FAKE_WAV = b"RIFF\x24\x00\x00\x00WAVEfmt "


class _FakeConnection:
    def __init__(self) -> None:
        self._timeout = None

    def gettimeout(self):
        return self._timeout

    def settimeout(self, value) -> None:
        self._timeout = value


def _make_handler_class(*, voice_budget: int = 2):
    catalog = {"scenarios": []}
    return ST.handler_for(catalog, Path("."), voice_budget=voice_budget)


def _make_post_instance(handler_cls, body: dict, *, send_error: Exception | None = None):
    raw = json.dumps(body).encode("utf-8")
    headers = email.message.Message()
    headers["Content-Type"] = "application/json"
    headers["Content-Length"] = str(len(raw))

    handler = object.__new__(handler_cls)
    handler.path = "/api/read-summary"
    handler.headers = headers
    handler.rfile = io.BytesIO(raw)
    handler.connection = _FakeConnection()
    handler.close_connection = False

    calls: list[tuple[int, str, bytes]] = []

    def fake_send_data(status, content_type, payload, *, filename=None):
        calls.append((status, content_type, payload))
        if send_error is not None:
            raise send_error

    handler.send_data = fake_send_data
    return handler, calls


class TestAudioDisconnect(unittest.TestCase):
    """Contract tests for client disconnect during POST /api/read-summary audio/wav send."""

    def test_expected_disconnects_close_connection_without_second_response(self) -> None:
        handler_cls = _make_handler_class()
        for exc_cls in (BrokenPipeError, ConnectionResetError):
            with self.subTest(error=exc_cls.__name__):
                handler, calls = _make_post_instance(
                    handler_cls,
                    {"language": "en", "text": "Hold until receiving checks the lot."},
                    send_error=exc_cls("client closed socket"),
                )
                with mock.patch.object(ST, "synthesize_summary", return_value=FAKE_WAV):
                    handler.do_POST()

                self.assertTrue(handler.close_connection, "disconnect must mark close_connection=True")
                self.assertEqual(len(calls), 1, "must not send a second response after disconnect")
                self.assertEqual(calls[0][:2], (200, "audio/wav"))
                self.assertEqual(calls[0][2], FAKE_WAV)

    def test_unrelated_oserror_during_send_propagates(self) -> None:
        handler_cls = _make_handler_class()
        handler, calls = _make_post_instance(
            handler_cls,
            {"language": "en", "text": "Hold until receiving checks the lot."},
            send_error=PermissionError("unrelated write failure"),
        )
        with mock.patch.object(ST, "synthesize_summary", return_value=FAKE_WAV):
            with self.assertRaises(PermissionError):
                handler.do_POST()

        self.assertEqual(len(calls), 1)

    def test_synthesis_failure_still_returns_503_json(self) -> None:
        handler_cls = _make_handler_class()
        for exc in (RuntimeError("tts failed"), BrokenPipeError("pipe broke before send")):
            with self.subTest(error=type(exc).__name__):
                handler, calls = _make_post_instance(
                    handler_cls,
                    {"language": "en", "text": "Hold until receiving checks the lot."},
                )
                with mock.patch.object(ST, "synthesize_summary", side_effect=exc):
                    handler.do_POST()

                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0][0], 503)
                self.assertEqual(calls[0][1], "application/json")
                self.assertEqual(json.loads(calls[0][2]), {"status": "summary_voice_unavailable"})

    def test_subsequent_request_succeeds_after_disconnect(self) -> None:
        handler_cls = _make_handler_class()
        first, first_calls = _make_post_instance(
            handler_cls,
            {"language": "en", "text": "First audio request."},
            send_error=BrokenPipeError("tab closed"),
        )
        second, second_calls = _make_post_instance(
            handler_cls,
            {"language": "en", "text": "Second audio request."},
        )
        with mock.patch.object(ST, "synthesize_summary", return_value=FAKE_WAV):
            first.do_POST()
            second.do_POST()

        self.assertTrue(first.close_connection)
        self.assertEqual(len(first_calls), 1)
        self.assertFalse(second.close_connection)
        self.assertEqual(second_calls, [(200, "audio/wav", FAKE_WAV)])

    def test_hosted_voice_budget_not_refunded_on_disconnect(self) -> None:
        voice = next(iter(ST.GPT_VOICES))
        handler_cls = _make_handler_class(voice_budget=1)
        first, first_calls = _make_post_instance(
            handler_cls,
            {"language": "en", "text": "Hosted voice first attempt.", "voice": voice},
            send_error=ConnectionResetError("client reset"),
        )
        second, second_calls = _make_post_instance(
            handler_cls,
            {"language": "en", "text": "Hosted voice second attempt.", "voice": voice},
        )
        with (
            mock.patch.object(ST, "gpt_voice_available", return_value=True),
            mock.patch.object(ST, "synthesize_gpt_summary", return_value=FAKE_WAV) as mock_gpt,
        ):
            first.do_POST()
            second.do_POST()

        self.assertEqual(mock_gpt.call_count, 1, "budget must not be refunded after disconnect")
        self.assertTrue(first.close_connection)
        self.assertEqual(len(first_calls), 1)
        self.assertEqual(len(second_calls), 1)
        self.assertEqual(second_calls[0][0], 429)
        self.assertEqual(json.loads(second_calls[0][2]), {"status": "summary_voice_budget"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
