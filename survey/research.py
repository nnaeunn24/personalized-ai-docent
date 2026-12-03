import argparse
import asyncio
import json
from pathlib import Path

import httpx
from dotenv import load_dotenv

from .config import config
from .dataset import read_candidate
from .main import rpc


async def main(args):
    cfg = config()
    async with httpx.AsyncClient(timeout=30) as http:
        if args.command == "import":
            dataset, summary = read_candidate(args.archive)
            if cfg["mock"]:
                raise SystemExit("The mock loader uses dataset.py --output before startup.")
            print(await rpc(http, cfg, "study_import", {"p_data": dataset}))
            print(json.dumps(summary))
        else:
            data = await rpc(http, cfg, "study_export", {"p_version": args.study, "p_test": args.test})
            if args.output:
                # Creation fails if an export with this filename already exists.
                with args.output.open("x", encoding="utf-8") as output:
                    json.dump(data, output, ensure_ascii=False, indent=2)
            print(json.dumps(data["conditions"]))


if __name__ == "__main__":
    load_dotenv(Path(__file__).with_name(".env.local"), override=True)
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    importer = sub.add_parser("import")
    importer.add_argument("archive", type=Path)
    exporter = sub.add_parser("export")
    exporter.add_argument("study")
    exporter.add_argument("--test", action="store_true")
    exporter.add_argument("--output", type=Path)
    asyncio.run(main(parser.parse_args()))
