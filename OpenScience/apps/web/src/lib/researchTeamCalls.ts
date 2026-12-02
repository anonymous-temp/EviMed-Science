import { memberStep, RESEARCH_STEPS } from "@evimed/domain";
import { callDetail, callLabel, notebookCall, toolBaseName, type ObservedCall } from "./researchObservation";
import { memberLabel, memberOfCall, type TeamMemberId } from "./researchTeamMembers";

/**
 * A research team's operations in the reader's words: who did it, which of the seven steps it belongs to, and what it did, said
 * the way a person would say it — 「运行分析 R5」, 「运行脚本 verify_rr.py」, 「查看文件 results.json」 — instead of the command line.
 *
 * Every word comes from a closed vocabulary: the notebook helper's own subcommands and flags (`notebookCall`), the tool's name, and
 * the program a shell command runs (its first word after `cd … &&` and variable assignments). Nothing reads what the model wrote,
 * and a command this vocabulary does not know is 「运行命令」, never a guess. The command itself stays in the operation's raw record.
 */

export interface PlainCall {
  label: string;
  detail: string;
  member: TeamMemberId;
  /** The index of the step in `RESEARCH_STEPS`. */
  step: number;
}

const SHELLS = new Set(["bash", "shell", "exec", "run", "terminal", "sh"]);
const READERS = new Set(["ls", "cat", "head", "tail", "sed", "grep", "rg", "find", "wc", "jq", "less", "more", "tree", "stat", "file", "diff", "cmp", "sha256sum", "md5sum", "du"]);
const ORGANIZERS = new Set(["mkdir", "cp", "mv", "rm", "touch", "chmod", "ln", "tar", "unzip", "zip", "gzip"]);
const INSTALLERS = new Set(["pip", "pip3", "uv", "conda", "npm", "pnpm", "apt", "apt-get"]);
const INTERPRETERS = new Set(["python", "python3", "rscript", "r", "node", "julia"]);
const SCRIPT = /[^\s"'`/]+\.(?:py|r|R|js|mjs|jl|sh)\b/;
const FILE = /[^\s"'`/]+\.[A-Za-z0-9]{1,6}\b/;

const str = (value: unknown) => (typeof value === "string" ? value : "");
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function commandOf(input: unknown): string {
  const record = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  const raw = record?.command ?? record?.cmd ?? record?.code;
  return Array.isArray(raw) ? raw.filter(item => typeof item === "string").join(" ") : str(raw);
}

/** The program a command line runs: after `cd …`, `&&`, `;`, variable assignments and `sudo`/`time`/`env`. */
function programOf(command: string): { program: string; rest: string } {
  const segments = command.split(/&&|\|\||;|\n/).map(part => part.trim()).filter(Boolean);
  const work = segments.find(part => !/^cd\s/.test(part) && !/^export\s/.test(part) && !/^[A-Za-z_][A-Za-z0-9_]*=\S*$/.test(part)) ?? segments[0] ?? "";
  const words = work.split(/\s+/).filter(Boolean);
  while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || ["sudo", "time", "env", "nice", "timeout"].includes(words[0]) || /^\d+[smh]?$/.test(words[0]))) words.shift();
  const program = (words[0] ?? "").split("/").pop()?.toLowerCase() ?? "";
  return { program, rest: words.slice(1).join(" ") };
}

/** What a shell command did, in words, when it is not the notebook helper. */
function shellWords(command: string): { label: string; detail: string } {
  const { program, rest } = programOf(command);
  if (INTERPRETERS.has(program) || /^python3?\.\d+$/.test(program)) {
    const script = SCRIPT.exec(rest)?.[0];
    return script ? { label: "运行脚本", detail: script } : { label: "运行代码", detail: "" };
  }
  if (READERS.has(program)) return { label: "查看文件", detail: FILE.exec(rest)?.[0] ?? "" };
  if (ORGANIZERS.has(program)) return { label: "整理文件", detail: FILE.exec(rest)?.[0] ?? "" };
  if (INSTALLERS.has(program)) return { label: "安装依赖", detail: "" };
  if (program === "curl" || program === "wget") return { label: "下载文件", detail: "" };
  return { label: "运行命令", detail: "" };
}

/** The file a read or write names, by its last part. */
function fileOf(input: unknown): string {
  const record = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  for (const key of ["file_path", "filePath", "path", "target"]) {
    const value = str(record?.[key]);
    if (value) return value.split("/").filter(Boolean).pop() ?? "";
  }
  return "";
}

const WRITES = new Set(["write", "fs_write"]);
const EDITS = new Set(["edit", "fs_edit", "multi_edit", "apply_patch", "str_replace"]);
const READS = new Set(["read", "view"]);

/**
 * One operation of a research team, in words. `stage` is the notebook's (`RESEARCH_STAGES`), for the work of the secretary, who
 * is wherever the research is.
 */
export function plainCall(call: Pick<ObservedCall, "tool" | "input" | "agent">, stage: string, agentLabel: string | null = null): PlainCall {
  const member = memberOfCall({ tool: call.tool, input: call.input, agentLabel });
  const stepId = memberStep(member, stage);
  const step = Math.max(0, RESEARCH_STEPS.findIndex(item => item.id === stepId));
  const base = toolBaseName(call.tool);
  const notebook = notebookCall(call.tool, call.input);
  if (notebook) return { label: notebook.label, detail: notebook.detail, member, step };
  if (SHELLS.has(base)) return { ...shellWords(commandOf(call.input)), member, step };
  if (READS.has(base)) return { label: "读取文件", detail: fileOf(call.input), member, step };
  if (WRITES.has(base)) return { label: "写入文件", detail: fileOf(call.input), member, step };
  if (EDITS.has(base)) return { label: "修改文件", detail: fileOf(call.input), member, step };
  if (!base) return { label: "执行操作", detail: "", member, step };
  // Every other tool by its own name in the platform's words; the argument that names what it touched (a query, a page, a file).
  return { label: callLabel(call.tool, null), detail: clip(callDetail(call.input), 80), member, step };
}

/** Who did it, as the page names the member. */
export function plainWho(call: PlainCall): string {
  return memberLabel(call.member);
}
