import argparse
import os
from pathlib import Path
import sys
from tempfile import mkdtemp

import uvicorn
from dotenv import load_dotenv

from .package_vercel import package


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--mock", action="store_true", help="Use the in-memory test cohort.")
    modes.add_argument("--mock-balance", action="store_true",
                       help="Use the in-memory cohort that exercises operational balancing.")
    args = parser.parse_args()
    load_dotenv(Path(__file__).with_name(".env.local"), override=True)
    local = Path(__file__).resolve().parent / ".local"
    local.mkdir(exist_ok=True)
    destination = Path(mkdtemp(prefix="dev-", dir=local)) / "bundle"
    package(destination)
    sys.path.insert(0, str(destination))
    # -m loads the source survey package; load the packaged service app first.
    os.environ["SURVEY_MODE"] = (
        "mock-balance" if args.mock_balance else "mock" if args.mock else "supabase"
    )
    os.environ["SURVEY_TEST_MODE"] = "true"
    from survey.main import app

    uvicorn.run(app, host="127.0.0.1", port=int(os.getenv("SURVEY_WEB_PORT", "8177")), access_log=False)
