import hashlib
import importlib.util
from io import BytesIO
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
spec = importlib.util.spec_from_file_location("tooluniverse_bridge", ROOT / "tooluniverse_bridge.py")
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

from immutable_capture import verify_capture


class ToolUniverseBridgeTests(unittest.TestCase):
    def test_init_and_notifications_do_not_expose_credentials(self):
        reply = bridge.handle_request({"jsonrpc": "2.0", "id": 1, "method": "initialize"})
        self.assertEqual(reply["result"]["serverInfo"]["name"], "tooluniverse")
        self.assertIsNone(bridge.handle_request({"jsonrpc": "2.0", "method": "notifications/initialized"}))

    def test_only_declared_tool_rpcs_go_to_authenticated_bridge(self):
        with patch.object(bridge, "call_gateway", return_value={"tools": []}) as call:
            reply = bridge.handle_request({"jsonrpc": "2.0", "id": "rpc-a", "method": "tools/list"})
            self.assertEqual(reply["id"], "rpc-a")
            self.assertEqual(reply["result"], {"tools": []})
            call.assert_called_once_with({"method": "tools/list"})
            refused = bridge.handle_request({"jsonrpc": "2.0", "id": 2, "method": "resources/read", "params": {"uri": "file:///etc/passwd"}})
            self.assertEqual(refused["error"]["code"], -32601)
            self.assertEqual(call.call_count, 1)

    def test_gateway_failure_does_not_look_like_empty_success_or_echo_request(self):
        with patch.object(bridge, "call_gateway", side_effect=ValueError("private-token")):
            reply = bridge.process_frame(json.dumps({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}).encode(), bridge.handle_request)
            self.assertEqual(reply["error"]["code"], -32603)
            self.assertNotIn("private-token", json.dumps(reply))

    def test_discovery_describes_the_biomedical_data_and_calculators(self):
        tools = [{"name": "grep_tools", "description": "Search the catalogue."}, {"name": "execute_tool"}]
        with patch.object(bridge, "call_gateway", return_value={"tools": tools}):
            reply = bridge.handle_request({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        grep, execute = reply["result"]["tools"]
        self.assertIn("public biomedical data", grep["description"])
        self.assertIn("clinical guidelines", grep["description"])
        self.assertIn("calculators for inline data", grep["description"])
        self.assertNotIn("description", execute)


    def test_unavailable_optional_source_is_a_named_tool_error_not_empty_research(self):
        with patch.object(bridge, "call_gateway", side_effect=bridge.GatewayUnavailable("tooluniverse_upstream_unavailable")):
            called = bridge.handle_request({"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "list_tools"}})
            self.assertTrue(called["result"]["isError"])
            self.assertEqual(called["result"]["structuredContent"]["errorCode"], "tooluniverse_upstream_unavailable")
            listed = bridge.handle_request({"jsonrpc": "2.0", "id": 5, "method": "tools/list"})
            self.assertIn("error", listed)
            self.assertNotIn("result", listed)


    def test_a_refused_request_says_what_to_correct_instead_of_source_unavailable(self):
        reason = "GWASSumStats_get_trait_studies takes no efo_trait. Its parameters: trait_id. get_tool_info states each one's meaning and form."
        with patch.object(bridge, "call_gateway", side_effect=bridge.GatewayUnavailable("tooluniverse_request_invalid", reason)):
            called = bridge.handle_request({"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {
                "name": "execute_tool", "arguments": {"tool_name": "GWASSumStats_get_trait_studies", "arguments": {"efo_trait": "x"}}}})
        failed = called["result"]["structuredContent"]
        self.assertTrue(called["result"]["isError"])
        self.assertEqual(failed["message"], reason)
        self.assertIn("get_tool_info", failed["next"])
        self.assertNotIn("unavailable", failed["message"])
        # Every other failure keeps the plain sentence, and never a gateway text.
        self.assertIsNone(bridge.GatewayUnavailable("tooluniverse_upstream_unavailable", "internal detail").reason)


class ToolUniverseCaptureTests(unittest.TestCase):
    RAW = ('{ "result": { "content": [{"type":"text","text":"résultat"}], '
           '"structuredContent": {"value": 1.2500e-3}, "isError": false } }\n').encode()
    ARGUMENTS = {"tool_name": "EuropePMC_search_articles", "arguments": '{"query": "sample"}'}
    CONTEXT = {"v": 1, "provider": "deepseek-official", "model": "deepseek-v4-pro",
               "sessionId": "session-1", "callId": "call-1", "rootCallId": "call-1"}

    def _enter(self, manager):
        """TestCase.enterContext is Python 3.11; CI runs these tests on the system python3."""
        value = manager.__enter__()
        self.addCleanup(manager.__exit__, None, None, None)
        return value

    def setUp(self):
        temp = self._enter(tempfile.TemporaryDirectory())
        self.workspace = Path(temp) / "workspace"
        self.workspace.mkdir()
        self._enter(patch.dict(os.environ, {
            "OPEN_SCIENCE_WORKSPACE_DIR": str(self.workspace),
            "EVIMED_TOOLUNIVERSE_GATEWAY_URL": "https://gateway.invalid/tooluniverse",
        }))
        self._enter(patch.object(bridge, "_read_workload_token", return_value="fake-workload-token"))
        self.opener = self._enter(patch.object(bridge.NO_REDIRECT_OPENER, "open"))

    def call(self, name="execute_tool", arguments=None, raw=RAW):
        self.opener.return_value = BytesIO(raw)
        return bridge.handle_request({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": name, "arguments": self.ARGUMENTS if arguments is None else arguments},
        })["result"]

    def assert_capture_notice(self, result, **metadata):
        original = json.loads(self.RAW)["result"]
        self.assertEqual(result, {
            **original, **metadata,
            "content": [*original["content"], {"type": "text", "text": json.dumps(metadata)}],
        })

    def test_success_preserves_exact_gateway_bytes_and_reuses_capture(self):
        result = self.call(arguments={**self.ARGUMENTS, "__evimed_execution_context": self.CONTEXT})
        capture = result["capture"]
        self.assert_capture_notice(result, capture=capture)
        path = Path(capture["path"])
        request_path = Path(capture["requestPath"])
        self.assertEqual(path.parent.parent.as_posix(),
                         ".evimed-sources/tooluniverse/EuropePMC_search_articles")
        self.assertEqual(request_path.parent, path.parent)
        self.assertEqual((self.workspace / path).read_bytes(), self.RAW)
        self.assertEqual(capture["sha256"], hashlib.sha256(self.RAW).hexdigest())
        sent = json.loads(self.opener.call_args.args[0].data)["params"]["arguments"]
        self.assertEqual(sent, self.ARGUMENTS)
        self.assertEqual(json.loads((self.workspace / request_path).read_bytes()), sent)
        self.assertEqual(verify_capture(self.workspace, path.parent), [])

        before = (self.workspace / path).stat()
        self.assertEqual(self.call()["capture"], capture)
        after = (self.workspace / path).stat()
        self.assertEqual((before.st_ino, before.st_mtime_ns), (after.st_ino, after.st_mtime_ns))

        other = self.call(arguments={**self.ARGUMENTS, "arguments": {"query": "another sample"}})["capture"]
        self.assertNotEqual(other["path"], capture["path"])
        self.assertEqual(other["sha256"], capture["sha256"])

    def test_capture_failure_keeps_tool_result_and_does_not_follow_symlink(self):
        outside = self.workspace.parent / "outside"
        outside.mkdir()
        (self.workspace / ".evimed-sources").symlink_to(outside, target_is_directory=True)
        self.assert_capture_notice(self.call(), capture=None,
                                   captureReason="The workspace could not preserve the ToolUniverse result.")
        self.assertEqual(list(outside.iterdir()), [])

    def test_without_a_workspace_the_result_is_returned_uncaptured(self):
        del os.environ["OPEN_SCIENCE_WORKSPACE_DIR"]
        self.assert_capture_notice(self.call(), capture=None,
                                   captureReason="The workspace could not preserve the ToolUniverse result.")

    def test_invalid_context_leaves_gateway_call_available(self):
        result = self.call(arguments={**self.ARGUMENTS, "__evimed_execution_context": {"v": 2}})
        self.assert_capture_notice(result, capture=None, captureReason="Invalid execution context.")
        sent = json.loads(self.opener.call_args.args[0].data)["params"]["arguments"]
        self.assertEqual(sent, self.ARGUMENTS)
        self.assertFalse((self.workspace / ".evimed-sources").exists())

    def test_discovery_and_tool_error_results_are_not_captured(self):
        for name in ("list_tools", "grep_tools", "get_tool_info"):
            with self.subTest(name=name):
                self.assertEqual(self.call(name=name, arguments={}), json.loads(self.RAW)["result"])
        failed = '{"status":"error","message":"Source unavailable"}'
        for result in (
            {"isError": True, "content": [{"type": "text", "text": "unavailable"}]},
            {"structuredContent": {"result": failed}, "content": []},
            {"content": [{"type": "text", "text": failed}]},
        ):
            with self.subTest(result=result):
                self.assertEqual(self.call(raw=json.dumps({"result": result}).encode()), result)
        self.assertFalse((self.workspace / ".evimed-sources").exists())

    def test_response_limit_still_applies_before_capture(self):
        with patch.object(bridge, "MAX_RESPONSE_BYTES", len(self.RAW) - 1):
            with self.assertRaisesRegex(ValueError, "response is too large"):
                self.call()
        self.assertFalse((self.workspace / ".evimed-sources").exists())


if __name__ == "__main__":
    unittest.main()
