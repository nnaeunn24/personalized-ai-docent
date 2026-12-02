import json
import unittest
from uuid import uuid4

import httpx
from fastapi import HTTPException

from app.docent import DocentText
from app.gemini_units import ExtractedUnits, Gemini


class GeminiLoggingTests(unittest.IsolatedAsyncioTestCase):
    async def verify_failure(self, handler, api_status, *expected):
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with self.assertLogs("uvicorn.error", level="WARNING") as logs:
                with self.assertRaises(HTTPException) as failure:
                    await Gemini(client, "private-test-key").generate(
                        "gemini-test", "private-test-prompt", {"context": "private-test-context"}, ExtractedUnits,
                    )
        self.assertEqual(failure.exception.status_code, api_status)
        output = "\n".join(logs.output)
        for fragment in (*expected, "model=gemini-test", "elapsed_ms="):
            self.assertIn(fragment, output)
        self.assertNotIn("private-test-", output)

    async def test_quota_and_overload_have_distinct_upstream_status(self):
        for status, api_status, category, code, message in (
            (429, 429, "rate_limit_or_quota", "RESOURCE_EXHAUSTED", "You exceeded your current quota"),
            (503, 502, "upstream_unavailable", "UNAVAILABLE", "The model is overloaded"),
        ):
            with self.subTest(status=status):
                await self.verify_failure(
                    lambda _: httpx.Response(status, json={
                        "error": {"status": code, "message": message + ": private-test-key private-test-context"},
                    }),
                    api_status, f"provider_http_status={status}", f"category={category}", code, message, "timed_out=False",
                )

    async def test_timeout_does_not_log_exception_text(self):
        def timeout(request):
            raise httpx.ReadTimeout("private-test-key", request=request)

        await self.verify_failure(timeout, 503, "category=timeout", "provider_http_status=none", "timed_out=True", "ReadTimeout")

    async def test_parsing_failure_does_not_log_response_text(self):
        await self.verify_failure(
            lambda _: httpx.Response(200, text="private-test-context"),
            502, "category=response_parse_failure", "stage=response_json", "provider_http_status=200",
        )

    async def test_docent_schema_and_line_breaks(self):
        body = "First paragraph.\nSecond paragraph.\n\nThird paragraph."
        evidence = str(uuid4())
        valid = {
            "text": body, "used_core_unit_ids": [evidence], "used_supporting_unit_ids": [],
            "evidence_insufficient": False,
        }

        async def generate(raw_output):
            def respond(request):
                schema = json.loads(request.content)["generationConfig"]["responseJsonSchema"]
                self.assertEqual(set(schema["required"]), set(valid))
                self.assertEqual(schema["properties"]["used_core_unit_ids"]["maxItems"], 6)
                self.assertEqual(schema["properties"]["used_supporting_unit_ids"]["maxItems"], 6)
                return httpx.Response(200, json={"candidates": [
                    {"finishReason": "STOP", "content": {"parts": [{"text": raw_output}]}},
                ]})

            async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
                return await Gemini(client, "private-test-key").generate(
                    "gemini-test", "private-test-prompt", {"context": "private-test-context"}, DocentText,
                )

        parsed, _ = await generate(json.dumps(valid))
        self.assertEqual(parsed.text, body)
        for raw_output, expected in (
            ("private-test-invalid-json", ("stage=output_json", "json_invalid")),
            (json.dumps({"text": "private-test-body"}), ("stage=output_fields", "missing_required=True", "'text': 17")),
            (json.dumps({**valid, "used_core_unit_ids": [evidence] * 7}), (
                "stage=output_fields", "('used_core_unit_ids', 'too_long')", "'used_core_unit_ids': 7",
            )),
        ):
            with self.subTest(expected=expected), self.assertLogs("uvicorn.error", level="WARNING") as logs:
                with self.assertRaises(HTTPException) as failure:
                    await generate(raw_output)
                self.assertEqual(failure.exception.status_code, 502)
                output = "\n".join(logs.output)
                for fragment in expected:
                    self.assertIn(fragment, output)
                self.assertNotIn("private-test-", output)
