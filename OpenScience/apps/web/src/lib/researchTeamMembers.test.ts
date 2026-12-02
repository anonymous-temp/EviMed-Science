import { describe, expect, it } from "vitest";
import { memberOfCall } from "./researchTeamMembers";

describe("which member an operation belongs to", () => {
  it("places the evidence tools with intel and data semantics with data", () => {
    expect(memberOfCall({ tool: "mcp__evimed__literature_search" })).toBe("intel");
    expect(memberOfCall({ tool: "mcp__evimed__clinical_trial_snapshot" })).toBe("intel");
    expect(memberOfCall({ tool: "mcp__evimed__dataset_semantics" })).toBe("data");
  });
  it("reads the notebook helper's own subcommand in a shell call", () => {
    const shell = (command: string) => memberOfCall({ tool: "bash", input: { command } });
    expect(shell('python3 "$NB" plan --dir research/rt-ab12cd34ef --file research/rt-ab12cd34ef/plan.json')).toBe("methods");
    expect(shell("python3 notebook.py rerun --dir research/rt-ab12cd34ef --run R1")).toBe("verify");
    expect(shell("python3 notebook.py --workspace . deliver --dir research/rt-ab12cd34ef --path r.md")).toBe("writer");
    expect(shell("python3 notebook.py review --dir research/rt-ab12cd34ef --path review.md")).toBe("reviewer");
    expect(shell("python3 research/rt-ab12cd34ef/analysis/meta.py")).toBe("stats");
  });
  it("gives code an interpreter runs to the statistician, and looking at or moving files to whoever runs the round", () => {
    const shell = (command: string) => memberOfCall({ tool: "bash", input: { command } });
    expect(shell("cd /workspace && /opt/evimed/venv/bin/python3 - <<'PY'\nprint(1)\nPY")).toBe("stats");
    expect(shell("Rscript analysis.R")).toBe("stats");
    expect(shell("cd /workspace && ls -la && cat plan.json")).toBe("secretary");
    expect(shell("mkdir -p rc && cp -r a b")).toBe("secretary");
  });
  it("tells a render from a calculation, and names a delegated reviewer", () => {
    expect(memberOfCall({ tool: "mcp__evimed__research_calculate", input: { action: "render" } })).toBe("writer");
    expect(memberOfCall({ tool: "mcp__evimed__research_calculate", input: { action: "start", method: "meta.dl" } })).toBe("stats");
    expect(memberOfCall({ tool: "subagent", input: { description: "审稿：独立审阅报告" } })).toBe("reviewer");
    expect(memberOfCall({ tool: "read", agentLabel: "审稿" })).toBe("reviewer");
  });
  it("places a file write by the research's own directories, and anything else with the secretary", () => {
    expect(memberOfCall({ tool: "write", input: { path: "research/rt-ab12cd34ef/plan.json" } })).toBe("methods");
    expect(memberOfCall({ tool: "write", input: { path: "research/rt-ab12cd34ef/report.template.md" } })).toBe("writer");
    expect(memberOfCall({ tool: "write", input: { path: "/workspace/research/rt-ab12cd34ef/findings/F1b.json" } })).toBe("stats");
    expect(memberOfCall({ tool: "write", input: { path: "notes.md" } })).toBe("secretary");
    expect(memberOfCall({ tool: "todo" })).toBe("secretary");
  });
});
