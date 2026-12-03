from functools import lru_cache
import os
from urllib.parse import urlsplit


@lru_cache
def config():
    local_mode = os.getenv("SURVEY_MODE")
    if local_mode in ("mock", "mock-balance"):
        if os.getenv("VERCEL"):
            raise RuntimeError("Mock is local only")
        mock_url = f"http://127.0.0.1:{int(os.getenv('SURVEY_MOCK_PORT', '8178'))}"
        return dict(mock=True, db=mock_url, db_key="local-mock",
                    service=mock_url, service_key="local-mock",
                    gemini_key="fake", model="gemini-3.1-flash-lite",
                    test=local_mode == "mock")
    db = os.getenv("SUPABASE_URL", "")
    db_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
    url = urlsplit(db)
    if (url.scheme != "https" or not url.hostname or not url.hostname.endswith(".supabase.co")
            or url.netloc != url.hostname or url.path not in ("", "/") or url.query or url.fragment
            or not db_key or db_key == os.getenv("SUPABASE_ANON_KEY")
            or db_key.startswith("sb_publishable_")):
        raise RuntimeError("Survey Supabase URL and server key are required")
    mode = os.getenv("SURVEY_TEST_MODE", "true")
    if mode not in ("true", "false"):
        raise RuntimeError("SURVEY_TEST_MODE must be true or false")
    return dict(db=db, db_key=db_key, mock=False, test=mode == "true",
                gemini_key=os.getenv("SURVEY_GEMINI_API_KEY", ""),
                model=os.getenv("SURVEY_GEMINI_DOCENT_MODEL", "gemini-3.1-flash-lite"))


def auth_headers(key):
    return {"apikey": key, **({"Authorization": f"Bearer {key}"} if key.count(".") == 2 else {})}
