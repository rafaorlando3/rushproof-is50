"""Decision-card prioritisation: fixed rule versus a server-configured model.

Owner: Claude (IS50-V1). Standard library only.

``prioritize(scenario, model_command=None, timeout_seconds=5.0)`` returns
``{"mode", "action_id", "evidence_ids", "latency_ms"}``.

* ``deterministic``: no model configured. The candidate with the lowest
  ``priority`` wins (ties broken by ``id``) and carries its own evidence.
* ``live``: the model answered with a valid choice.
* ``fallback``: a model was configured but timed out, was unavailable, exited
  with an error or returned anything other than a valid choice. The
  deterministic answer is returned immediately.

The model is an argv vector configured on the server (a string is split with
``shlex``; no shell is ever used). It receives one JSON document on stdin with
the scenario's evidence and the allowed intents, and must print exactly
``{"action_id": str, "evidence_ids": [str, ...]}``: ``action_id`` must be one
of the candidates and ``evidence_ids`` must be unique and equal, as a set, to
the evidence required by that candidate. Nothing secret is placed in the
payload; credentials, if any, stay in the server's environment.
"""

from __future__ import annotations

import argparse
import json
import math
import shlex
import subprocess
import sys
import time

__all__ = ["decode_model_json", "prioritize", "MAX_RESPONSE_BYTES"]

MAX_RESPONSE_BYTES = 64 * 1024


def _check_ids(values, field):
    if not isinstance(values, list) or not all(isinstance(v, str) and v for v in values):
        raise ValueError(f"{field} must be a list of non-empty strings")
    if len(set(values)) != len(values):
        raise ValueError(f"{field} contains duplicate ids")
    return values


def _validate(scenario):
    if not isinstance(scenario, dict):
        raise ValueError("scenario must be an object")
    for key in ("id", "title", "focus"):
        if not isinstance(scenario.get(key), str):
            raise ValueError(f"scenario.{key} must be a string")
    evidence = scenario.get("evidence")
    if not isinstance(evidence, list):
        raise ValueError("scenario.evidence must be a list")
    evidence_ids = []
    for item in evidence:
        if not isinstance(item, dict) or not all(isinstance(item.get(k), str) for k in ("id", "label", "detail")):
            raise ValueError("each evidence needs string id, label and detail")
        evidence_ids.append(item["id"])
    _check_ids(evidence_ids, "evidence ids")
    known = set(evidence_ids)
    candidates = scenario.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        raise ValueError("scenario.candidates must be a non-empty list")
    for item in candidates:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]:
            raise ValueError("each candidate needs a non-empty string id")
        if not isinstance(item.get("label"), str):
            raise ValueError(f"candidate {item['id']}: label must be a string")
        priority = item.get("priority")
        if isinstance(priority, bool) or not isinstance(priority, (int, float)) or not math.isfinite(priority):
            raise ValueError(f"candidate {item['id']}: priority must be a finite number")
        required = _check_ids(item.get("evidence_ids"), f"candidate {item['id']} evidence_ids")
        if not set(required) <= known:
            raise ValueError(f"candidate {item['id']} cites unknown evidence")
    _check_ids([c["id"] for c in candidates], "candidate ids")
    return {c["id"]: c for c in candidates}


def _baseline(candidates):
    best = min(candidates.values(), key=lambda c: (c["priority"], c["id"]))
    return best["id"], list(best["evidence_ids"])


def _payload(scenario):
    return {
        "scenario_id": scenario["id"],
        "title": scenario["title"],
        "focus": scenario["focus"],
        "evidence": [
            {"id": e["id"], "label": e["label"], "detail": e["detail"]} for e in scenario["evidence"]
        ],
        "allowed_intents": [
            {"action_id": c["id"], "label": c["label"], "required_evidence_ids": list(c["evidence_ids"])}
            for c in scenario["candidates"]
        ],
        "response_format": {"action_id": "one allowed action_id", "evidence_ids": "its required_evidence_ids"},
    }


def _argv(model_command):
    if isinstance(model_command, str):
        argv = shlex.split(model_command)
    elif isinstance(model_command, (list, tuple)) and all(isinstance(a, str) for a in model_command):
        argv = list(model_command)
    else:
        raise ValueError("model_command must be a string or a list of strings")
    if not argv:
        raise ValueError("model_command is empty")
    return argv


def decode_model_json(raw):
    """Decode a model response without letting a later field replace an earlier one."""
    def unique_object(pairs):
        obj = {}
        for key, value in pairs:
            if key in obj:
                raise ValueError("Duplicate model response field")
            obj[key] = value
        return obj

    return json.loads(raw, object_pairs_hook=unique_object)


def _parse(stdout, candidates):
    """Return (action_id, evidence_ids) or None if the answer is not acceptable."""
    if len(stdout) > MAX_RESPONSE_BYTES:
        return None
    try:
        answer = decode_model_json(stdout.decode("utf-8"))
    except (ValueError, RecursionError):
        return None
    if not isinstance(answer, dict) or set(answer) != {"action_id", "evidence_ids"}:
        return None
    action_id, evidence_ids = answer["action_id"], answer["evidence_ids"]
    if not isinstance(action_id, str) or action_id not in candidates:
        return None
    if not isinstance(evidence_ids, list) or not all(isinstance(e, str) for e in evidence_ids):
        return None
    required = candidates[action_id]["evidence_ids"]
    if len(set(evidence_ids)) != len(evidence_ids) or set(evidence_ids) != set(required):
        return None
    return action_id, list(required)


def prioritize(scenario, model_command=None, timeout_seconds=5.0):
    """Choose the decision-card action; see the module docstring."""
    started = time.perf_counter()
    candidates = _validate(scenario)
    action_id, evidence_ids = _baseline(candidates)

    def result(mode, action, evidence):
        latency = int(round((time.perf_counter() - started) * 1000))
        return {"mode": mode, "action_id": action, "evidence_ids": evidence, "latency_ms": latency}

    if model_command is None:
        return result("deterministic", action_id, evidence_ids)
    if isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, (int, float)) \
            or not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
        raise ValueError("timeout_seconds must be a positive finite number")
    argv = _argv(model_command)
    try:
        completed = subprocess.run(
            argv,
            input=json.dumps(_payload(scenario)).encode("utf-8"),
            capture_output=True,
            timeout=timeout_seconds,
            shell=False,
            check=False,
        )
    except (subprocess.TimeoutExpired, OSError):
        return result("fallback", action_id, evidence_ids)
    if completed.returncode != 0:
        return result("fallback", action_id, evidence_ids)
    parsed = _parse(completed.stdout, candidates)
    if parsed is None:
        return result("fallback", action_id, evidence_ids)
    return result("live", *parsed)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Prioritise a decision card (rule or model).")
    parser.add_argument("scenario", help="path to the scenario JSON")
    parser.add_argument("--model-command", default=None, help="server-side model argv (no shell)")
    parser.add_argument("--timeout", type=float, default=5.0, help="model timeout in seconds")
    args = parser.parse_args(argv)
    with open(args.scenario, encoding="utf-8") as handle:
        scenario = json.load(handle)
    print(json.dumps(prioritize(scenario, args.model_command, args.timeout), sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
