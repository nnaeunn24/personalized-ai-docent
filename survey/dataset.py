import argparse
from collections import Counter
from hashlib import sha256
from itertools import product
import json
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5
from zipfile import ZipFile


VERSION = "10.0-survey-final"
FINAL_DOCENTS = Path(__file__).with_name("data") / "muze_non_context_final.json"
WHY = {"DISCOVERY": "discover", "RELAXATION": "relax", "REFLECTION": "reflect", "SOCIAL": "together"}
WHAT = ("VISUAL", "MEANING", "TECHNIQUE", "BACKGROUND")
HOW = {"BASIC": "Basic", "ADVANCED": "Advanced"}
WORKS = {
    "bedroom": dict(name="아를의 침실", title="The Bedroom", artist="빈센트 반 고흐", year=1888,
                    version="s0047V1962", museum="Van Gogh Museum, Amsterdam (Vincent van Gogh Foundation)",
                    source="https://www.vangoghmuseum.nl/en/collection/s0047V1962"),
    "starry_night": dict(name="별이 빛나는 밤", title="The Starry Night", artist="빈센트 반 고흐", year=1889,
                        version="472.1941", museum="Museum of Modern Art",
                        source="https://www.moma.org/collection/works/79802"),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_candidate(path):
    with ZipFile(path) as archive:
        def read(name):
            return json.loads(archive.read(name + ".json"))

        baseline = read("baseline_docents")
        previous = read("personalized_docents_v3_2")
        personalized = json.loads(FINAL_DOCENTS.read_bytes())
        require(Counter(row["artwork_id"] for row in baseline) == dict.fromkeys(WORKS, 1), "Expected two baselines")
        expected = set(product(WORKS, WHY, WHAT, HOW))
        def docent_ids(rows):
            return {(p["artwork_id"], p["why"], p["what"], p["how"]): p["docent_id"] for p in rows}

        final_ids = docent_ids(personalized)
        require(len(personalized) == len(expected) and set(final_ids) == expected,
                "Missing, invalid or duplicate combination")
        require(final_ids == docent_ids(previous), "Docent ID mapping changed")
        works = {}
        evidence = {}
        for work, meta in WORKS.items():
            units, relations = read(work + "_content_units_v3"), read(work + "_relations_v3")
            for item in (units, relations):
                require(item["artwork_id"] == work and item["version"] == "3.0-draft", "Knowledge version mismatch")
            rows = units["content_units"]
            ids = {r["unit_id"]: str(uuid5(NAMESPACE_URL, f"muze-survey/{meta['version']}/{r['unit_id']}")) for r in rows}
            require(len(ids) == len(rows), f"Duplicate unit for {work}")
            evidence[work] = set(ids)
            knowledge = {
                "artwork": dict(name=meta["title"], artist=meta["artist"], year=str(meta["year"]),
                                collection=meta["museum"], accession_number=meta["version"], source=meta["source"]),
                "units": [dict(id=ids[r["unit_id"]], **r) for r in rows],
                "relations": [
                    dict(r, source_unit_id=ids[r["source_unit_id"]], target_unit_id=ids[r["target_unit_id"]])
                    for r in relations["relations"]
                ],
            }
            digest = sha256(json.dumps(knowledge, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
            works[work] = dict(meta, id=work, image=f"/assets/{work}.jpg", knowledge=knowledge,
                               knowledge_version=f"{meta['version']}/3.0-draft/{digest[:12]}",
                               review_status=units["review_status"])
        docents = []
        lengths = {"Basic": [], "Advanced": []}
        paragraphs = []
        for source, rows in (("baseline", baseline), ("precomputed", personalized)):
            for row in rows:
                work, body = row["artwork_id"], row["text"]
                require(isinstance(body, str) and body.strip() and body == row["docent"], f"Inconsistent text: {work}")
                count = sum(bool(line.strip()) for line in body.splitlines())
                require(count >= 2, f"Missing paragraph boundaries: {work}")
                item = dict(id=row.get("docent_id", f"{work}_baseline"), artwork_id=work,
                            artwork_version=works[work]["version"], text=body, source=source,
                            review_status=row.get("review_status", "provided_baseline"),
                            model=None, base_prompt_version=None, context_prompt_version=None)
                if source == "precomputed":
                    require(row["context"] is None and row["version"] == "10.0", "Unexpected context or version")
                    require(bool(row["evidence_unit_ids"]) and set(row["evidence_unit_ids"]) <= evidence[work],
                            f"Unresolved evidence on {item['id']}")
                    item.update(why=WHY[row["why"]], what=row["what"], how=HOW[row["how"]],
                                evidence_unit_ids=row["evidence_unit_ids"], origin=row["origin"])
                    lengths[item["how"]].append(len(body))
                    paragraphs.append(count)
                else:
                    require(row["source"] in works[work]["museum"] or row["source"] == "MoMA", "Baseline museum mismatch")
                    item["citation"] = row["source"]
                docents.append(item)
        require(len({row["id"] for row in docents}) == 66, "Duplicate docent ID")
        summary = dict(baseline=len(baseline), precomputed=len(personalized),
                       per_work=dict(Counter(row["artwork_id"] for row in personalized)),
                       lengths={k: [min(v), max(v)] for k, v in lengths.items()},
                       paragraphs=[min(paragraphs), max(paragraphs)],
                       knowledge={k: [len(v["knowledge"]["units"]), len(v["knowledge"]["relations"])] for k, v in works.items()})
        return dict(version=VERSION, works=works, docents=docents), summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    candidate, report = read_candidate(args.archive)
    print(json.dumps(report, ensure_ascii=True))
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(candidate, ensure_ascii=False), encoding="utf-8")
