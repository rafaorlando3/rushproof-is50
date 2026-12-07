import json
import unittest
from unittest.mock import MagicMock, patch

from scripts import gpt_triage


class GPTTriageTests(unittest.TestCase):
    def test_requests_structured_output_without_storing_or_forwarding_the_key(self):
        payload = {"allowed_intents": [{"action_id": "check_shelf_life"}]}
        answer = {"action_id": "check_shelf_life", "evidence_ids": ["expiry"]}
        response = {"status": "completed", "output": [{
            "type": "message", "role": "assistant",
            "content": [{"type": "output_text", "text": json.dumps(answer)}],
        }]}
        with patch.object(gpt_triage, "urlopen") as open_request:
            open_request.return_value = MagicMock()
            open_request.return_value.__enter__.return_value.read.return_value = json.dumps(response)
            self.assertEqual(gpt_triage.select_action(payload, "fixture-key"), answer)
        request = open_request.call_args.args[0]
        body = json.loads(request.data)
        self.assertFalse(body["store"])
        self.assertEqual(body["text"]["format"]["schema"]["properties"]["action_id"]["enum"],
                         ["check_shelf_life"])
        self.assertEqual(json.loads(body["input"]), payload)
        self.assertNotIn(b"fixture-key", request.data)

    def test_incomplete_response_cannot_choose_an_action(self):
        with patch.object(gpt_triage, "urlopen") as open_request:
            open_request.return_value.__enter__.return_value.read.return_value = '{"status":"incomplete"}'
            with self.assertRaisesRegex(ValueError, "Incomplete"):
                gpt_triage.select_action({"allowed_intents": [{"action_id": "check_shelf_life"}]}, "fixture-key")

    def test_adapter_rejects_duplicate_keys_before_normalizing_model_output(self):
        raw = '{"action_id":"outside_catalog","action_id":"check_shelf_life","evidence_ids":["expiry"]}'
        envelope = {"status": "completed", "output": [{
            "type": "message", "role": "assistant",
            "content": [{"type": "output_text", "text": raw}],
        }]}
        with patch.object(gpt_triage, "urlopen") as open_request:
            open_request.return_value.__enter__.return_value.read.return_value = json.dumps(envelope)
            with self.assertRaisesRegex(ValueError, "Duplicate"):
                gpt_triage.select_action({"allowed_intents": [{"action_id": "check_shelf_life"}]}, "fixture-key")
