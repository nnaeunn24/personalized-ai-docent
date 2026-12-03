import argparse
import io
from pathlib import Path
import shutil
import subprocess
from zipfile import ZipFile


def package(destination):
    here = Path(__file__).resolve().parent
    repo = here.parent
    destination.mkdir(parents=True, exist_ok=False)
    # Bundle the tracked service engine from HEAD; local prompt experiments are never copied.
    shared = subprocess.check_output(
        ["git", "archive", "--format=zip", "HEAD", "backend/app", "backend/requirements.txt"], cwd=repo,
    )
    with ZipFile(io.BytesIO(shared)) as archive:
        for name in archive.namelist():
            if name.endswith("/"):
                continue
            path = destination / name.removeprefix("backend/")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(archive.read(name))
    target = destination / "survey"
    target.mkdir()
    for name in ("__init__.py", "main.py", "generation.py", "config.py"):
        shutil.copy2(here / name, target)
    shutil.copytree(here / "public", target / "public")
    shutil.copytree(here / "prompts", target / "prompts")
    shutil.copy2(here / "vercel.json", destination)
    (destination / "index.py").write_text("from survey.main import app\n", encoding="utf-8")
    print(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("destination", type=Path)
    package(parser.parse_args().destination.resolve())
