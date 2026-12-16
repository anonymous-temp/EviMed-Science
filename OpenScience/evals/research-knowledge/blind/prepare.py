#!/usr/bin/env python3
"""Prepare only frozen solver-visible inputs."""

import argparse
import hashlib
import json
from pathlib import Path
import tempfile

HERE = Path(__file__).resolve().parent
MANUSCRIPTS = HERE.parents[3] / "outputs/research-review-20261212/learning-review/knowledge-1213/blind-manuscripts"
INPUT_LABELS = {
    "outputLanguage": "输出语言",
    "manuscript": "稿件路径",
    "field": "研究领域",
    "population": "研究人群",
    "fundingScheme": "资助类别",
    "constraints": "约束条件",
}
TERMINAL = {"succeeded", "failed", "canceled"}


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def select_cases(ids=()):
    cases = {case["id"]: case for case in read_json(HERE / "cases.json")["briefs"]}
    if len(set(ids)) != len(ids) or set(ids) - cases.keys():
        raise ValueError("Select unique case IDs from cases.json")
    return [cases[case_id] for case_id in ids] if ids else list(cases.values())


def render_prompt(case):
    lines = [case["title"], ""]
    for key, value in case["inputs"].items():
        if key == "manuscript":
            if Path(value).name != value or value in {"", ".", ".."} or "\\" in value:
                raise ValueError(f"Invalid manuscript filename for {case['id']}")
            value = f"manuscripts/{value}"
        lines.append(f"{INPUT_LABELS[key]}：{value}")
    return "\n".join(lines) + "\n"


def prepare_case(case, out, manuscripts):
    files = {"prompt.txt": render_prompt(case).encode("utf-8")}
    if manuscript := case["inputs"].get("manuscript"):
        raw = (manuscripts / manuscript).read_bytes()
        if hashlib.sha256(raw).hexdigest() != case["sha256"]:
            raise ValueError(f"Manuscript hash mismatch for {case['id']}")
        files[f"inputs/manuscripts/{manuscript}"] = raw
    case_dir = out / case["id"]
    if not case_dir.exists():
        out.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".prepare-", dir=out) as work:
            staging = Path(work) / case["id"]
            for name, raw in files.items():
                target = staging / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(raw)
            try:
                staging.rename(case_dir)
                return
            except OSError:
                if not case_dir.is_dir():
                    raise
    if case_dir.exists():
        entries = list(case_dir.rglob("*"))
        directories = {parent for name in files for parent in Path(name).parents if parent != Path(".")}
        if any(path.is_symlink() for path in [case_dir, *entries]) or {
            path.relative_to(case_dir) for path in entries
        } != directories | {Path(name) for name in files} or any(
            not (case_dir / name).is_file() or (case_dir / name).read_bytes() != raw for name, raw in files.items()
        ):
            raise ValueError(f"Prepared inputs differ from frozen inputs for {case['id']}")


def terminal_result(case_dir):
    results = [record.parent for record in case_dir.glob("attempt-*/results/run.json")
               if read_json(record).get("outcome", {}).get("status") in TERMINAL]
    if len(results) > 1:
        raise ValueError(f"Multiple terminal attempts for {case_dir.name}")
    return next(iter(results), None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("ids", nargs="*")
    parser.add_argument("--manuscripts", type=Path, default=MANUSCRIPTS)
    args = parser.parse_args()
    for case in select_cases(args.ids):
        prepare_case(case, args.out, args.manuscripts)


if __name__ == "__main__":
    main()
