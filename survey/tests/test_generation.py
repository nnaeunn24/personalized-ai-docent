import json
import unittest
from pathlib import Path

import httpx

from survey.generation import ResearchKnowledge, direct_docent, generate, Personalization


class GenerationSharing(unittest.IsolatedAsyncioTestCase):
    async def test_survey_prompts_are_loaded_without_supabase(self):
        def unexpected_request(_request):
            self.fail("Loading production survey prompts made a network request")

        cfg = dict(mock=False, db="https://survey.example", db_key="test", gemini_key="test", model="test")
        async with httpx.AsyncClient(transport=httpx.MockTransport(unexpected_request)) as http:
            store = ResearchKnowledge(http, cfg, {})
            await store.load_prompts(required=True)
        self.assertEqual((store.base_prompt_version, store.context_prompt_version), (11, 11))
        self.assertTrue(store.base_prompt.strip() and store.context_prompt.strip())

    async def test_prompt_revisions_reach_both_paths(self):
        root = Path(__file__).resolve().parents[1]
        dataset = json.loads((root / ".local/candidate.json").read_text(encoding="utf-8"))
        work = dataset["works"]["bedroom"]
        revision = 1
        seen = []
        profile = dict(why="discover", what="VISUAL", how="Basic")
        cfg = dict(service="https://service.example", service_key="test", gemini_key="test",
                   model="gemini-3.1-flash-lite", mock=True)
        original_fixed_text = [row["text"] for row in dataset["docents"]]

        def response(request):
            if request.url.path.endswith("/active_docent_prompts"):
                return httpx.Response(200, json=[
                    dict(kind=f"docent_{kind}", version=revision, body=f"{kind}-{revision}")
                    for kind in ("base", "context")
                ])
            body = json.loads(request.content)
            seen.append(body["systemInstruction"]["parts"][0]["text"])
            source = json.loads(body["contents"][0]["parts"][0]["text"])
            output = dict(text="Mock paragraph 1.\nMock paragraph 2.", evidence_insufficient=False,
                          used_core_unit_ids=[source["units"][0]["id"]], used_supporting_unit_ids=[])
            return httpx.Response(200, json={"modelVersion": "mock",
                "candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": json.dumps(output)}]}}]})

        async def charge(_units):
            return None

        async with httpx.AsyncClient(transport=httpx.MockTransport(response)) as http:
            saved = []
            for revision in (1, 2):
                store = ResearchKnowledge(http, cfg, work["knowledge"])
                visitor = await direct_docent(store, work["id"], Personalization(**profile, context="sample"), charge)
                loaded = await generate(http, cfg, work, profile, "sample")
                self.assertEqual(loaded["base_prompt_version"], revision)
                self.assertEqual(loaded["context_prompt_version"], revision)
                self.assertEqual(visitor.text, loaded["text"])
                self.assertEqual(seen[-2], seen[-1])
                self.assertTrue(seen[-1].startswith(f"base-{revision}\n\ncontext-{revision}\n\n"))
                saved.append(loaded)
        self.assertEqual(saved[0]["base_prompt_version"], 1)
        self.assertEqual(original_fixed_text, [row["text"] for row in dataset["docents"]])
