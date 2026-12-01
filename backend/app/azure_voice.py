import logging
import re
from dataclasses import dataclass
from xml.sax.saxutils import escape

import httpx
from fastapi import HTTPException


logger = logging.getLogger("uvicorn.error")
AZURE_AUDIO_FORMAT = "audio-24khz-48kbitrate-mono-mp3"


@dataclass(frozen=True)
class Voice:
    name: str
    rate: str = "default"
    pitch: str = "default"


AZURE_VOICES = {
    "discover": Voice("ko-KR-SunHiNeural", "+5%"),
    "relax": Voice("ko-KR-JiMinNeural", "-12%"),
    "reflect": Voice("ko-KR-InJoonNeural", "-7%"),
    "together": Voice("ko-KR-SeoHyeonNeural"),
}


async def synthesize_azure_speech(client: httpx.AsyncClient, text: str, why: str, settings) -> bytes:
    key = settings.azure_speech_key.get_secret_value()
    region = settings.azure_speech_region.strip().lower()
    if not key or not re.fullmatch(r"[a-z][a-z0-9]{1,39}", region):
        raise HTTPException(503, "Azure 음성 서비스 설정을 확인해 주세요.")
    voice = AZURE_VOICES[why]
    ssml = (
        '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ko-KR">'
        f'<voice name="{voice.name}"><prosody rate="{voice.rate}" pitch="{voice.pitch}">'
        f'{escape(text)}</prosody></voice></speak>'
    )
    try:
        response = await client.post(
            f"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1",
            headers={
                "Ocp-Apim-Subscription-Key": key,
                "Content-Type": "application/ssml+xml",
                "X-Microsoft-OutputFormat": AZURE_AUDIO_FORMAT,
                "User-Agent": "muze-docent",
            },
            content=ssml.encode("utf-8"),
            timeout=45.0,
        )
    except httpx.RequestError as error:
        logger.warning("Azure TTS transport failure: error=%s", type(error).__name__)
        raise HTTPException(503, "음성 서버에 연결할 수 없거나 응답 시간이 초과되었어요.") from None

    if response.status_code == 429:
        raise HTTPException(
            429, "음성 생성 이용 한도에 도달했거나 요청이 몰리고 있어요. 잠시 후 다시 시도해 주세요.",
            headers={"Retry-After": response.headers.get("Retry-After") or "60"},
        )
    if not response.is_success:
        logger.warning("Azure TTS failed: status=%d", response.status_code)
        if response.status_code in (401, 403):
            raise HTTPException(503, "Azure 음성 서비스의 연결 설정을 확인해 주세요.")
        raise HTTPException(502, "음성 해설을 생성하지 못했어요.")
    if not response.content or not response.headers.get("Content-Type", "").lower().startswith("audio/"):
        raise HTTPException(502, "음성 서버에서 재생할 수 있는 오디오를 받지 못했어요.")
    return response.content
