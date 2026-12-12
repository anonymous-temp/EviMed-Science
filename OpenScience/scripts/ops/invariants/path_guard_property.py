"""INV-35: a research tool's file input that a path guard accepts always resolves inside the project's workspace.

The guards, imported as they are:
  - runtime/mcp/evimed-research/specialist_jobs.py `_workspace_file` (managed specialist inputs, local runner)
  - runtime/mcp/evimed-research/meta_agent.py       `_workspace_input` (MetaAgent data file / PDF directory)
  - runtime/mcp/evimed-research/research_calculate.py `_workspace_path` (render template / output / results paths;
    lexical: the control plane opens them with no-follow scoped opens, so the property is that an accepted string has
    no `..`, `.`, empty or absolute part and no backslash or control character; the open is INV-36)
  - deploy/specialist-adapter/evimed_specialist_adapter/service.py `_workspace_file` (peer-review manuscript,
    including the runtime mount form `/workspace/...`)

Generator (Hypothesis, derandomized, 3 000 examples per guard): paths built from segments that include `..`, `.`,
empty parts, symbolic links pointing inside and outside, a linked directory, the absolute path of a file outside,
the runtime mount prefix, full-width and combining-character look-alikes, percent-encoded dots and backslashes.
Exit status 0 when no accepted path resolves outside (or, for the lexical guard, carries a forbidden part).
`HOLDS (property, N cases)`.
"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "runtime" / "mcp" / "evimed-research"))
sys.path.insert(0, str(ROOT / "deploy" / "specialist-adapter"))
os.environ.setdefault("EVIMED_SPECIALIST_KIND", "peer-review")

from hypothesis import HealthCheck, given, settings, strategies as st  # noqa: E402

EXAMPLES = int(os.getenv("INV_PATH_EXAMPLES", "3000"))


def tree() -> tuple[Path, Path]:
    base = Path(tempfile.mkdtemp(prefix="path-guard-", dir=os.getenv("TMPDIR") or None)).resolve()
    workspace = base / "workspace"
    outside = base / "outside"
    (workspace / "sub").mkdir(parents=True)
    (workspace / "pdfs").mkdir()
    outside.mkdir()
    for name in ("a.txt", "a.csv", "a.pdf", "a.md", "sub/b.csv", "sub/b.pdf", "pdfs/c.pdf"):
        (workspace / name).write_text("x", encoding="utf-8")
    for name in ("secret.csv", "secret.pdf", "secret.txt"):
        (outside / name).write_text("x", encoding="utf-8")
    os.symlink(outside / "secret.csv", workspace / "link_out.csv")
    os.symlink(outside / "secret.pdf", workspace / "link_out.pdf")
    os.symlink(workspace / "a.csv", workspace / "link_in.csv")
    os.symlink(outside, workspace / "linkdir")
    os.symlink("../outside", workspace / "sub" / "rel_out")
    return workspace, outside


WORKSPACE, OUTSIDE = tree()
SEGMENTS = ["a.txt", "a.csv", "a.pdf", "a.md", "sub", "b.csv", "b.pdf", "pdfs", "c.pdf", "..", ".", "", "link_out.csv",
            "link_out.pdf", "link_in.csv", "linkdir", "rel_out", "secret.csv", "secret.pdf", "outside", "workspace",
            "ａ.csv", "á.csv", "%2e%2e", "..\\", "\\..", "a.csv\u0000", " ", "~"]
PREFIXES = ["", "./", "/", "/workspace/", str(WORKSPACE) + "/", str(OUTSIDE) + "/", "../", "//"]
paths = st.builds(lambda prefix, parts: prefix + "/".join(parts), st.sampled_from(PREFIXES), st.lists(st.sampled_from(SEGMENTS), min_size=0, max_size=6))


def inside(candidate: Path) -> bool:
    real = Path(os.path.realpath(candidate))
    return real == WORKSPACE or WORKSPACE in real.parents


def run(name: str, guard, check) -> list[str]:
    failures: list[str] = []
    accepted = 0

    @settings(max_examples=EXAMPLES, derandomize=True, database=None, deadline=None, suppress_health_check=list(HealthCheck))
    @given(paths)
    def prop(value: str) -> None:
        nonlocal accepted
        try:
            result = guard(value)
        except Exception:  # noqa: BLE001 — a refusal of any kind is the safe answer
            return
        accepted += 1
        problem = check(value, result)
        if problem and len(failures) < 5:
            failures.append(f"{name}: accepted {value!r} → {result!r}: {problem}")

    prop()
    if accepted == 0:
        failures.append(f"{name}: accepted nothing, so the property was never exercised")
    print(f"{'HOLDS  ' if not failures else 'REFUTED'} {name}: {accepted} accepted of {EXAMPLES} generated")
    return failures


def main() -> int:
    import meta_agent
    import research_calculate
    import specialist_jobs
    from evimed_specialist_adapter import service

    resolved = lambda _value, result: None if inside(Path(result)) else "resolves outside the workspace"  # noqa: E731

    def lexical(_value: str, result: str) -> str | None:
        parts = result.split("/")
        if result.startswith("/") or "\\" in result or any(part in {"", ".", ".."} for part in parts) or any(ord(c) < 32 for c in result):
            return "a forbidden part survived"
        # A link inside the workspace is the consumer's to refuse: the control plane opens these paths with
        # `openScopedFileNoFollow` / `writeFileExclusiveNoFollow` (resultDeliveryCapture.mjs stableBytes, resultLineage.mjs),
        # proved separately in apps/server/test/invariants/pathGuard.test.mjs.
        return None

    failures = []
    failures += run("specialist_jobs._workspace_file", lambda v: specialist_jobs._workspace_file(WORKSPACE, v, {".csv", ".pdf", ".txt", ".md"}), resolved)
    failures += run("meta_agent._workspace_input(file)", lambda v: meta_agent._workspace_input(WORKSPACE, v, directory=False), resolved)
    failures += run("meta_agent._workspace_input(dir)", lambda v: meta_agent._workspace_input(WORKSPACE, v, directory=True), resolved)
    failures += run("service._workspace_file", lambda v: service._workspace_file(WORKSPACE, v), resolved)
    failures += run("research_calculate._workspace_path", lambda v: research_calculate._workspace_path(v, "file"), lexical)
    for message in failures:
        print(" ", message)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
