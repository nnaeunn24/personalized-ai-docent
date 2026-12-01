import unittest
from copy import deepcopy
from uuid import UUID

from fastapi import HTTPException

from app.docent import Personalization
from app.hybrid_docent import Draft, generalize_context, validate_draft, write_docent
from app.hybrid_service import Hybrid


CORE = str(UUID(int=1))
EXTRA = str(UUID(int=2))
UNPUBLISHED = str(UUID(int=3))
KNOWLEDGE = {
    "artwork": {"name": "방"},
    "units": [
        {"id": CORE, "content": "파란 벽과 의자가 대비된다.", "category": "VISUAL",
         "categories": ["TECHNIQUE"], "anchor": "파란 벽"},
        {"id": EXTRA, "content": "왼쪽 문으로 이어지는 선이 보인다.", "category": "BACKGROUND"},
    ],
    "relations": [{"source_unit_id": CORE, "target_unit_id": EXTRA, "kind": "contrast"}],
}
PROFILE = Personalization(why="reflect", what="TECHNIQUE", how="Basic")


def draft(adapted=False):
    target, quote = (EXTRA, "왼쪽 문으로 이어지는 선") if adapted else (CORE, "의자가 대비된다")
    return Draft.model_validate({
        "status": "adapted" if adapted else "base",
        "angle": "벽과 문을 따라 시선을 비교하기" if adapted else "벽과 의자의 대비",
        "passages": [
            {"text": "파란 벽과 의자를 번갈아 살펴보면 화면에서 어떤 부분에 먼저 눈이 머무는지 확인할 수 있어요. 두 요소의 대비가 그 차이를 만들어 줍니다.",
             "evidence": [{"unit_id": CORE, "quote": "파란 벽과 의자"}]},
            {"text": ("이제 왼쪽 문으로 이어지는 선을 따라가 보세요. 앞에서 본 벽의 대비와 나란히 보면 시선을 움직이는 서로 다른 방식이 드러납니다."
                      if adapted else "의자 주변에서 눈길이 다시 파란 벽으로 돌아오는지 살펴보세요. 두 요소를 나란히 알아볼 수 있는 출발점입니다."),
             "evidence": [{"unit_id": target, "quote": quote}]},
        ],
        "context_evidence": [EXTRA] if adapted else [],
    })


class FakeGemini:
    last_usage = {"promptTokenCount": 70}

    def __init__(self, output):
        self.output = output
        self.payloads = []

    async def generate(self, model, prompt, payload, schema):
        self.payloads.append(payload)
        return self.output, model


class HybridDocentTests(unittest.IsolatedAsyncioTestCase):
    async def test_context_adds_a_published_unit_and_does_not_send_raw_input(self):
        writer = FakeGemini(draft())
        base = await write_docent(writer, "model", KNOWLEDGE, PROFILE)
        self.assertEqual(base["core_ids"], [CORE])  # Secondary WHAT is eligible.
        self.assertEqual(base["unit_ids"], [CORE, CORE])
        raw = "김관람의 연락처 010-1234-5678, 진로를 고민하고 있어요"
        profile = PROFILE.model_copy(update={"context": raw})
        adapter = FakeGemini(draft(True))
        adapted = await write_docent(adapter, "model", KNOWLEDGE, profile,
                                     base=base, lens=generalize_context(raw))
        self.assertEqual(adapted["unit_ids"], [CORE, EXTRA])
        request = str(adapter.payloads[0])
        self.assertIn("contrast", request)
        self.assertNotIn("010-1234", request)
        self.assertNotIn("김관람", request)
        self.assertNotIn(base["text"], request)

    async def test_rejects_unpublished_ids_wrong_quotes_and_lost_what(self):
        for unit_id, quote in [(UNPUBLISHED, "의자"), (CORE, "없는 인용"), (EXTRA, "왼쪽 문")]:
            result = draft()
            for passage in result.passages:
                passage.evidence[0].unit_id = UUID(unit_id)
                passage.evidence[0].quote = quote
            with self.subTest(unit_id=unit_id, quote=quote), self.assertRaises(HTTPException):
                await write_docent(FakeGemini(result), "model", KNOWLEDGE, PROFILE)

    def test_unchanged_angles_and_passages_do_not_count_as_adaptation(self):
        base = validate_draft(draft(), KNOWLEDGE["units"], PROFILE.what)
        result = draft()
        result.status = "adapted"
        result.context_evidence = [UUID(CORE)]
        with self.assertRaisesRegex(ValueError, "context_coverage"):
            validate_draft(result, KNOWLEDGE["units"], PROFILE.what, base)
        result.angle = "관점 문구만 바꾼 경우"
        result.passages[1].text += " 조금 더 천천히 살펴볼 수 있습니다."
        with self.assertRaisesRegex(ValueError, "context_coverage"):
            validate_draft(result, KNOWLEDGE["units"], PROFILE.what, base)
        self.assertIsNone(generalize_context("짧은 입력"))

    async def test_visitor_reuses_base_and_falls_back_without_persisting_context(self):
        base = validate_draft(draft(), KNOWLEDGE["units"], PROFILE.what)

        class Store(Hybrid):
            model = "model"

            def __init__(self):
                self.row = {"id": "revision", "result": deepcopy(base)}
                self.writer = FakeGemini(draft())

            async def version(self, artwork_id):
                return {"id": "version", "snapshot": KNOWLEDGE}

            async def ready(self, version):
                return True

            async def current(self, version):
                return True

            async def public_now(self, artwork_id, exhibition_id):
                return True

            async def base(self, version, profile):
                return self.row, True

            async def preferred(self, version, combination, admin):
                return self.row

            def gemini(self):
                return self.writer

        store = Store()
        plain = await store.visitor("artwork", "exhibition", PROFILE)
        self.assertEqual(plain["text"], base["text"])
        self.assertEqual(len(store.writer.payloads), 0)
        result = await store.visitor("artwork", "exhibition", PROFILE.model_copy(update={"context": "진로 고민"}))
        self.assertEqual(result, {"text": base["text"], "context_status": "fallback", "reused": True})
        self.assertEqual(store.row["result"], base)
