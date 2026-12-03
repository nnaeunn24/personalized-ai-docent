from hashlib import sha256
import hmac
from pathlib import Path
import re
from typing import Literal

import httpx
from fastapi import FastAPI, Header, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .config import auth_headers, config
from .generation import generate, recording_transport


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
PUBLIC = Path(__file__).parent / "public"
EXPERIMENT_ACTIONS = Literal["consent", "profile", "prepare", "claim", "get", "read", "draft", "evaluate", "back",
                             "disclose", "intention", "submit"]
RATING_IDS = frozenset(("PP1", "PP2", "PP3", "PU1", "CON1", "SAT1"))
PROFILE_OPTIONS = {
    "why": {"discover", "relax", "reflect", "together"},
    "what": {"VISUAL", "MEANING", "TECHNIQUE", "BACKGROUND"},
    "how": {"Basic", "Advanced"},
}


class Action(BaseModel, extra="forbid"):
    action: EXPERIMENT_ACTIONS
    field: str = Field("", max_length=10)
    value: str = Field("", max_length=20)
    agree: bool = False
    ai_agree: bool = False
    context: str = Field("", max_length=1000)
    slot: Literal["a", "b", "compare"] | None = None
    answers: dict[str, int] = Field(default_factory=dict, max_length=6)
    service_use_intention: int | None = Field(None, ge=1, le=7, strict=True)
    choice: Literal["a", "b", "equal"] | None = None
    reason: str = Field("", max_length=1500)


@app.exception_handler(RequestValidationError)
async def invalid_body(_request, _error):
    return JSONResponse({"detail": "invalid_input"}, status_code=422)


async def rpc(http, cfg, name, data):
    response = await http.post(cfg["db"].rstrip("/") + "/rest/v1/rpc/" + name,
                               headers=auth_headers(cfg["db_key"]), json=data)
    if not response.is_success:
        raise HTTPException(503, "storage_unavailable")
    try:
        return response.json()
    except ValueError:
        raise HTTPException(503, "storage_unavailable") from None


def participant_view(state):
    session = state["session"]
    phase = session["phase"]
    view = dict(phase=phase, profile=session["profile"], has_context=session["has_context"],
                busy=state["busy"], attempts=session["attempts"], allow_live=state["allow_live"],
                test=session["is_test"], drafts=session["drafts"])
    if phase in ("read_a", "read_b", "rate_a", "rate_b"):
        slot = phase[-1]
        index = int(slot == "b")
        record = session["stimuli"][index]
        view.update(slot=slot, work=public_work(record["artwork"]), text=record["text"])
        if phase.startswith("rate_"):
            view["answers"] = {k: v for k, v in session["evaluations"].get(slot, {}).items() if k in RATING_IDS}
    elif phase in ("compare", "disclosure"):
        view["docents"] = [dict(work=public_work(entry["artwork"]), text=entry["text"]) for entry in session["stimuli"]]
        if phase == "disclosure":
            for card, entry in zip(view["docents"], session["stimuli"]):
                card["personalized"] = entry["source"] != "baseline"
            view["service_use_intention"] = session["service_use_intention"]
    return view


def public_work(work):
    return {key: work[key] for key in ("name", "artist", "year", "image", "museum")}


def approved_payload(body, token):
    if body.action == "consent":
        if not body.agree:
            raise HTTPException(422, "consent_required")
        return {}
    if body.action == "profile":
        if body.value not in PROFILE_OPTIONS.get(body.field, ()):
            raise HTTPException(422, "invalid_profile")
        return {body.field: body.value}
    if body.action in ("prepare", "claim"):
        context = body.context.strip()
        if context and not body.ai_agree:
            raise HTTPException(422, "ai_consent_required")
        digest = hmac.new(bytes.fromhex(token), context.encode(), "sha256").hexdigest() if context else None
        return dict(has_context=bool(context), context_digest=digest)
    if body.action in ("draft", "evaluate"):
        if body.slot == "compare" and body.action == "draft":
            return dict(slot=body.slot, values=dict(choice=body.choice, reason=body.reason.strip()))
        if (body.slot not in ("a", "b") or not body.answers.keys() <= RATING_IDS
                or any(not 1 <= v <= 7 for v in body.answers.values())
                or (body.action == "evaluate" and body.answers.keys() != RATING_IDS)):
            raise HTTPException(422, "invalid_rating")
        return dict(slot=body.slot, values=body.answers, answers=body.answers)
    if body.action == "read":
        return dict(slot=body.slot)
    if body.action == "disclose":
        return dict(choice=body.choice, reason=body.reason.strip())
    if body.action in ("intention", "submit"):
        return dict(service_use_intention=body.service_use_intention)
    return {}


@app.post("/api/session")
async def action(body: Action, x_study_session: str = Header(default="")):
    if not re.fullmatch(r"[a-f0-9]{64}", x_study_session):
        raise HTTPException(401, "invalid_session")
    payload = approved_payload(body, x_study_session)
    try:
        cfg = config()
    except RuntimeError:
        raise HTTPException(503, "study_unconfigured") from None
    if body.action in ("prepare", "claim") and payload.get("has_context") and not cfg["gemini_key"]:
        raise HTTPException(503, "study_unconfigured")
    session_hash = sha256(x_study_session.encode()).hexdigest()
    outbound = {}
    async with httpx.AsyncClient(timeout=12, transport=recording_transport(cfg, outbound)) as http:
        args = dict(p_hash=session_hash, p_test=cfg["test"])

        async def call(name, data):
            result = await rpc(http, cfg, "study_action", dict(args, p_action=name, p_data=data))
            if result.get("error"):
                raise HTTPException(404 if result["error"] == "session_missing" else 409, result["error"])
            return result

        try:
            state = await call(body.action, payload)
            claim = state.get("claim")
            if claim:
                finish = dict(lease=claim["lease"], outcome="generation_failed")
                try:
                    docent = await generate(http, cfg, claim["work"], state["session"]["profile"], body.context.strip())
                    finish.update(docent=dict(docent, generation_config=outbound), outcome="success")
                except HTTPException as error:
                    finish["outcome"] = f"generation_http_{error.status_code}"
                except (ValueError, RuntimeError, httpx.RequestError):
                    pass
                state = await call("finish", finish)
        except httpx.RequestError:
            raise HTTPException(503, "storage_unavailable") from None
    view = participant_view(state)
    view["allow_live"] = view["allow_live"] and bool(cfg["gemini_key"])
    return JSONResponse(view, headers={"Cache-Control": "no-store"})


@app.get("/")
async def page():
    return FileResponse(PUBLIC / "index.html")


@app.get("/ui/profile.js")
async def profile_questions():
    return FileResponse(PUBLIC / "ui" / "profile.js", media_type="text/javascript",
                        headers={"Cache-Control": "no-store"})


@app.get("/ui/content.js")
async def survey_copy():
    return FileResponse(PUBLIC / "ui" / "content.js", media_type="text/javascript",
                        headers={"Cache-Control": "no-store"})


@app.get("/ui/survey.js")
async def survey_script():
    return FileResponse(PUBLIC / "ui" / "survey.js", media_type="text/javascript",
                        headers={"Cache-Control": "no-store"})


app.mount("/assets", StaticFiles(directory=PUBLIC / "assets"), name="assets")
app.mount("/ui", StaticFiles(directory=PUBLIC / "ui", check_dir=False), name="ui")
