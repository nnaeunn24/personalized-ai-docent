import json
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import httpx
from pydantic import SecretStr

try:
    from app.docent import Personalization
    from app.hybrid_service import Hybrid
    from app.visitor import direct_docent
except ModuleNotFoundError as error:
    if error.name != "app":
        raise
    from backend.app.docent import Personalization
    from backend.app.hybrid_service import Hybrid
    from backend.app.visitor import direct_docent


class ResearchKnowledge(Hybrid):
    """Use the shared engine with versioned research prompts and knowledge."""

    def __init__(self, http, cfg, knowledge):
        settings = SimpleNamespace(
            hybrid_supabase_service_key=SecretStr(cfg["service_key"] if cfg["mock"] else cfg["db_key"]),
            supabase_url=cfg["service"] if cfg["mock"] else cfg["db"],
            gemini_api_key=SecretStr(cfg["gemini_key"]), gemini_docent_model=cfg["model"],
            gemini_model=cfg["model"], hybrid_docent_enabled=False, local_docent_prompt_preview=False,
        )
        super().__init__(SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(http=http))), settings)
        self.knowledge = knowledge
        self.actual_model = self.model
        self.mock = cfg["mock"]

    async def db(self, path, *args, **kwargs):
        if path != "rpc/active_docent_prompts":
            raise RuntimeError("Unexpected generation endpoint")
        if self.mock:
            return await super().db(path, *args, **kwargs)
        prompts = Path(__file__).parent / "prompts"
        return [
            dict(kind=kind, version=11, body=(prompts / f"{kind}.v11.txt").read_text(encoding="utf-8"))
            for kind in ("docent_base", "docent_context")
        ]

    async def rpc(self, name, **body):
        if name != "knowledge":
            raise RuntimeError("Unexpected generation RPC")
        return self.knowledge

    def gemini(self):
        provider = super().gemini()
        original = provider.generate

        async def capture(*args, **kwargs):
            result, version = await original(*args, **kwargs)
            self.actual_model = version
            return result, version

        provider.generate = capture
        return provider


async def generate(http, cfg, work, profile, context):
    if not cfg["gemini_key"]:
        raise RuntimeError("Survey Gemini key required to enable live generation")
    store = ResearchKnowledge(http, cfg, work["knowledge"])

    async def research_budget(_units):
        # The study transaction claims at most two attempts per session.
        return None

    validated = Personalization(**profile, context=context)
    result = await direct_docent(store, work["id"], validated, research_budget)
    if not result.text:
        raise ValueError("No generated docent")
    return dict(id=str(uuid4()), artwork_id=work["id"], artwork_version=work["version"],
                source="live_generated", text=result.text, fallback=False,
                context_status="generated_with_context", model=store.actual_model,
                base_prompt_version=store.base_prompt_version, context_prompt_version=store.context_prompt_version,
                knowledge_version=work["knowledge_version"])


def recording_transport(cfg, outbound):
    """Capture only the provider generation settings, excluding inputs and headers."""
    async def dispatch(request):
        if request.url.host == "generativelanguage.googleapis.com":
            payload = json.loads(request.content)
            outbound.update(payload["generationConfig"])
            if cfg["mock"]:
                inputs = json.loads(payload["contents"][0]["parts"][0]["text"])
                if inputs.get("CONTEXT") == "MOCK_FAIL":
                    return httpx.Response(503, json={"error": {"status": "UNAVAILABLE"}})
                output = dict(text="로컬 모의 해설입니다.\n작품의 구도와 색을 살펴보세요.",
                              used_core_unit_ids=[inputs["units"][0]["id"]],
                              used_supporting_unit_ids=[], evidence_insufficient=False)
                return httpx.Response(200, json={"modelVersion": "mock-gemini",
                    "candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": json.dumps(output)}]}}]})
        async with httpx.AsyncClient() as external:
            return await external.send(request)

    return httpx.MockTransport(dispatch)
