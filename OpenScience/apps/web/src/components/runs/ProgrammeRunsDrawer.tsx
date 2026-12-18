import { PendingFeedback } from "@/components/ui/PendingFeedback";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { safeWorkspacePath } from "@/lib/claimCitations";
import { ChevronLeft, FileText } from "lucide-react";
import { sourceCitationProse, workStateLabel } from "@evimed/domain";
import { getWebConversationHistory, listWebAgentRuns, webErrorMessage, type PreservedConversationHistory, type WebRunProgress } from "@/lib/apiClient";
import { currentPhaseLabel, parseRunProgress, progressCountsLine } from "@/lib/runProgress";
import type { ProgrammeRun, ProgrammeRunPage } from "@/lib/programmeRuns";
import type { RunStateKey } from "@/lib/runPresentation";
import { ShowMore } from "@/components/ui/ShowMore";
import { toast } from "@/lib/toast";
import { withoutPlatformText } from "@/lib/platformText";
import { LoadError } from "@/components/cards/LoadError";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { List, ListRow } from "@/components/ui/ListRow";
import { MarkdownViewer } from "@/components/markdown-viewer/MarkdownViewer";
import { RunStatusDot } from "@/components/runs/RunStatusDot";
import { cn } from "@/lib/cn";

export const PROGRAMME_RUN_STATE_LABELS: Readonly<Record<ProgrammeRun["state"], string>> = { running: workStateLabel("running"), finished: workStateLabel("done"), stopped: workStateLabel("failed") };
const PROGRAMME_RUN_DOT_STATE: Readonly<Record<ProgrammeRun["state"], RunStateKey>> = { running: "running", finished: "done", stopped: "failed" };

/** How often the list is read again while a step is under way. */
const WATCH_MS = 10_000;

/** `runs` is what is shown; `tail` the rows read from later pages, kept across a refresh of the first; `nextCursor` where more begins. */
type Load = { kind: "loading" } | { kind: "ready"; runs: ProgrammeRun[]; tail: ProgrammeRun[]; nextCursor: string | null } | { kind: "error"; message: string };
const runKey = (run: ProgrammeRun) => run.runId ?? run.sessionId;
const pageOf = (value: ProgrammeRun[] | ProgrammeRunPage): ProgrammeRunPage => Array.isArray(value) ? { runs: value, nextCursor: null } : value;
export type ProgrammeRecordReader = (run: ProgrammeRun) => Promise<{ history: PreservedConversationHistory; files: Array<{ runId: string; path: string; href?: string }> }>;

/** A row's meta line: the state word and the time. */
const metaOf = (run: ProgrammeRun) => [PROGRAMME_RUN_STATE_LABELS[run.state], run.at].filter(Boolean).join(" · ");

/**
 * 「后台步骤记录」: what a module's programme did for the person in the background (the evidence, the analysis, a batch of articles, a weekly
 * report). It is **a record** — each row opens what that run said and wrote, read where the reader is, and there is no session to be sent
 * to and no composer in it: the module's own conversation is the one that is the person's (R19, audit B §2.1 for 虚拟临床研究, the same
 * shape in 循证 GEO: a step used to carry the reader into the run's conversation, which they could neither leave nor take part in).
 *
 * The two modules are consumers of this one drawer: each hands it the way to read its runs and the control-plane project the runs
 * are in (a run's transcript is read from there), and a `version` that changes when its page has read something new — a run began or
 * ended — so the list is read again in place.
 */
export function ProgrammeRunsDrawer({ projectId, load, loadMore, version = null, initialRun = null, readRecord, onClose, inline = false }: {
  projectId: string;
  /** The record, or its first page when the module reads it a page at a time (with `loadMore`). */
  load: () => Promise<ProgrammeRun[] | ProgrammeRunPage>;
  /** The page after `cursor`, read when the reader asks for more. */
  loadMore?: (cursor: string) => Promise<ProgrammeRunPage>;
  version?: string | number | null;
  initialRun?: ProgrammeRun | null;
  readRecord?: ProgrammeRecordReader;
  onClose: () => void;
  /** GEO project work can read the same records as its main surface. */
  inline?: boolean;
}) {
  const [state, setState] = useState<Load>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const [record, setRecord] = useState<ProgrammeRun | null>(initialRun);
  const loader = useRef(load);
  loader.current = load;
  const [more, setMore] = useState<"idle" | "reading">("idle");

  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => loader.current())
      .then(
        (value) => {
          if (!live) return;
          // A refresh reads the first page again; rows the reader already read beyond it stay, after it, with their cursor.
          const first = pageOf(value);
          setState((current) => {
            const tail = current.kind === "ready" ? current.tail.filter((run) => !first.runs.some((row) => runKey(row) === runKey(run))) : [];
            return { kind: "ready", runs: [...first.runs, ...tail], tail, nextCursor: tail.length && current.kind === "ready" ? current.nextCursor : first.nextCursor };
          });
        },
        // A list that was read once is kept when a later read fails: a poll is not a reason to take the record away.
        (error: unknown) => { if (live) setState((current) => (current.kind === "ready" ? current : { kind: "error", message: webErrorMessage(error, { fallback: "暂时无法读取，请稍后重试。" }) })); },
      );
    return () => { live = false; };
  }, [round, version]);
  const reload = useCallback(() => { setState({ kind: "loading" }); setRound((value) => value + 1); }, []);
  const readMore = () => {
    if (state.kind !== "ready" || !state.nextCursor || !loadMore || more === "reading") return;
    setMore("reading");
    void loadMore(state.nextCursor).then(
      (page) => setState((current) => {
        if (current.kind !== "ready") return current;
        const seen = new Set(current.runs.map(runKey));
        const added = page.runs.filter((run) => !seen.has(runKey(run)));
        return { kind: "ready", runs: [...current.runs, ...added], tail: [...current.tail, ...added], nextCursor: page.nextCursor };
      }),
      (error: unknown) => toast.error(webErrorMessage(error, { fallback: "更早的记录暂时无法读取，请稍后重试。" })),
    ).finally(() => setMore("idle"));
  };
  // The list reads itself while a step is going on: a run that ends is on it as ended, without anyone asking.
  const going = state.kind === "ready" && state.runs.some((run) => run.state === "running");
  useEffect(() => {
    if (!going) return undefined;
    const timer = window.setInterval(() => setRound((value) => value + 1), WATCH_MS);
    return () => window.clearInterval(timer);
  }, [going]);

  const content = (
    <>
      {record ? (
        <ProgrammeRunRecord run={record} projectId={projectId} readRecord={readRecord} onBack={() => setRecord(null)} />
      ) : (
        <div data-programme-runs="">
          {state.kind === "loading" ? <RunsSkeleton />
            : state.kind === "error" ? <LoadError message={state.message} onRetry={reload} />
              : state.runs.length === 0 ? <p className="rounded-card border border-border bg-surface-1 px-4 py-10 text-center text-ui text-text-3">AI 还没有在后台做过什么。</p>
                : (
                  <div className="space-y-3">
                    <div className="rounded-card border border-border bg-surface px-2 py-1">
                      <List label="后台步骤记录" divided>
                        {state.runs.map((run) => (
                          <ListRow
                            key={run.runId ?? run.sessionId}
                            leading={<RunStatusDot state={PROGRAMME_RUN_DOT_STATE[run.state]} labelled />}
                            title={run.label}
                            onOpen={() => setRecord(run)}
                            meta={metaOf(run)}
                          />
                        ))}
                      </List>
                    </div>
                    {state.nextCursor && loadMore && <ShowMore remaining={null} unit="项" loading={more === "reading"} onMore={readMore} />}
                  </div>
                )}
        </div>
      )}
    </>
  );
  if (inline) return <section aria-label="任务与成果" className="flex min-w-0 flex-col gap-4">
    <h2 className="text-section font-semibold text-text">{record ? record.label : "任务与成果"}</h2>
    {content}
  </section>;
  return <Drawer title={record ? record.label : "后台步骤记录"} onClose={onClose} widthClassName="max-w-md">{content}</Drawer>;
}

function RunsSkeleton() {
  return (
    <PendingFeedback><div className="animate-pulse rounded-card border border-border bg-surface p-3" aria-hidden="true" data-programme-runs-loading="">
      <div className="space-y-3">
        {["w-2/3", "w-1/2", "w-3/5"].map((width) => (
          <div key={width} className="flex items-start gap-3 py-1.5">
            <div className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-surface-2" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className={cn("h-3.5 rounded bg-surface-2", width)} />
              <div className="h-2.5 w-24 rounded bg-surface-2" />
            </div>
          </div>
        ))}
      </div>
    </div></PendingFeedback>
  );
}

/**
 * A link in what a run wrote: an address on the web opens in a tab of its own, so the reader keeps their place; a path inside the run's
 * workspace (「[claims.json](deliverables/…)」) is its name. The record is read where the reader is, and such a path is no page of this app
 * — pressed, it took the reader to a page that does not exist.
 */
const recordLink = (href: string | undefined, children: ReactNode): ReactNode => (/^https?:\/\//i.test(href ?? "")
  ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-2">{children}</a>
  : <span>{children}</span>);

/** 「14:32」 from an ISO time, or nothing when it is not one. */
function formatClock(value: string): string {
  const at = new Date(value);
  return Number.isFinite(at.getTime()) ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "";
}

/** What one run said and wrote, as the platform kept it: read-only, with no way into the conversation it was made in. */
function ProgrammeRunRecord({ run, projectId, readRecord, onBack }: { run: ProgrammeRun; projectId: string; readRecord?: ProgrammeRecordReader; onBack: () => void }) {
  const [history, setHistory] = useState<PreservedConversationHistory | "error" | null>(null);
  const [files, setFiles] = useState<Array<{ runId: string; path: string; href?: string }> | "error" | null>(null);
  const [round, setRound] = useState(0);
  // What the run has counted so far, read from its record beside the files: an odometer of observed counts, never a percentage.
  const [progress, setProgress] = useState<WebRunProgress | null>(null);
  useEffect(() => {
    let live = true;
    setHistory(null);
    setFiles(null);
    setProgress(null);
    if (readRecord) {
      void readRecord(run).then(value => {
        if (value.history.sessionId !== run.sessionId || value.files.some(file => file.runId !== run.runId)) throw new Error('The handling record does not match the selected run.');
        if (live) { setHistory(value.history); setFiles(value.files); }
      }).catch(() => { if (live) { setHistory('error'); setFiles('error'); } });
      return () => { live = false; };
    }
    void listWebAgentRuns({ projectId }).then((runs) => {
      if (!live) return;
      const seen = new Set<string>();
      const mine = runs.find((candidate) => candidate.sessionId === run.sessionId && (!run.runId || candidate.id === run.runId));
      setProgress(mine ? parseRunProgress(mine.progress) : null);
      setFiles(runs.filter((candidate) => candidate.sessionId === run.sessionId && (!run.runId || candidate.id === run.runId)).flatMap((candidate) => {
        const paths = [...(candidate.artifacts ?? []), ...(candidate.unverifiedArtifacts ?? []), ...(candidate.outputFiles ?? []), ...(candidate.presentedFiles ?? [])];
        return paths.flatMap((path) => {
          const safe = safeWorkspacePath(path);
          const key = `${candidate.id}:${safe}`;
          if (!safe || seen.has(key)) return [];
          seen.add(key);
          return [{ runId: candidate.id, path: safe }];
        });
      }));
    }, () => { if (live) setFiles("error"); });
    const history = run.runId ? getWebConversationHistory(run.sessionId, projectId, run.runId) : getWebConversationHistory(run.sessionId, projectId);
    void history.then(
      (value) => { if (live) setHistory(value); },
      () => { if (live) setHistory("error"); },
    );
    return () => { live = false; };
  }, [run, run.runId, run.sessionId, projectId, round, readRecord]);
  return (
    <div data-programme-run-record="" className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
        <Button variant="text" size="sm" onClick={onBack} className="pl-0"><ChevronLeft size={16} aria-hidden="true" />全部运行</Button>
        <span className="inline-flex items-center gap-2 rounded bg-surface-1 px-2.5 py-1 text-caption tabular-nums text-text-2">
          <RunStatusDot state={PROGRAMME_RUN_DOT_STATE[run.state]} labelled />
          {metaOf(run)}
        </span>
      </div>
      {run.state === "running" && (currentPhaseLabel(progress) || progressCountsLine(progress)) ? (
        <p role="status" data-programme-run-progress="" className="text-caption text-text-3">
          {[currentPhaseLabel(progress), progressCountsLine(progress), progress?.updatedAt ? `更新于 ${formatClock(progress.updatedAt)}` : ""].filter(Boolean).join(" · ")}
        </p>
      ) : null}
      {/* One failure is said once: when the record failed too, its retry reads the files again as well (the same round). */}
      {files === "error" && history !== "error" ? <LoadError message="结果文件暂时读不到。" onRetry={() => setRound((value) => value + 1)} />
        : files && files !== "error" && files.length > 0 ? (
          <div className="rounded-card border border-border bg-surface-1 p-3">
            <p className="mb-2 px-2 text-caption text-text-3">结果文件</p>
            <List label="结果文件" divided>
              {files.map((file) => (
                <li key={`${file.runId}:${file.path}`}>
                  <Link className="flex items-center gap-2 rounded px-2 py-2 text-ui text-link transition-colors duration-fast hover:bg-surface-2 hover:underline" to={file.href ?? `/app/runs/${encodeURIComponent(file.runId)}/files/${file.path.split("/").map(encodeURIComponent).join("/")}`}>
                    <FileText size={16} aria-hidden="true" className="shrink-0 text-text-3" />
                    <span className="min-w-0 truncate">{file.path.split("/").at(-1)}</span>
                  </Link>
                </li>
              ))}
            </List>
          </div>
        ) : files && files !== "error" && run.state !== "running" && history !== null && history !== "error" ? (
          // A finished read with no file is said, not left blank: it is a different fact from files that could not be read.
          <p data-programme-run-nofiles="" className="text-caption text-text-3">这次运行没有产出文件。</p>
        ) : null}
      {history === null ? <RunsSkeleton />
        : history === "error" ? <LoadError message="这次运行的记录暂时读不到。" onRetry={() => setRound((value) => value + 1)} />
          : history.messages.length === 0 ? <p className="rounded-card border border-border bg-surface-1 px-4 py-8 text-center text-ui text-text-3">这次运行还没有留下文字记录。</p>
            : <div className="flex flex-col gap-3">
              {history.messages.map((message) => ({ ...message, text: withoutPlatformText(message.text) })).filter((message) => message.text).map((message) => (
                <article
                  key={message.seq}
                  aria-label={message.role === "user" ? "要求" : "结果"}
                  className={message.role === "user"
                    ? "rounded-card border border-border bg-surface-1 px-4 py-3"
                    : "rounded-card border border-border bg-surface px-4 py-3.5"}
                >
                  {message.role === "user"
                    ? <p className="whitespace-pre-wrap text-ui font-semibold text-text">{message.text}</p>
                    : <MarkdownViewer renderLink={recordLink}>{sourceCitationProse(message.text)}</MarkdownViewer>}
                </article>
              ))}
            </div>}
    </div>
  );
}
