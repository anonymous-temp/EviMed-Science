"""Ask the control plane for a clinical evidence synthesis and its candidate references."""

import json
import urllib.error
import urllib.request

import public_sources


TOOL = {
    "name": "evidence_answer",
    "description": (
        "Ask EviMed AI-ReAct for an evidence synthesis on one self-contained, de-identified clinical "
        "or research question. Generalize the question first. Exclude personal identifiers, patient "
        "records, uploaded files, workspace content, credentials and chat history. The answer and its "
        "numbered references are leads: verify original publications before citing their findings."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {"question": {"type": "string", "minLength": 1, "maxLength": 2000}},
        "required": ["question"],
        "additionalProperties": False,
    },
}

MAX_RESPONSE_BYTES = 2 * 1024 * 1024
# The gateway's default budget is 150 s; DSH's MCP deadline is 180 s.
TIMEOUT_SECONDS = 155
UPSTREAM_ERROR_CODES = frozenset({
    "ai_react_credential_rejected", "ai_react_generation_failed", "ai_react_generation_partial",
    "ai_react_invalid_input", "ai_react_invalid_stream", "ai_react_question_invalid", "ai_react_rate_limited",
    "ai_react_response_too_large", "ai_react_stream_truncated", "ai_react_timeout",
    "ai_react_unavailable", "ai_react_unconfigured",
})


def normalize_arguments(arguments):
    if not isinstance(arguments, dict) or not isinstance(arguments.get("question"), str):
        return arguments  # Leave missing fields and types to the common MCP schema check.
    question = arguments["question"]
    if any((ord(ch) < 32 and ch not in "\n\t") or 127 <= ord(ch) <= 159 for ch in question):
        raise ValueError("The question contains a control character.")
    return {**arguments, "question": question.strip()}


def ask(question):
    gateway = public_sources._gateway_settings()
    if gateway is None:
        raise public_sources.PublicSourceError("public_source_gateway_unconfigured", "The evidence gateway is unavailable.")
    gateway_url, token = gateway
    request = urllib.request.Request(
        gateway_url,
        data=json.dumps({"mode": "evidence_answer", "question": question}, ensure_ascii=False).encode("utf-8", "backslashreplace"),
        headers={"accept": "application/json", "content-type": "application/json", "authorization": "Bearer " + token},
        method="POST",
    )
    try:
        with public_sources._OPENER.open(request, timeout=TIMEOUT_SECONDS) as response:
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.HTTPError as error:
        code = "evidence_answer_gateway_error"
        with error:
            status = error.code
            try:
                envelope = json.loads(error.read(8192))
                cause = envelope.get("error") if isinstance(envelope, dict) else None
                upstream_code = cause.get("code") if isinstance(cause, dict) else None
                if isinstance(upstream_code, str) and upstream_code in UPSTREAM_ERROR_CODES:
                    code = upstream_code
            except (ValueError, RecursionError):
                pass
        raise public_sources.PublicSourceError(
            code, "The evidence gateway returned HTTP %d." % status,
        ) from error
    except (TimeoutError, urllib.error.URLError, OSError) as error:
        raise public_sources.PublicSourceError("evidence_answer_unavailable", "The evidence gateway was unreachable.") from error
    if len(raw) > MAX_RESPONSE_BYTES:
        raise public_sources.PublicSourceError("evidence_answer_response_invalid", "The evidence answer exceeded the response limit.")
    try:
        result = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError) as error:
        raise public_sources.PublicSourceError("evidence_answer_response_invalid", "The evidence gateway returned invalid JSON.") from error
    if (not isinstance(result, dict) or result.get("source") != "evimed-ai-react"
            or not isinstance(result.get("answer"), str) or not result["answer"].strip()
            or not isinstance(result.get("references"), list) or not all(isinstance(ref, dict) for ref in result["references"])):
        raise public_sources.PublicSourceError("evidence_answer_response_invalid", "The evidence gateway returned an incomplete answer.")
    return {"answer": result["answer"], "references": result["references"], "source": result["source"]}
