import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import evidence_answer
import server


class EvidenceAnswerTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        token = Path(folder.name) / "gateway-token"
        token.write_text("fixture-runtime-token\n", encoding="utf-8")
        env = mock.patch.dict(os.environ, {
            "EVIMED_PUBLIC_SOURCE_GATEWAY_URL": "https://control.test/internal/sources/v1/fetch",
            "EVIMED_MODEL_GATEWAY_TOKEN_FILE": str(token),
        }, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def call(self, arguments):
        return server.handle_request({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "evidence_answer", "arguments": arguments},
        })["result"]

    def test_catalog_and_scoped_gateway_preserve_candidate_references(self):
        spec = next(tool for tool in server.list_tools() if tool["name"] == "evidence_answer")
        self.assertEqual(set(spec["inputSchema"]["properties"]), {"question"})
        ref = {"num": 1, "refId": "r-12", "type": "literature", "fields": {"doi": "10.1234/example"}}
        answer = {"answer": "Read [REF:1].", "source": "evimed-ai-react", "references": [ref]}
        with mock.patch.object(evidence_answer.public_sources._OPENER, "open",
                               return_value=io.BytesIO(json.dumps(answer).encode())) as outbound:
            result = self.call({"question": "  What does random allocation mean?  "})
        request = outbound.call_args.args[0]
        self.assertEqual(request.full_url, os.environ["EVIMED_PUBLIC_SOURCE_GATEWAY_URL"])
        self.assertEqual(request.get_header("Authorization"), "Bearer fixture-runtime-token")
        self.assertEqual(json.loads(request.data), {"mode": "evidence_answer", "question": "What does random allocation mean?"})
        self.assertFalse(result["isError"])
        self.assertEqual(result["structuredContent"]["data"], answer)
        self.assertNotIn("sources", result["structuredContent"])

    def test_trimmed_unicode_question_fits_the_gateway_request_size(self):
        question = "🧪" * 2000
        answer = b'{"answer":"ok","references":[],"source":"evimed-ai-react"}'
        with mock.patch.object(evidence_answer.public_sources._OPENER, "open", return_value=io.BytesIO(answer)) as outbound:
            result = self.call({"question": "\t" + question + "\n"})
        self.assertFalse(result["isError"])
        body = outbound.call_args.args[0].data
        self.assertLess(len(body), 16 * 1024)
        self.assertEqual(json.loads(body)["question"], question)

    def test_only_the_declared_question_can_leave_the_runtime(self):
        with mock.patch.object(evidence_answer.public_sources._OPENER, "open") as outbound:
            for arguments in [
                {"question": "test", "sessionId": "other"},
                {"question": "test", "url": "https://other.test"},
                {"question": "test", "history": ["previous"]},
                {"question": "   "}, {"question": "x\u0000y"}, {"question": "x\ry"},
                {"question": "a" * 2001}, {"question": "x\u0085"},
            ]:
                with self.subTest(arguments=list(arguments)):
                    result = self.call(arguments)
                    self.assertTrue(result["isError"])
                    self.assertEqual(result["structuredContent"]["error"]["stopReason"], "invalid_input")
            outbound.assert_not_called()

    def test_failures_preserve_status_without_echoing_the_gateway_or_returning_evidence(self):
        refused = urllib.error.HTTPError("https://control.test", 429, "rate limit", {},
            io.BytesIO(b'{"error":{"code":"ai_react_rate_limited","message":"private details"}}'))
        unknown = urllib.error.HTTPError("https://control.test", 502, "failure", {},
            io.BytesIO(b'{"error":{"code":"ai_react_unregistered"}}'))
        for response, exception, expected in [
            (None, refused, "ai_react_rate_limited"),
            (None, unknown, "evidence_answer_gateway_error"),
            (None, TimeoutError(), "evidence_answer_unavailable"),
            (b'{"answer":"ok","references":[],"source":"another-source"}', None, "evidence_answer_response_invalid"),
            (b'{"answer":"","references":[],"source":"evimed-ai-react"}', None, "evidence_answer_response_invalid"),
            (b"not json", None, "evidence_answer_response_invalid"),
            (b"x" * (evidence_answer.MAX_RESPONSE_BYTES + 1), None, "evidence_answer_response_invalid"),
        ]:
            with self.subTest(expected=expected), mock.patch.object(
                evidence_answer.public_sources._OPENER, "open", side_effect=exception,
                return_value=io.BytesIO(response or b""),
            ) as outbound:
                result = self.call({"question": "What is random allocation?"})
                self.assertTrue(result["isError"])
                self.assertEqual(result["structuredContent"]["error"]["code"], expected)
                self.assertFalse(result["structuredContent"]["error"]["retryable"])
                self.assertEqual(result["structuredContent"]["error"]["stopReason"], "unsupported")
                outbound.assert_called_once()
                self.assertNotIn("private details", json.dumps(result))
                self.assertNotIn("data", result["structuredContent"])
        with mock.patch.dict(os.environ, {"EVIMED_PUBLIC_SOURCE_GATEWAY_URL": ""}), \
                mock.patch.object(evidence_answer.public_sources._OPENER, "open") as outbound:
            result = self.call({"question": "What is random allocation?"})
            self.assertEqual(result["structuredContent"]["error"]["code"], "public_source_gateway_unconfigured")
            outbound.assert_not_called()
