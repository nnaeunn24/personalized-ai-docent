"""Verify one isolated test response through the local app and new Supabase."""
import argparse
from hashlib import sha256
import os
from pathlib import Path
from secrets import token_hex

from dotenv import load_dotenv
import httpx

from survey.config import auth_headers, config


def check(condition, label):
    if not condition:
        raise SystemExit(f"Verification failed at {label}")


def verify(http, version, live):
    cfg = config()
    check(cfg["test"] and not cfg["mock"], "test configuration")
    rest = cfg["db"].rstrip("/") + "/rest/v1"
    token = token_hex(32)
    url = "http://127.0.0.1:" + str(int(os.getenv("SURVEY_WEB_PORT", "8177"))) + "/api/session"
    anon = os.getenv("SUPABASE_ANON_KEY")
    check(anon, "anonymous key configuration")
    for resource in ("study_sessions", "study_responses_csv"):
        denied = http.get(f"{rest}/{resource}", headers=auth_headers(anon))
        check(denied.status_code in (401, 403, 404), f"anonymous {resource} denial")
    for name, payload in (
        ("study_action", dict(p_hash="0" * 64, p_action="get", p_data={}, p_test=True)),
        ("study_export", dict(p_version=version, p_test=True)),
    ):
        denied = http.post(f"{rest}/rpc/{name}", headers=auth_headers(anon), json=payload)
        check(denied.status_code in (401, 403, 404), f"anonymous {name} denial")

    def send(action, status=200, credential=token, **payload):
        response = http.post(url, headers={"X-Study-Session": credential}, json=dict(action=action, **payload))
        check(response.status_code == status, f"{action} (HTTP {response.status_code})")
        body = response.json()
        if status == 200:
            check(body["test"] is True, "test session")
        return body

    send("get", status=404)
    send("consent", status=422)
    send("consent", agree=True)
    send("get", status=404, credential=token_hex(32))
    profile = dict(why="reflect", what="MEANING", how="Advanced")
    for field, value in profile.items():
        send("profile", field=field, value=value)
    check(send("get")["profile"] == profile, "profile resume")
    context = "비식별 합성 테스트용 감상 맥락" if live else ""
    view = send("prepare", context=context, ai_agree=live)
    ratings = ("PP1", "PP2", "PP3", "PU1", "CON1", "SAT1")
    shown, scores = {}, {}
    for slot in ("a", "b"):
        check(view["phase"] == "read_" + slot and view["slot"] == slot and view["text"], "stimulus " + slot)
        shown[slot] = view["text"]
        scores[slot] = {key: i + (1 if slot == "a" else 2) for i, key in enumerate(ratings)}
        send("read", slot=slot)
        send("draft", slot=slot, answers=scores[slot])
        send("back")
        send("read", slot=slot)
        check(send("get")["drafts"][slot] == scores[slot], "draft resume " + slot)
        view = send("evaluate", slot=slot, answers=scores[slot])
    check(view["phase"] == "compare" and all("personalized" not in card for card in view["docents"]), "blind comparison")
    reason = "합성 저장 검증 " + sha256(token.encode()).hexdigest()[:16]
    send("draft", slot="compare", choice="a", reason=reason)
    check(send("get")["drafts"]["compare"]["reason"] == reason, "comparison resume")
    send("submit", status=409, service_use_intention=6)
    cards = send("disclose", choice="a", reason=reason)["docents"]
    check(sum(card["personalized"] for card in cards) == 1, "disclosure")
    send("intention", service_use_intention=6)
    check(send("get")["service_use_intention"] == 6, "intention resume")
    check(send("submit", service_use_intention=6)["phase"] == "complete", "completion")
    check(send("submit", service_use_intention=1)["phase"] == "complete", "idempotent submission")

    response = http.get(f"{rest}/study_responses_csv", headers=auth_headers(cfg["db_key"]),
                        params=dict(study_version=f"eq.{version}", is_test="eq.true", comparison_reason=f"eq.{reason}"))
    check(response.is_success, "CSV view read")
    rows = response.json()
    check(len(rows) == 1, "one stored response")
    row = rows[0]
    check(row["participant_id"] and row["session_id"] and row["participant_id"] != row["session_id"], "IDs")
    check(all(row[key] for key in ("started_at", "completed_at", "disclosed_at", "dataset_version",
                                  "consent_version", "questionnaire_version")), "timestamps and versions")
    check(row["research_consent"] and row["completed"] and row["service_use_intention"] == 6, "final answers")
    check(row["has_context"] == row["ai_consent"] == row["context_generation_used"] == live, "context flags")
    check("context_digest" not in row and "secret_hash" not in row and "context" not in row, "private data")
    check(all(row[key] == value for key, value in profile.items()), "profile storage")
    for slot in ("a", "b"):
        check(row[f"{slot}_docent_text"] == shown[slot], "exact text " + slot)
        check(all(row[f"{slot}_{key.lower()}"] == value for key, value in scores[slot].items()), "ratings " + slot)
        check(row[f"{slot}_artwork_id"] and row[f"{slot}_artwork_version"] and row[f"{slot}_docent_id"], "versions " + slot)
        expected = ("live_generated" if live else "precomputed") if cards[slot == "b"]["personalized"] else "baseline"
        check(row[f"{slot}_docent_source"] == expected, "source " + slot)
    check(row["comparison_choice"] == "A" and row["comparison_artwork_id"] == row["a_artwork_id"], "comparison")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("version")
    parser.add_argument("--live", action="store_true")
    args = parser.parse_args()
    load_dotenv(Path(__file__).resolve().parents[1] / ".env.local", override=True)
    try:
        with httpx.Client(timeout=180) as client:
            verify(client, args.version, args.live)
    except (httpx.HTTPError, ValueError, RuntimeError):
        raise SystemExit("Verification failed: check local server and survey-only Supabase configuration.") from None
    print("Supabase test response verified.")
