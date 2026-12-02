import { RESEARCH_TEAM_MEMBERS } from "@evimed/domain";
import { toolBaseName } from "./researchObservation";

/**
 * Which member of the research team an observed operation belongs to, for the live picture: closed vocabularies only — the
 * tool's name, the notebook helper's own subcommand in a shell call, and the directories a research keeps its files in. A
 * call the vocabulary does not place belongs to the secretary, who runs the round. Never a reading of language.
 */
export type TeamMemberId = "pi" | "secretary" | "intel" | "methods" | "data" | "stats" | "verify" | "writer" | "reviewer";
export const TEAM_MEMBERS: ReadonlyArray<{ id: TeamMemberId; label: string; holds: string }> = RESEARCH_TEAM_MEMBERS as ReadonlyArray<{ id: TeamMemberId; label: string; holds: string }>;
/** The members the live picture draws: everyone but the person, who is not an operation. */
export const WORKING_MEMBERS: ReadonlyArray<TeamMemberId> = ["secretary", "intel", "methods", "data", "stats", "verify", "writer", "reviewer"];

const INTEL_TOOLS = new Set([
  "literature_search", "search_papers", "web_search", "web_read", "fetch", "guideline_search", "clinical_trial_search", "clinical_trial_snapshot",
  "trial_registry_record", "biomedical_source_search", "search_biomedical_records", "open_access_full_text", "frontier_search", "kb_search", "kb_browse",
  "drug_label_search", "dailymed_label", "pharmacy_reference_search", "drug_term_normalize", "term_normalize", "identifier_resolve", "reference_list",
  "evidence_deduplicate", "locate_quote", "gene_expression_series",
]);
const DATA_TOOLS = new Set(["dataset_semantics", "data_source_catalog"]);
const STATS_TOOLS = new Set(["clinical_score", "vcr_simulate", "evidence_pool", "curve_digitize", "job_start", "job_wait", "job_output"]);
const SHELL_TOOLS = new Set(["bash", "shell", "exec", "run", "terminal", "sh", "python"]);
const WRITE_TOOLS = new Set(["write", "edit", "fs_write", "fs_edit", "multi_edit", "apply_patch", "str_replace", "read", "view"]);
/** The notebook helper's subcommands, by the member whose work each records. */
const NOTEBOOK_COMMAND: Record<string, TeamMemberId> = {
  plan: "methods", data: "data", run: "stats", engine: "stats", finding: "stats", rerun: "verify", deliver: "writer", review: "reviewer",
  decision: "secretary", note: "secretary", close: "secretary", status: "secretary", init: "secretary",
};
/** A program that runs code (its name, a closed list), anywhere in a shell command line. */
const INTERPRETER = /(?:^|[\s;&|(/])(?:python3?(?:\.\d+)?|Rscript|R|julia)(?=\s|$)/;
/** The helper by its file name or by the `$NB` the method names it with. */
const NOTEBOOK_CALL = /(?:notebook\.py|\$\{?NB\}?)["']?\s+(?:--workspace\s+\S+\s+)?([a-z]+)\b/;

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);
const commandOf = (input: Record<string, unknown> | null) => {
  const raw = input?.command ?? input?.cmd ?? input?.code;
  return Array.isArray(raw) ? raw.filter(item => typeof item === "string").join(" ") : typeof raw === "string" ? raw : "";
};
const pathOf = (input: Record<string, unknown> | null) => {
  for (const key of ["path", "file_path", "filePath", "target"]) if (typeof input?.[key] === "string") return input[key] as string;
  return "";
};

/** By a file the call touches inside a research's directory. */
function memberOfPath(path: string): TeamMemberId | null {
  const inside = /(?:^|\/)research\/rt-[a-z0-9]+\/(.+)$/.exec(path)?.[1];
  if (!inside) return null;
  if (/^(?:plan[^/]*\.json)$/.test(inside)) return "methods";
  if (inside.startsWith("data/")) return "data";
  if (inside.startsWith("analysis/") || inside.startsWith("runs/") || inside.startsWith("findings/") || /^finding[^/]*\.json$/.test(inside)) return "stats";
  if (inside.startsWith("reruns/")) return "verify";
  if (/^review[^/]*$/.test(inside)) return "reviewer";
  if (/^report|\.template\.md$/.test(inside)) return "writer";
  return null;
}

/**
 * @param call `tool`, `input` and the member label of the session that made it (a delegated session the team named 审稿 is the reviewer)
 */
export function memberOfCall(call: { tool: string; input?: unknown; agentLabel?: string | null }): TeamMemberId {
  if (call.agentLabel && call.agentLabel.includes("审稿")) return "reviewer";
  const tool = toolBaseName(call.tool);
  const input = record(call.input);
  if (INTEL_TOOLS.has(tool)) return "intel";
  if (DATA_TOOLS.has(tool)) return "data";
  if (STATS_TOOLS.has(tool)) return "stats";
  if (tool === "research_calculate") return input?.action === "render" ? "writer" : "stats";
  if (tool === "present") return "writer";
  if (tool === "subagent" || tool === "task") {
    const said = [input?.description, input?.name, input?.label, input?.title].find(value => typeof value === "string") as string | undefined;
    return said?.includes("审稿") ? "reviewer" : "secretary";
  }
  if (SHELL_TOOLS.has(tool)) {
    const command = commandOf(input);
    const sub = NOTEBOOK_CALL.exec(command)?.[1];
    if (sub && NOTEBOOK_COMMAND[sub]) return NOTEBOOK_COMMAND[sub];
    const byPath = memberOfPath(command.split(/\s+/).find(part => part.includes("research/rt-")) ?? "");
    if (byPath) return byPath;
    // Code run by an interpreter is the statistician's; looking at files, moving them, installing is whoever runs the round.
    return INTERPRETER.test(command) ? "stats" : "secretary";
  }
  if (WRITE_TOOLS.has(tool)) return memberOfPath(pathOf(input)) ?? "secretary";
  return "secretary";
}

export function memberLabel(id: string): string {
  return TEAM_MEMBERS.find(member => member.id === id)?.label ?? "课题秘书";
}
