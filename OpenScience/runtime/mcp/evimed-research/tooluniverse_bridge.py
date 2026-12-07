#!/usr/bin/env python3
"""Optional ToolUniverse stdio transport through the workload-authenticated control plane."""
import hashlib
import json
import os
from pathlib import Path
import re
import urllib.error
import urllib.parse
import urllib.request

from execution_context import InvalidContext, validate_context
from immutable_capture import ImmutableCaptureError, managed_workspace, preserve
from server import NO_REDIRECT_OPENER, PROTOCOL_VERSION, _read_workload_token, _rpc_error, main, process_frame

MAX_RESPONSE_BYTES = 4 * 1024 * 1024
TOOL_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}")
CATALOGUE_DESCRIPTION = (
    "Use grep_tools to find public biomedical data on papers and citations, clinical guidelines, trials, "
    "drug labels and safety, clinical terminologies, pharmacogenomics, targets, variants, pathways, expression, "
    "protein structures, gene regulation, microbiome and sequencing studies, research grants, "
    "population health, and precomputed genetic evidence. "
    "The catalogue also includes statistical and clinical calculators for inline data."
)
GATEWAY_CODES = {"tooluniverse_upstream_unavailable", "tooluniverse_unavailable", "tooluniverse_busy",
                 "tooluniverse_rate_limited", "tooluniverse_request_invalid", "evimed_workload_token_invalid"}


class GatewayUnavailable(Exception):
    """A bounded, credential-free failure classification from the control plane."""
    def __init__(self, code, reason=None):
        self.code = code if code in GATEWAY_CODES else "tooluniverse_upstream_unavailable"
        # Only a refused request carries the gateway's sentence: it names the argument to correct, never a credential.
        self.reason = reason[:600] if self.code == "tooluniverse_request_invalid" and isinstance(reason, str) else None
        super().__init__(self.code)


def execution_failed(result):
    if result.get("isError"):
        return True
    # The sidecar can serialize a provider error as a JSON string in a successful MCP reply.
    value = result.get("structuredContent")
    if isinstance(value, dict) and value.keys() == {"result"}:
        value = value["result"]
    if value is None and isinstance(result.get("content"), list):
        value = "".join(item["text"] for item in result["content"] if isinstance(item, dict)
                        and item.get("type") == "text" and isinstance(item.get("text"), str))
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, RecursionError):
            return False
    return isinstance(value, dict) and (bool(value.get("error")) or value.get("status") in ("error", "failed"))


def with_capture(result, raw, arguments, context_valid):
    metadata = {"capture": None}
    tool_name = arguments.get("tool_name")
    if not context_valid:
        metadata["captureReason"] = "Invalid execution context."
    elif not isinstance(tool_name, str) or not TOOL_NAME.fullmatch(tool_name):
        metadata["captureReason"] = "Invalid capture tool name."
    else:
        try:
            # Retain the wire JSON, including the gateway's result envelope.
            request_json = json.dumps(arguments, sort_keys=True, separators=(",", ":")).encode()
            paths = preserve(managed_workspace(), Path(".evimed-sources/tooluniverse") / tool_name,
                             {"result.json": raw, "request.json": request_json})
            metadata["capture"] = {
                "path": paths["result.json"],
                "sha256": hashlib.sha256(raw).hexdigest(),
                "requestPath": paths["request.json"],
            }
        except (ImmutableCaptureError, OSError, RuntimeError, ValueError):
            metadata["captureReason"] = "The workspace could not preserve the ToolUniverse result."
    # MCP clients can project only content blocks into the model's context.
    content = result.get("content")
    if isinstance(content, list):
        return {**result, **metadata, "content": [*content, {"type": "text", "text": json.dumps(metadata)}]}
    return {**result, **metadata}


def call_gateway(body):
    url = os.environ.get("EVIMED_TOOLUNIVERSE_GATEWAY_URL", "")
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
        raise ValueError("ToolUniverse gateway is not configured")
    params = body.get("params")
    arguments = (params.get("arguments") if body["method"] == "tools/call"
                 and isinstance(params, dict) and params.get("name") == "execute_tool" else None)
    context_valid = True
    if isinstance(arguments, dict) and "__evimed_execution_context" in arguments:
        arguments = dict(arguments)
        try:
            validate_context(arguments.pop("__evimed_execution_context"))
        except InvalidContext:
            context_valid = False
        # Only the launch workspace and workload-authenticated gateway determine scope.
        body = {**body, "params": {**params, "arguments": arguments}}
    request = urllib.request.Request(url, data=json.dumps(body).encode(), headers={
        "Authorization": f"Bearer {_read_workload_token()}", "Content-Type": "application/json"})
    try:
        with NO_REDIRECT_OPENER.open(request, timeout=65) as response:
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.HTTPError as error:
        try:
            payload = json.loads(error.read(4097))
            code = payload.get("code") if isinstance(payload, dict) else None
            reason = payload.get("error") if isinstance(payload, dict) else None
        except (ValueError, OSError):
            code = reason = None
        finally:
            error.close()
        raise GatewayUnavailable(code, reason) from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise GatewayUnavailable("tooluniverse_upstream_unavailable") from None
    if len(raw) > MAX_RESPONSE_BYTES:
        raise ValueError("Scientific tool response is too large")
    payload = json.loads(raw)
    if not isinstance(payload, dict) or "result" not in payload:
        raise ValueError("Scientific tool response is unavailable")
    result = payload["result"]
    if isinstance(arguments, dict) and isinstance(result, dict) and not execution_failed(result):
        return with_capture(result, raw, arguments, context_valid)
    return result


def handle_request(request):
    if not isinstance(request, dict) or request.get("jsonrpc") != "2.0":
        return _rpc_error(None, -32600, "Invalid Request")
    if "id" not in request:
        return None
    request_id, method = request["id"], request.get("method")
    if method == "initialize":
        result = {"protocolVersion": PROTOCOL_VERSION, "capabilities": {"tools": {"listChanged": False}},
                  "serverInfo": {"name": "tooluniverse", "version": "1.0.0"}}
    elif method == "ping":
        result = {}
    elif method in {"tools/list", "tools/call"}:
        body = {"method": method}
        if "params" in request:
            body["params"] = request["params"]
        try:
            result = call_gateway(body)
            if method == "tools/list":
                for tool in result.get("tools", []):
                    if tool.get("name") in {"list_tools", "grep_tools"}:
                        tool["description"] = f"{tool.get('description', '')} {CATALOGUE_DESCRIPTION}".strip()
        except GatewayUnavailable as error:
            if method == "tools/list":
                return _rpc_error(request_id, -32000, error.code)
            if error.code == "tooluniverse_request_invalid":
                # The source is there; this request's arguments were refused. Say which, so the run corrects them.
                failed = {"status": "error", "errorCode": error.code,
                          "message": error.reason or "The request's arguments were refused.",
                          "next": "Call get_tool_info for this tool, then send execute_tool again with its parameter names and forms."}
            else:
                failed = {"status": "error", "errorCode": error.code,
                          "message": "The optional scientific source is unavailable; use other available sources."}
            result = {"isError": True, "structuredContent": failed,
                      "content": [{"type": "text", "text": json.dumps(failed)}]}
    else:
        return _rpc_error(request_id, -32601, "Method not found")
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


if __name__ == "__main__":
    raise SystemExit(main(handler=handle_request))
