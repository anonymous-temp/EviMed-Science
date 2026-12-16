import { geoConversationCapability, geoConversationChecks, geoConversationRuns, geoConversationSources, geoConversationSourceScope, geoConversationStatus, startGeoConversation, stopGeoConversationRun, type GeoConversationScope } from "@/lib/geoNativeClient";
import { geoChatPath, geoConversationPane, geoIdFromChatPath, geoPanePath } from "@/lib/geoLocation";
import { putConversationReference, recordWebVital, stageVcrConversationReference } from "@/lib/apiClient";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { BLANK_EXAMPLES, errorCodeMessage, RUNTIME_START_RECOVERY, runtimeLockMessage, runtimeStartRecovery, SIMULATED_WALLET_PAGES } from "@evimed/domain";
import { AlertCircle, ArrowUp, FileText, Layers, LoaderCircle, Presentation, Table2 } from "lucide-react";
import "./generalHomeCover.css";
import { createWebRuntimeUiFrame, fetchWebRuntimeStatus, listWebAgentRuns, listWebResearchAgents, renewWebRuntimeUiFrame, releaseWebRuntimeUiFrame, startWebRuntime, webErrorMessage, WebApiError, type WebAgentRun, type WebRuntimeStartStatus, type WebRuntimeUiFrame } from "@/lib/apiClient";
import { sessionOwner, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { prepareRuntimeUiIntent, scopedConversationPath, conversationNavigationState, acknowledgeRuntimeUiIntent, pendingRuntimeUiIntent, registerPendingRuntimeUiIntent, newRuntimeUiIntent, runtimeUiIntentFromState, runtimeUiIntentMarkerFromState, runtimeUiIntentWasLost, type RuntimeUiIntent } from "@/lib/runtimeUiNavigation";
import { bindConversationCapability, conversationCapability } from "@/lib/dispatch";
import { saveToKnowledgeBase } from "@/lib/sourceClient";
import { listPath } from "@/lib/knowledgeNav";
import { getWebSessionSourceScope, putWebSessionSourceScope } from "@/lib/apiClient";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { announceRunsChanged } from "@/lib/runPresentation";
import { CONVERSATION_SETTLED_EVENT, provideFrameSessionSearch, reportPathOf, searchKnowledgeSources, useFrameRunBinding, type FrameSessionSearchResult } from "@/lib/runtimeUiBridge";
import { useFrameReplyChecks } from "@/lib/replyChecks";
import { useResearchBilling } from "@/lib/useResearchBilling";
import { conversationTitle } from "@/lib/conversationTitles";
import { Button } from "@/components/ui/Button";
import { EviMedMark } from "@/components/brand/EviMedMark";
import { ConnectorNeedNotice } from "@/components/runs/ConnectorNeedNotice";
import { SHORTCUT_HELP_TOGGLE_EVENT } from "@/components/ui/ShortcutHelp";
import { useUiStore } from "@/lib/store";
import { isGeoTab } from "@/components/geo/geoTabs";
import { geoProjectPath, useFrameGeoOptions } from "@/components/geo/useFrameGeoOptions";
import { useFrameVcrOptions } from "@/components/vcr/useFrameVcrOptions";
import { isVcrTab, vcrTabPath } from "@/components/vcr/vcrTabs";
import { locateSourceQuote } from "@/lib/sourceClient";
import { PreservedConversation } from "@/components/chat/PreservedConversation";
import { cancelWebAgentRun, dispatchWebAgentRun, putWebResearchSession } from "@/lib/apiClient";

/** What a refused start asks of the reader (`runtimeStartRecovery`). */
type StartRecovery = ReturnType<typeof runtimeStartRecovery>;

/** Why this surface is showing an alert instead of the conversation. */
interface FrameFailure {
  text: string;
  /** Whether building the binding again could plausibly succeed right now. A
   *  retry button offered against a spent budget is a button that is guaranteed
   *  to fail, which is the over-refusal pattern: an unexplained refusal costs
   *  less trust than one whose only offered action cannot work. */
  retryable: boolean;
  /** A specific conversation could not be opened: offer a new one beside the
   *  retry, which would only ask for the same conversation again. */
  newTask?: boolean;
  /** The code the control plane refused with, when it named one. The sentence
   *  comes from the dictionary; the code is kept because one refusal has an
   *  action of its own (`SIMULATED_CREDITS_EXHAUSTED`). */
  code?: string | null;
  /**
   * What the refusal asks of the reader, which decides the action beside the
   * retry: `spend` is the one cause the allowance page can lift, `wait` the
   * results the project already holds, `autopilot` the page of scheduled
   * tasks. Absent for a failure this surface observed itself, which has no
   * cause to act on but a retry. Until 2026-10-07 every refusal the control
   * plane classed as a ceiling or a hold read as a spending one, and a
   * conversation held by a cleanup offered only 「查看额度」 (audit B03).
   */
  recovery?: StartRecovery;
}

/**
 * The refusal of a deployment whose wallet is simulated: the allowance is below
 * what the task needs, or empty. What lifts it is a simulated top-up, so the
 * action offered is the simulated recharge page — not the allowance page, which
 * only states the position.
 */
const SIMULATED_CREDITS_EXHAUSTED = "simulated_credits_exhausted";

/** A failure this surface observed itself — a timer, a native error frame —
 *  where no control-plane refusal exists to explain. */
function frameFailure(text: string): FrameFailure {
  return { text, retryable: true };
}

/**
 * A refusal the control plane explained, rendered instead of discarded.
 *
 * `createWebRuntimeUiFrame` rejects with a `WebApiError` carrying the code, the
 * declared amounts and the reset moment, and every one of them used to end in
 * one sentence about the connection — five distinct causes
 * (an expired login, a project that is gone, a disabled surface, a CSRF
 * mismatch, a network fault) collapsed into one sentence that suggests the
 * fault is transient and invites an immediate retry.
 *
 * SCOPE, stated because the gap is easy to mistake for a bug here: the spend
 * cap and the autopilot hold are NOT enforced on this call. `authorizeMethod`
 * (runtimeUiServer.mjs) checks them only for `session/prompt`, i.e. when the
 * researcher presses Send inside the kernel's own application, and that refusal
 * is delivered as a JSON error frame on the mux to third-party code we do not
 * own (runtimeUiMuxProxy.mjs `rejectStream`). No React component is on that
 * path. This function renders what does reach us.
 */
function refusedFrame(error: unknown): FrameFailure {
  const text = webErrorMessage(error, { fallback: "对话暂时无法连接，请重试。" });
  if (!(error instanceof WebApiError)) return frameFailure(text);
  // A 401 is already being handled elsewhere — `fetchWithWebAuth` announces the
  // ended session and the shell moves to the login route — so a retry here
  // would race that, not fix it.
  return failureFor(runtimeStartRecovery(error.code, error.status), text, error.code, error.status !== 401, error.reason);
}

/**
 * The failure a refusal is shown as, by what it asks of the reader
 * (`runtimeStartRecovery`; one table for the start call, the binding and the
 * frame's own notice page, which used to disagree). The sentence is the
 * dictionary's except for the three causes whose dictionary sentence points at
 * something this page does not offer or offers differently: the cleanup that
 * outlasted the wait, the autopilot hold, and the slot cap.
 */
function failureFor(recovery: StartRecovery, text: string, code: string | null | undefined, retryable = true, reason?: string | null): FrameFailure {
  switch (recovery) {
    // A spending ceiling is lifted on the allowance page, not by asking again; the simulated
    // allowance has a page of its own (`SIMULATED_CREDITS_EXHAUSTED`).
    case "spend": return { text, retryable: false, recovery, code };
    case "wait": return { text: CLEANUP_GAVE_UP_TEXT, retryable, recovery, code };
    // Why the runtime is held decides the sentence and the way out (`RUNTIME_LOCK_REASONS`): only a scheduled task's hold ends on the
    // tasks page. A step of a study (or the platform's own job) says what it is, and has nowhere to send the reader but the retry.
    case "autopilot":
      if (reason === "module-step" || reason === "platform-task") return { text: runtimeLockMessage(reason), retryable, code };
      return { text: AUTOPILOT_HOLD_TEXT, retryable, recovery, code };
    case "slots": return { text: RUNTIME_SLOT_CAP_TEXT, retryable, recovery, code };
    default: return { text, retryable, recovery, code };
  }
}

/** The slot cap, said as what it is. On 2026-09-15 the only runtime slot of
 *  the deployment was taken and the shell told the second reader that "cold
 *  starts sometimes take longer" — a retry loop against a limit that no wait
 *  could lift. What helps is a running conversation ending, or stopping one —
 *  which is done in the conversation itself, from its own composer or from the
 *  menu on its row in the sidebar. The frame's own notice page says the same
 *  words (`runtimeUiServer.mjs`). */
const RUNTIME_SLOT_CAP_TEXT = "你同时进行的任务已达上限，先结束一个再试。";

/**
 * The previous task's runtime is still being cleaned up (`runtime_cleanup_required`), or is stopping
 * (`runtime_busy`): the platform is finishing something, and the control plane retries it by itself.
 * Said on the cover, never as an alert: nothing has failed. The opening asks again by itself, at the pace
 * the control plane named and then 3, 5, 8 and 15 seconds, for two minutes; past that the cleanup is taking
 * longer than a wait is worth, and the alert says so with 重试 and the way to what the project already holds.
 * Until 2026-10-07 this arrived as 「查看额度」 and nothing else, for as long as the hold stood (audit B03).
 */
const CLEANUP_LINE = "正在清理上一次任务的运行环境，完成后自动继续";
const CLEANUP_RETRY_MS = [3_000, 5_000, 8_000, 15_000] as const;
const CLEANUP_WAIT_MS = 120_000;
const CLEANUP_GAVE_UP_TEXT = "运行环境还没有清理完成，暂时不能继续这个对话。稍后再试，已有成果可以先阅读。";

/** The project's own scheduled research holds its runtime: it ends by itself, and the page that lists it is 定时任务. */
const AUTOPILOT_HOLD_TEXT = "这个项目正在执行你设定的定时任务，结束后即可继续。";

/**
 * Every research environment of the deployment is taken (2026-10-05).
 *
 * Not the researcher's own ceiling above — that one is theirs to lift and stays
 * a refusal — but the host's: its slots are shared with other products and are
 * not raised, so a start that finds them all taken is a place in line. The
 * cover says so in one plain line and the opening asks again by itself, at the
 * pace the control plane named (`Retry-After`) and widening to the last rung
 * here, for as long as the reader stays on this conversation; it starts when a
 * slot frees. Said on the cover, never as an alert: nothing has failed.
 */
const ROOM_FULL_LINE = "所有运行环境都在使用中，空出后会自动开始。";
const ROOM_RETRY_MS = [5_000, 8_000, 12_000, 15_000] as const;

/** Which wait a refused start is, when it is one: the code decides (`runtimeStartRecovery`). */
function startRefusal(error: unknown): "room" | "cleanup" | null {
  if (!(error instanceof WebApiError)) return null;
  const recovery = runtimeStartRecovery(error.code, error.status);
  return recovery === "room" ? "room" : recovery === "wait" ? "cleanup" : null;
}

/**
 * A start waiting for plugin settings or memory maintenance.
 *
 * The control plane waits for an apply itself before it refuses (20 s,
 * `PluginService.withAdmission`), so this is what is left when the wait ran
 * out. It is not a failure and not a ceiling: the first conversation after a
 * release met it for the ten to forty seconds the apply took, and the page
 * said 「对话暂时打不开」 (2026-10-04). The shell says what is happening and
 * opens the conversation again by itself, a few times, before it calls it one.
 */
/**
 * Which codes wait is data, not a list kept here: every code the domain's recovery table says is `preparing` (UX-busy-codes-from-
 * registry, E6 #12). The cover line is the code's own where one is written below, and a plain one for any other.
 */
export const PREPARING_CODES: ReadonlySet<string> = new Set(Object.entries(RUNTIME_START_RECOVERY).filter(([, recovery]) => recovery === "preparing").map(([code]) => code));
const PREPARING_OWN_LINES: Readonly<Record<string, string>> = {
  plugin_apply_in_progress: "正在准备运行环境",
  memory_source_cleanup_busy: "正在整理记忆",
  memory_context_publication_busy: "正在准备项目记忆",
  runtime_prompt_admission_busy: "正在接收上一条输入",
};
type PreparingCode = string;
export function preparingLine(code: PreparingCode): string {
  return PREPARING_OWN_LINES[code] ?? "正在准备，稍后自动打开";
}
function isPreparingCode(code: unknown): code is PreparingCode {
  return typeof code === "string" && PREPARING_CODES.has(code);
}
function preparationFailure(code: PreparingCode): FrameFailure {
  const text = code === "plugin_apply_in_progress"
    ? "正在为这个项目准备运行环境，自动等待已结束。请重试。"
    : code === "memory_source_cleanup_busy" ? "整理记忆超时，请稍后重试。" : "等待超时，请稍后重试。";
  return { ...frameFailure(text), code };
}
const PREPARING_RETRY_MS = 2_000;
const PREPARING_RETRY_LIMIT = 5;
const PREPARING_WAIT_MS = 120_000;

/**
 * A refusal the frame's own document announced.
 *
 * The runtime-UI origin serves a notice page when the session cannot be
 * opened, and that page now posts the code and the sentence it rendered. It is
 * read through the same table as the start call (`runtimeStartRecovery`), so
 * one cause is one screen: a conversation refused because the deployment is
 * already at its runtime limit is freed, a spending ceiling goes to the page
 * that states it, and neither is a retry loop.
 */
function noticedFrame(code: string, detail: string, title: string): FrameFailure {
  // A notice whose title says it all sends no detail (「项目正忙，请稍后再试」).
  const text = detail || title || (code === "runtime_limit_exceeded" ? RUNTIME_SLOT_CAP_TEXT : errorCodeMessage(code));
  return failureFor(runtimeStartRecovery(code), text, code);
}

/**
 * The refusal of this opening's own start, when it is one a wait will not lift.
 *
 * Read from the start call the opening makes itself rather than from a status
 * snapshot: a refusal recorded by an earlier attempt must not fail the retry
 * the reader pressed after freeing a slot. What is a wait goes to the cover
 * (`waitToStart`) before it gets here, and what is no refusal of the start
 * (a rate limit, a slow answer) is left to the frame's own document to show.
 */
function refusedStart(error: unknown): FrameFailure | null {
  if (!(error instanceof WebApiError)) return null;
  const recovery = runtimeStartRecovery(error.code, error.status);
  // The opening goes on: the frame's own start waits for the apply (and the
  // notice page retries the opening if it does not end in time).
  if (recovery === "preparing" || recovery === "retry" || recovery === "room") return null;
  return failureFor(recovery, webErrorMessage(error, { fallback: "对话暂时无法连接，请重试。" }), error.code, true, error.reason);
}

const SESSION_ID = /^[A-Za-z0-9_-]{1,160}$/;

/** What a member of a module project is told when the frame asks for the owner's file or source, or to keep a file. */
const MEMBER_OPEN_TEXT = "这份内容在项目所有者的资料里，请在对话右侧查看。";
/** What a research-tool pick that failed says (2026-12-12). The previous choice is back in each case; only a failure the
 *  platform may get past offers 重试, because a tool this deployment does not offer will not appear by trying again. */
const CAPABILITY_PICK_FAILED_TEXT = "科研工具暂时无法选择，已保留原来的选择，请重试。";
const CAPABILITY_CLEAR_FAILED_TEXT = "没能取消科研工具，已保留原来的选择，请重试。";
const CAPABILITY_UNOFFERED_TEXT = "这项科研工具现在不可用，已保留原来的选择。可以直接提问。";
const MEMBER_SAVE_TEXT = "只有项目所有者可以把这份文件存入知识库。";

/**
 * A delivered file's path as the frame names it, or null. The frame is
 * third-party-composed code on another origin: the path becomes part of a
 * route here, so it is held to a workspace-relative shape — no leading slash,
 * no backslash, no `.` or `..` segment — before it is used.
 */
function artifactPath(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 1024 || value.startsWith("/") || value.includes("\\")) return null;
  const segments = value.split("/");
  return segments.every((segment) => segment && segment !== "." && segment !== "..") ? value : null;
}

/**
 * The moments of opening a conversation that have a deadline of their own.
 * The first three are the runtime's start as the control plane reports it
 * (`startStage`: preparing, carrying a remote session's files over, the
 * kernel coming up); `interface` is the kernel's application loading in the
 * frame. They time the wait and are never shown: the reader sees one quiet
 * line, not the machinery (UI plan §2.2 #3).
 */
type OpenMoment = "environment" | "sync" | "kernel" | "interface";

/**
 * How long a moment may take before this surface stops waiting, counted from
 * the last sign of progress rather than from the click.
 *
 * One 30 s deadline used to cover everything, and on 2026-09-19 it fired on a
 * start that was working: a cold runtime, then 4.5 MB of application over the
 * researcher's link, then the kernel's first calls, each on time and together
 * over 30 s (the owner's screenshot, 10:43). The runtime's three moments share
 * one allowance that each new moment restarts (preparing may include retiring
 * an idle runtime of the same account first, `makeRoomFor`); loading the
 * interface is the download, and the frame reporting that its bridge booted
 * restarts the count. Opening the task has its own 20 s deadline below.
 */
const OPEN_DEADLINES_MS: Record<OpenMoment, number> = {
  environment: 90_000, sync: 90_000, kernel: 90_000, interface: 60_000,
};
/** One sentence for every stalled moment: which one stalled goes to the console, for whoever diagnoses it. */
const OPEN_TIMEOUT_TEXT = "打开超时，请重试";
const RECONNECT_GRACE_MS = 15_000;

// Count foreground time only: browsers can suspend the frame and its callbacks in a hidden
// tab. Repeated visibility notifications must not extend a genuinely stalled opening.
function foregroundDeadline(delay: number, expire: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let remaining = delay;
  let since: number | null = null;
  const schedule = () => {
    if (document.visibilityState === "hidden") {
      clearTimeout(timer);
      if (since !== null) remaining = Math.max(0, remaining - (performance.now() - since));
      since = null;
    } else if (since === null) {
      since = performance.now();
      timer = setTimeout(() => {
        if (document.visibilityState === "hidden") schedule();
        else expire();
      }, remaining);
    }
  };
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return () => { document.removeEventListener("visibilitychange", schedule); clearTimeout(timer); };
}

/**
 * How a renewal that failed is retried: silently, and at widening intervals.
 *
 * On 2026-09-20 one renewal that threw in the browser covered a working
 * conversation with a blocking alert — all 52 renewals of that day reached the
 * server and all 52 answered 200, so the one the reader saw was a local
 * network blip. A blip is waited out, not announced, and the lease it renews
 * lasts far longer than this ladder.
 */
const RENEW_RETRY_MS = [1_000, 3_000, 10_000, 30_000] as const;

/**
 * What covers the conversation area while a conversation opens: its title,
 * when the shell knows it, and one quiet line. When it is ready the
 * conversation simply appears.
 *
 * Until 2026-09-23 a cold start showed its moments as a checklist — 准备环境 ·
 * 启动内核 · 载入界面 · 打开对话 — with a sentence about each after five
 * seconds. That described the machinery rather than the conversation, named
 * the kernel, and made every project switch read as a restart (UI plan §2.2
 * #3); how long each moment may take still decides when this gives up.
 */
/** What a cold open says about its time once it has been going a while (UX-16): an expectation, never a list of steps. */
export const OPEN_EXPECTATION_AFTER_MS = 15_000;
export const OPEN_SLOW_AFTER_MS = 90_000;
const OPEN_EXPECTATION_TEXT = "首次打开通常需要 1–2 分钟";
const OPEN_SLOW_TEXT = "比平时慢，仍在打开";

export function FrameSkeleton({ title = null, line = "正在打开" }: { title?: string | null; line?: string }) {
  // Only the plain opening line grows a second one; a caller with a line of its own has said what it is waiting for.
  const [waited, setWaited] = useState<0 | 1 | 2>(0);
  useEffect(() => {
    if (line !== "正在打开") return undefined;
    const first = setTimeout(() => setWaited(1), OPEN_EXPECTATION_AFTER_MS);
    const second = setTimeout(() => setWaited(2), OPEN_SLOW_AFTER_MS);
    return () => { clearTimeout(first); clearTimeout(second); };
  }, [line]);
  return (
    <div role="status" aria-live="polite" data-frame-skeleton="" className="absolute inset-0 z-sticky flex flex-col items-center justify-center gap-3 bg-bg px-6 text-center">
      <div aria-hidden="true" className="grid h-11 w-11 place-items-center rounded-panel border border-border bg-surface text-accent shadow-e1">
        <LoaderCircle size={20} className="motion-safe:animate-spin" />
      </div>
      <div className="flex flex-col items-center gap-1">
        {title && <p className="line-clamp-2 max-w-content-narrow text-section font-semibold text-text">{title}</p>}
        <p className="text-ui text-text-3">{line}</p>
        {waited > 0 && <p className="text-caption text-muted">{waited === 2 ? OPEN_SLOW_TEXT : OPEN_EXPECTATION_TEXT}</p>}
      </div>
    </div>
  );
}

/** What the cover's box holds at most: what the frame's bridge takes as a draft (see the `draft` bound below). */
const COVER_DRAFT_MAX_CHARS = 100_000;

/** Only an opening that creates a plain new conversation with no brief of its own has a composer to fill. */
const NATIVE_DELIVERY_LIMIT = 128; // The bridge bounds its own request table at the same size.
type DeliveredRuntimeIntent = Pick<RuntimeUiIntent, "kind" | "projectId" | "requestId" | "sessionId" | "owner" | "scope"> & {
  command: object;
  generation: number;
};

function coverTakesText(intent: RuntimeUiIntent | null, scope: unknown): boolean {
  return intent?.kind === "create" && intent.draft === undefined && intent.panel !== "schedules" && !scope;
}

interface HomeSubmission {
  owner: string; projectId: string; openingId: string; dispatchId: string; text: string;
  sessionId: string | null;
  phase: "opening" | "ready" | "sending" | "failed";
  error?: string;
}

/**
 * The cover of a new conversation: the same quiet line, under a box that takes what the reader has come to say.
 *
 * A new conversation has nothing to show but its composer, and that composer is the kernel's, so it cannot exist until the runtime and
 * the kernel's application have (up to a minute over a poor line, 2026-10-31). What is typed here goes to the composer as its draft when
 * the conversation opens, by the path a capability card's brief takes. Sending explicitly on the home cover commits that text to
 * the acknowledged session. Unsubmitted text stays editable until the opening is acknowledged: whatever the composer was not handed (text
 * typed before the hand-over's acknowledgement, or after it) goes to the opened conversation as one more draft (`coverFollowUp`).
 * It takes focus only from nobody and never on a touch screen, where focus would raise a keyboard over the page.
 */
const draftIcons = [FileText, Table2, Presentation] as const;

function ConversationCover({ line, draft, onDraft, generalHome, displayName, submission, onSend, onWithdraw }: {
  line?: string; draft: string; onDraft: (value: string) => void; generalHome: boolean; displayName?: string;
  submission: HomeSubmission | null; onSend?: () => void; onWithdraw?: () => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body && window.matchMedia("(hover: hover)").matches) box.current?.focus();
  }, []);
  if (generalHome) {
    return (
      <div data-frame-skeleton="" data-general-home="" className="conversation-home-cover home-draft-cover">
        <div className="home-draft-layout">
          <h1 className="home-draft-greeting">{displayName ? `${displayName}，` : ""}我能帮你做些什么？</h1>
          <div className="home-draft-pill">
            <textarea ref={box} rows={2} maxLength={COVER_DRAFT_MAX_CHARS} value={draft}
              aria-label="输入你想做的事" placeholder="询问 EviMed"
              readOnly={Boolean(submission)} onChange={event => onDraft(event.target.value)}
              onKeyDown={event => {
                if (!onSend || event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
                  || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                if (!event.repeat) onSend();
              }} />
            <div className="home-draft-toolbar">
              <div className="home-draft-toolbar-left">
                <button type="button" data-home-workflow-pending="" disabled aria-label="科研工具正在准备">
                  <Layers size={16} aria-hidden="true" />
                  <span>科研工具</span>
                </button>
              </div>
              {onSend ? <button type="button" className="home-draft-opening" aria-label={submission?.phase === "failed" ? "重试发送" : "发送"}
                disabled={!draft.trim() || Boolean(submission && submission.phase !== "failed")} onClick={onSend}>
                <ArrowUp size={20} aria-hidden="true" />
              </button> : <span className="home-draft-opening" aria-hidden="true"><LoaderCircle size={16} className="motion-safe:animate-spin" /></span>}
            </div>
          </div>
          <div className="home-draft-below">
            {draft.trim() === "" && <ul aria-label="任务建议">
              {draftIcons.map((Icon, index) => {
                const example = BLANK_EXAMPLES[index];
                return <li key={example.label}>
                  <button type="button" onClick={() => { onDraft(example.draft); box.current?.focus(); }}>
                    <Icon size={16} aria-hidden="true" />{example.label}
                  </button>
                </li>;
              })}
            </ul>}
            <p role="status" aria-live="polite" className={line || submission ? "home-draft-status" : "sr-only"}>{
              submission?.error ?? line ?? (submission ? submission.phase === "opening" ? "对话就绪后将发送" : "正在发送" : "正在打开")
            }</p>
            {onWithdraw && <Button variant="ghost" onClick={onWithdraw}>撤回待发送</Button>}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div data-frame-skeleton="" className="conversation-home-cover absolute inset-0 z-sticky flex flex-col items-center justify-center gap-6 overflow-y-auto bg-bg px-6 py-10 text-center">
      <div className="flex flex-col items-center gap-3">
        <div className="conversation-home-mark shadow-e1"><EviMedMark className="h-9 w-9" /></div>
        <span className="text-caption tracking-wide text-brand-ink">EviMed Science</span>
      </div>
      <h1 className="text-display font-semibold text-text">今天想做点什么？</h1>
      <textarea
        ref={box}
        aria-label="输入你想做的事"
        placeholder="输入你想做的事"
        rows={3}
        maxLength={COVER_DRAFT_MAX_CHARS}
        value={draft}
        onChange={(event) => onDraft(event.target.value)}
        className="conversation-home-input w-full max-w-read resize-none rounded-composer border border-border-control bg-surface px-5 py-4 text-body text-text transition-colors duration-fast placeholder:text-text-3 hover:border-text-3 focus:border-focus-input"
      />
      <p role="status" aria-live="polite" className="inline-flex items-center gap-2 text-caption text-text-3">
        <LoaderCircle size={16} aria-hidden="true" className="motion-safe:animate-spin" />
        <span>{line ?? "正在打开"}</span>
      </p>
    </div>
  );
}

/**
 * The way from a refused conversation to the page that states the ceiling:
 * 设置's usage section, which a deployment that bills research calls 额度
 * and every other calls 用量, so the button says what the page is called
 * (`useResearchBilling`; unknown reads as the usage wording, which is true
 * everywhere). Its own component so that the allowance is read only when a
 * ceiling has actually refused a conversation, not by every one that opens.
 */
function UsageButton() {
  const navigate = useNavigate();
  const { enabled } = useResearchBilling();
  return <Button variant="ghost" onClick={() => navigate("/app/account?tab=usage")}>{enabled ? "查看额度" : "查看用量"}</Button>;
}

/**
 * The way from a conversation the simulated allowance refused to the page that
 * lifts the refusal. The refusal's own code says the wallet is simulated, so
 * this needs no allowance read to know what to call itself.
 */
function SimulatedRechargeButton() {
  const navigate = useNavigate();
  return <Button variant="ghost" onClick={() => navigate(SIMULATED_WALLET_PAGES.recharge)}>去模拟充值</Button>;
}

/**
 * The kernel's own application, on its own origin and immutable project frame.
 *
 * Rendered by the shell rather than by the chat route (`SessionFrameHost`), so
 * that leaving the conversation for any other page hides this rather than
 * unmounting it. An unmount DELETEs the binding, and the next visit paid for a
 * new container document, a new websocket and a fresh kernel handshake — seven
 * times in twenty-five minutes on production (2026-09-20 walk, fact 1).
 *
 * `active` is the conversation surface being on screen in this project:
 * inactive frames keep their document and their lease and send nothing.
 */
export function RuntimeUiFrame({ projectId, displayName, origin, scope: scopeInput, scopeOwner = false, sessionId = null, active = true, mirrorAddress = true, suspended = false, onRelease, onPaneAcknowledged, onHomeChange }: {
  projectId: string;
  displayName?: string;
  onHomeChange?: (visible: boolean) => void;
  origin: string;
  scope?: GeoConversationScope;
  /**
   * In a module conversation (`scope`), whether the person owns the module project. The owner's files, sources and knowledge base are
   * read through their own projects as anywhere else; a member reaches only what the module's routes serve, so the rest is not run.
   */
  scopeOwner?: boolean;
  /** The conversation this surface should be showing: the chat address's, or the one a task's page asks for. */
  sessionId?: string | null;
  active?: boolean;
  /**
   * Whether the conversation on screen is the page's address. On the chat surface it is, and the address follows the kernel (an opened
   * conversation is written to the URL). Placed over a task's pane it is not — the address is the task's, and the conversation is an
   * execution of it — so an acknowledged opening must leave the address where it is.
   */
  mirrorAddress?: boolean;
  /** A non-addressed pane may consume an acknowledged creation and adopt the actual session. */
  onPaneAcknowledged?: (requestId: string, sessionId: string) => void;
  /** The address does not yet name a conversation and the shell is finding
   *  one: hold the opening request, but let the runtime warm up meanwhile. */
  suspended?: boolean;
  /** Handed each release of this frame's binding as it goes out. The control
   *  plane answers once the frame's connections are closed, which is when its
   *  runtime's slot is free for another project (`SessionFrameHost`). */
  onRelease?: (released: Promise<void>) => void;
}) {
  // An equivalent descriptor on returning from results must keep the resident frame.
  const scopeProvided = scopeInput != null;
  const scopeGeoId = scopeInput?.geoProjectId;
  const scopeSessionId = scopeInput?.sessionId;
  const scope = useMemo<GeoConversationScope | undefined>(() => scopeProvided
    ? {kind:'geo',geoProjectId:scopeGeoId ?? '',sessionId:scopeSessionId ?? ''} : undefined, [scopeProvided,scopeGeoId,scopeSessionId]);
  const startCurrentRuntime = useCallback(() => scope ? startGeoConversation(scope) : startWebRuntime({ projectId, opening: true }), [scope, projectId]);
  const readCurrentRuns = useCallback(() => scope ? geoConversationRuns(scope) : listWebAgentRuns({ projectId }), [scope, projectId]);
  const readCurrentChecks = useCallback(() => scope ? geoConversationChecks(scope) : Promise.resolve(null), [scope]);
  const location = useLocation();
  const navigate = useNavigate();
  const onReleaseRef = useRef(onRelease);
  const onPaneAcknowledgedRef = useRef(onPaneAcknowledged); onPaneAcknowledgedRef.current = onPaneAcknowledged;
  onReleaseRef.current = onRelease;
  const mirroredSession = useRef<{ sessionId: string; attempt: number } | null>(null);
  const iframe = useRef<HTMLIFrameElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const [binding, setBinding] = useState<WebRuntimeUiFrame | null>(null);
  const [ready, setReady] = useState(false);
  const [readyGeneration, setReadyGeneration] = useState(0);
  // Counts the frame documents that announced themselves: the bridge inside
  // posts `booted` as soon as it runs, before the kernel's application is
  // ready, and that is the earliest moment it can receive anything.
  const [booted, setBooted] = useState(0);
  // The task the frame shows: the session it opened, or — while the reader is
  // in a delegated child's view — that child's root task. The run bound to it
  // is what the frame's cards and panels draw.
  const [frameTask, setFrameTask] = useState<string | null>(null);
  // The catalogue, for turning a capability id into the {id, version} pair a
  // binding needs. Read once per surface; a tool the deployment does not offer
  // is a choice this shell refuses rather than binds.
  const capabilityAgentsRead = useRef<Promise<Map<string, { agentId: string; agentVersion: string }> | null> | null>(null);
  const capabilityAgentsOwner = useRef<string | null>(null);
  const confirmedCapability = useRef<string | null>(null);
  // The session `confirmedCapability` is the control plane's answer for. `confirmedCapability` alone cannot say "bound to
  // nothing" from "not read yet", and a pick in a conversation whose binding is known needs no read (UX-6c).
  const confirmedFor = useRef<string | null>(null);
  // Asks again for the binding of the conversation on screen; set by the effect that reads it (UX-8).
  const rereadCapability = useRef<(() => void) | null>(null);
  const knownBoundCapability = useRef<{ sessionId: string; capabilityId: string | null } | null>(null);
  const capabilitySelection = useRef(0);
  const capabilityBindingQueue = useRef<Promise<void>>(Promise.resolve());
  const currentFrameTask = useRef(frameTask); currentFrameTask.current = frameTask;
  const currentSessionTarget = useRef(sessionId); currentSessionTarget.current = sessionId;
  const readCapabilityAgents = useCallback(() => {
    const owner = sessionOwner();
    if (capabilityAgentsOwner.current !== owner) { capabilityAgentsRead.current = null; capabilityAgentsOwner.current = owner; }
    if (capabilityAgentsRead.current) return capabilityAgentsRead.current;
    const read = listWebResearchAgents().then((agents) => owner === sessionOwner()
      ? new Map(agents.map((agent) => [agent.id, { agentId: agent.id, agentVersion: agent.version }])) : null).catch(() => null);
    capabilityAgentsRead.current = read;
    void read.then((catalogue) => { if (!catalogue && capabilityAgentsRead.current === read) capabilityAgentsRead.current = null; });
    return read;
  }, []);
  // The capability the task on screen is bound to, as the control plane said
  // it: what decides whether the 「循证 GEO」 chip carries its options.
  const [frameCapability, setFrameCapability] = useState<string | null>(null);
  // The latest `geo-options` handler, read by the message listener.
  const geoOptionsHandler = useRef<((change: { sessionId?: unknown; coverageDays?: unknown; engines?: unknown }) => void) | null>(null);
  // The latest `vcr-options` handler, read by the message listener.
  const vcrOptionsHandler = useRef<((change: { sessionId?: unknown; start?: unknown; intendedUse?: unknown }) => void) | null>(null);
  const theme = useUiStore((state) => state.theme);
  const [pending, setPending] = useState(false);
  const [navigated, setNavigated] = useState(false);
  const [reconnectStalled, setReconnectStalled] = useState(false);
  const [nativeHome, setNativeHome] = useState(false);
  const [error, setError] = useState<FrameFailure | null>(null);
  /** A renewal that failed, kept while it is retried underneath. */
  const [leaseFailure, setLeaseFailure] = useState<{ text: string; final: boolean } | null>(null);
  /** The lease this frame holds has run out. Timed rather than polled. */
  const [leaseExpired, setLeaseExpired] = useState(false);
  /** The kernel's own page said it cannot reconnect — a different fact from a
   *  renewal failing, and the one the reader can do nothing silent about. */
  const [nativeError, setNativeError] = useState<string | null>(null);
  const [renewing, setRenewing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const owner = sessionOwner();
  const documentAttempt = useMemo(() => ({ owner, projectId, origin, attempt, scope }), [owner, projectId, origin, attempt, scope]);
  const [startedAttempt, setStartedAttempt] = useState<typeof documentAttempt | null>(null);
  const boundAttempt = useRef<typeof documentAttempt | null>(null);
  // What was typed on a new conversation's cover, until the frame has been handed it (`ConversationCover`).
  const [coverDraft, setCoverDraft] = useState<{ requestId: string; text: string } | null>(null);
  const [homeSend, setHomeSend] = useState<HomeSubmission | null>(null);
  const committedSend = useRef<HomeSubmission | null>(null);
  const updateHomeSend = useCallback((value: HomeSubmission | null) => {
    committedSend.current = value;
    setHomeSend(value);
  }, []);
  const coverDraftRef = useRef("");
  // What the frame was handed of it for this opening (`frameId:requestId`), and the follow-up draft sent at the acknowledgement.
  const coverHanded = useRef<{ key: string; text: string } | null>(null);
  const coverFollowUp = useRef<{ requestId: string; owner: string; sessionId: string; opening: string } | null>(null);
  // The runtime's settings are being applied, so the opening is tried again by
  // itself: said on the cover instead of an alert, until the
  // conversation opens or the tries run out.
  const [preparing, setPreparing] = useState<PreparingCode | null>(null);
  const preparingRetries = useRef(0);
  const preparingSince = useRef<number | null>(null);
  const preparingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The opening is standing in line, and for what: every research environment is
  // taken (`runtime_capacity_full`) or the previous task's is still being cleaned up
  // (`CLEANUP_LINE`). The cover says so and the opening asks again by itself until
  // it can start. One timer serves both, `waitKind` is its reference copy, and a
  // cleanup is waited for only so long (`CLEANUP_WAIT_MS`).
  const [waiting, setWaiting] = useState<"room" | "cleanup" | null>(null);
  const waitKind = useRef<"room" | "cleanup" | null>(null);
  const waitAsks = useRef(0);
  const waitSince = useRef(0);
  const roomTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const roomHold = useRef({ active, suspended });
  roomHold.current = { active, suspended };
  // The control plane's account of the runtime start this opening waits on.
  const [startStatus, setStartStatus] = useState<WebRuntimeStartStatus | null>(null);
  const incoming = useRef(0);
  const outgoing = useRef(0);
  // Conversation searches waiting for the frame's answer, by request id.
  const searches = useRef(new Map<string, (result: FrameSessionSearchResult) => void>());
  const currentRequest = useRef<RuntimeUiIntent | null>(null);
  const deliveredRequests = useRef(new Map<string, DeliveredRuntimeIntent>());
  const lastSent = useRef("");
  const releaseBinding = useRef<(() => void) | null>(null);
  const currentBinding = useRef<WebRuntimeUiFrame | null>(null);
  const bindingOwner = useRef<string | null>(null);
  const renewBinding = useRef<(() => void) | null>(null);
  const recoveryAttempted = useRef(false);
  const nativeReady = useRef(false);
  const settledRequest = useRef<string | null>(null);
  currentBinding.current = binding;
  const frameId = binding?.frameId;
  useEffect(() => subscribeSessionBoundary(() => {
    boundAttempt.current = null;
    setStartedAttempt(null);
    bindingOwner.current = null;
    deliveredRequests.current.clear();
    currentRequest.current = null;
    settledRequest.current = null;
    lastSent.current = "";
    coverHanded.current = null;
    coverFollowUp.current = null;
    capabilitySelection.current += 1;
    knownBoundCapability.current = null;
    capabilityBindingQueue.current = Promise.resolve();
    setCoverDraft(null);
    updateHomeSend(null);
  }), [updateHomeSend]);
  // A maintenance retry remounts the frame for the same opening.
  const opening = useMemo<{ intent: RuntimeUiIntent; implicit: boolean; mirroredAttempt?: number } | null>(() => {
    // A frame the reader is not looking at holds its document and its lease
    // and commands nothing: two cached projects must not both open a session.
    if (!active || suspended) return null;
    const explicit = runtimeUiIntentFromState(location.state, projectId);
    if (explicit) return (!sessionId || explicit.sessionId === sessionId) && (scope ? explicit.scope?.geoProjectId === scope.geoProjectId && explicit.scope.sessionId === scope.sessionId : !explicit.scope) ? { intent: explicit, implicit: false } : null;
    if (scope && sessionId !== scope.sessionId) return null;
    const marker = runtimeUiIntentMarkerFromState(location.state, projectId);
    if (marker && marker.requestId === settledRequest.current) return null;
    const pending = marker ? null : pendingRuntimeUiIntent(projectId, sessionId, scope);
    if (pending) return { intent: pending, implicit: false };
    // The frame may select or clear another session before the router commits its new address.
    // An address that arrived as a mirror stays consumed for that frame attempt.
    const mirror = mirroredSession.current;
    return {
      implicit: true,
      mirroredAttempt: mirror?.sessionId === sessionId ? mirror.attempt : undefined,
      intent: { kind: sessionId ? "open" : "create", projectId, requestId: crypto.randomUUID(), owner: sessionOwner(),
        sessionId: sessionId ?? crypto.randomUUID(), ...(scope ? {scope} : {}) },
    };
  }, [active, suspended, location.state, projectId, sessionId, scope]);
  // A pane can also acknowledge the opening in place, without a route change.
  const intent = opening?.implicit && (opening.mirroredAttempt === attempt ||
    (mirroredSession.current?.sessionId === sessionId && mirroredSession.current?.attempt === attempt))
    ? null : opening?.intent ?? null;
  const coverRequestId = intent?.requestId;
  const coverText = coverDraft && coverDraft.requestId === coverRequestId ? coverDraft.text : "";
  const homeSubmission = homeSend && active && homeSend.owner === sessionOwner() && homeSend.projectId === projectId
    && (homeSend.openingId === coverRequestId || (sessionId && homeSend.sessionId === sessionId)) ? homeSend : null;
  coverDraftRef.current = homeSubmission ? "" : coverText;
  const generalHome = mirrorAddress && !scope;
  const openingNewHome = generalHome && !sessionId && intent?.kind === "create" && intent?.panel !== "schedules";

  // A draft belongs to this person and opening. A hidden cached frame must not release it into a later conversation.
  useEffect(() => {
    if (homeSend && !homeSubmission && committedSend.current === homeSend) updateHomeSend(null);
  }, [homeSend, homeSubmission, updateHomeSend]);
  useEffect(() => () => { committedSend.current = null; }, []);

  useEffect(() => {
    if (!homeSubmission?.sessionId || homeSubmission.phase !== "opening" || !navigated || !ready || suspended || error) return;
    return foregroundDeadline(20_000, () => setError(frameFailure("暂时无法准备输入框，请重试。")));
  }, [homeSubmission, navigated, ready, suspended, error]);

  useEffect(() => {
    if (!homeSubmission || homeSubmission.phase !== "ready" || !ready || !navigated || error || suspended
      || !homeSubmission.sessionId || frameTask !== homeSubmission.sessionId || committedSend.current !== homeSubmission) return;
    const target = homeSubmission.sessionId;
    const sending: HomeSubmission = { ...homeSubmission, phase: "sending", error: undefined };
    updateHomeSend(sending);
    const current = () => committedSend.current === sending && sending.owner === sessionOwner();
    void (async () => {
      // A blank native session has no research binding until its first turn. The same binding and dispatch id are safe to retry.
      await putWebResearchSession(target, { mode: "open-domain" }, sending.projectId);
      if (!current()) return;
      const run = await dispatchWebAgentRun(target, sending.text, sending.dispatchId, undefined, sending.projectId);
      if (!current()) return;
      announceRunsChanged();
      // Replaying a dispatch can return its ledger row as HTTP 202 even if admission definitively rejected it.
      if (run.dispatchStatus === "rejected" && run.sessionId === target && run.dispatchId === sending.dispatchId) {
        updateHomeSend({ ...sending, dispatchId: crypto.randomUUID(), phase: "failed", error: "请求未被受理，可以重试发送。" });
        return;
      }
      if (run.dispatchStatus === "unknown" && run.status === "running") {
        updateHomeSend({ ...sending, phase: "failed", error: "正在确认发送结果。可重试查询同一请求。" });
        return;
      }
      updateHomeSend(null);
    })().catch((cause: unknown) => {
      if (current()) updateHomeSend({ ...sending, phase: "failed", error: webErrorMessage(cause, { fallback: "暂时无法确认发送结果，请重试。" }) });
    });
  }, [homeSubmission, ready, navigated, error, suspended, frameTask, updateHomeSend]);

  useEffect(() => {
    const explicit = runtimeUiIntentFromState(location.state, projectId);
    if (!active || suspended || !explicit) return;
    if (scope && (explicit.scope?.geoProjectId !== scope.geoProjectId || explicit.scope.sessionId !== scope.sessionId)) return;
    if (!scope && explicit.scope) return;
    if (sessionId && explicit.sessionId !== sessionId) return;
    registerPendingRuntimeUiIntent(explicit);
  }, [active, suspended, location.state, projectId, scope, sessionId]);

  const warnedStaleIntent = useRef<string | null>(null);
  useEffect(() => {
    if (!active || warnedStaleIntent.current === location.key || !runtimeUiIntentWasLost(location.state, projectId)) return;
    warnedStaleIntent.current = location.key;
    toast.error("上次尚未完成的对话请求未恢复。若有尚未交给对话的草稿，请重新输入。");
  }, [active, location.key, location.state, projectId]);

  const endPreparation = useCallback((exhausted = false) => {
    clearTimeout(preparingTimer.current);
    preparingTimer.current = undefined;
    preparingSince.current = null;
    preparingRetries.current = exhausted ? Infinity : 0;
    setPreparing(null);
  }, []);

  // Another project is another opening: nothing of the last one's preparing carries over.
  useEffect(() => {
    endPreparation();
    knownBoundCapability.current = null;
    waitKind.current = null;
    waitAsks.current = 0;
    setWaiting(null);
    return () => { clearTimeout(preparingTimer.current); clearTimeout(roomTimer.current); roomTimer.current = undefined; };
  }, [projectId, endPreparation]);

  // The conversation is part of what the frame was asked for: on a task's page the address stays while the execution changes.
  const navigationKey = `${location.pathname}:${sessionId ?? ""}:${runtimeUiIntentFromState(location.state, projectId)?.requestId ?? ""}`;
  const previousNavigation = useRef(navigationKey);
  useEffect(() => {
    const changed = previousNavigation.current !== navigationKey;
    previousNavigation.current = navigationKey;
    // Errors release the old cookie and document. A different target is a new
    // navigation, so recreate its binding rather than leaving the prior error
    // sticky. Only for the frame on screen: a hidden one would rebuild itself
    // on every navigation the shell makes elsewhere.
    if (changed && active) {
      endPreparation();
      if (error) setAttempt(value => value + 1);
    }
  }, [navigationKey, error, active, endPreparation]);

  // Standing in line (`runtime_capacity_full`, `CLEANUP_LINE`): one timer, whoever noticed first — this
  // opening's own start or the frame document's notice — and one more ask each
  // time it fires. A frame the reader is not looking at asks nothing; the timer
  // keeps its pace and asks again once it is on screen. A full house is waited
  // out for as long as the reader stays; a cleanup for two minutes, then it is
  // an alert with the retry and the results the project already holds.
  const endWait = useCallback(() => {
    clearTimeout(roomTimer.current);
    roomTimer.current = undefined;
    waitKind.current = null;
    waitAsks.current = 0;
    setWaiting(null);
  }, []);
  const retryPreparation = useCallback((code: PreparingCode) => {
    if (preparingTimer.current !== undefined) return;
    const now = Date.now();
    preparingSince.current ??= now;
    if (preparingRetries.current === Infinity || (code === "plugin_apply_in_progress" && preparingRetries.current >= PREPARING_RETRY_LIMIT)
      || now - preparingSince.current >= PREPARING_WAIT_MS) {
      endPreparation(true);
      setError(preparationFailure(code));
      return;
    }
    setPreparing(code);
    preparingTimer.current = setTimeout(() => {
      preparingTimer.current = undefined;
      preparingRetries.current += 1;
      setAttempt(value => value + 1);
    }, PREPARING_RETRY_MS);
  }, [endPreparation]);

  const waitToStart = useCallback((kind: "room" | "cleanup", retryAfterSeconds: number | null) => {
    if (waitKind.current !== kind) { waitKind.current = kind; waitAsks.current = 0; waitSince.current = Date.now(); }
    if (kind === "cleanup" && Date.now() - waitSince.current >= CLEANUP_WAIT_MS) {
      endWait();
      setError(failureFor("wait", "", null));
      return;
    }
    setWaiting(kind);
    if (roomTimer.current !== undefined) return;
    const ladder = kind === "room" ? ROOM_RETRY_MS : CLEANUP_RETRY_MS;
    const rung = ladder[Math.min(waitAsks.current, ladder.length - 1)];
    waitAsks.current += 1;
    const delay = Math.max(rung, retryAfterSeconds ? retryAfterSeconds * 1_000 : 0);
    const ask = () => {
      roomTimer.current = undefined;
      if (!roomHold.current.active || roomHold.current.suspended || document.visibilityState === "hidden") { waitToStart(kind, null); return; }
      void startCurrentRuntime().then(() => {
        // A slot was free, or the cleanup is done: the opening begins again, and finds its runtime up.
        endWait();
        setAttempt(value => value + 1);
      }).catch((cause: unknown) => {
        const refused = startRefusal(cause);
        if (refused === "room" || refused === "cleanup") { waitToStart(refused, cause instanceof WebApiError ? cause.retryAfterSeconds : null); return; }
        endWait();
        if (cause instanceof WebApiError && isPreparingCode(cause.code)) { retryPreparation(cause.code); return; }
        setError(refusedStart(cause) ?? refusedFrame(cause));
      });
    };
    roomTimer.current = setTimeout(ask, delay);
  }, [endWait, retryPreparation, startCurrentRuntime]);

  useEffect(() => {
    if (!preparing || preparingSince.current === null) return;
    const timer = setTimeout(() => {
      endPreparation(true);
      setError(preparationFailure(preparing));
    }, Math.max(0, preparingSince.current + PREPARING_WAIT_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [preparing, endPreparation]);

  // What a refused start of the opening is to the opening: a wait, or something to show.
  const meetStartRefusal = useCallback((cause: unknown) => {
    if (cause instanceof WebApiError && isPreparingCode(cause.code)) {
      if (!nativeReady.current) retryPreparation(cause.code);
      return;
    }
    const refused = startRefusal(cause);
    if (refused) { waitToStart(refused, cause instanceof WebApiError ? cause.retryAfterSeconds : null); return; }
    const refusal = refusedStart(cause);
    if (refusal) setError(refusal);
  }, [waitToStart, retryPreparation]);

  useEffect(() => {
    let live = true;
    const owner = sessionOwner();
    bindingOwner.current = null;
    let frameId: string | null = null;
    const released = new Set<string>();
    releaseBinding.current = null;
    const release = (id: string) => {
      if (released.has(id)) return;
      released.add(id);
      const done = releaseWebRuntimeUiFrame(id).catch((cause: unknown) => {
        // Not the authority boundary — login expiry and revocation are — and
        // the browser closes the frame's connections itself once its document
        // is gone. What a failure can cost is the next project's start being
        // refused while the server still counts them, which that start says.
        console.warn("EviMed: a conversation frame's release was not confirmed", cause);
      });
      onReleaseRef.current?.(done);
    };
    setBinding(null); setReady(false); setBooted(0); setFrameTask(null); setPending(false); setNavigated(false); setError(null);
    setNativeHome(false);
    setLeaseFailure(null); setLeaseExpired(false); setNativeError(null); setRenewing(false); setStartStatus(null);
    recoveryAttempted.current = false;
    nativeReady.current = false;
    incoming.current = 0; outgoing.current = 0; lastSent.current = ""; currentRequest.current = null;
    deliveredRequests.current.clear();
    coverHanded.current = null; coverFollowUp.current = null;
    void (scope ? createWebRuntimeUiFrame(projectId, scope) : createWebRuntimeUiFrame(projectId)).then(value => {
      if (!live || !owner || owner !== sessionOwner()) { release(value.frameId); return; }
      frameId = value.frameId;
      releaseBinding.current = () => release(value.frameId);
      const url = new URL(value.frameUrl);
      if (url.origin !== origin || url.pathname !== `/__evimed/f/${value.frameId}/` || url.search || url.hash
        || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now()
        || typeof value.renewalToken !== "string" || !value.renewalToken) throw new Error("Invalid frame binding");
      bindingOwner.current = owner;
      boundAttempt.current = documentAttempt;
      setBinding(value);
    }).catch((cause: unknown) => {
      if (!live || owner !== sessionOwner()) return;
      // A binding refused for a cleanup that has not finished is the same wait as the start's.
      const wait = startRefusal(cause);
      if (cause instanceof WebApiError && isPreparingCode(cause.code)) retryPreparation(cause.code);
      else if (wait) waitToStart(wait, cause instanceof WebApiError ? cause.retryAfterSeconds : null);
      else setError(refusedFrame(cause));
    });
    return () => { live = false; if (frameId) release(frameId); };
  }, [projectId, origin, attempt, waitToStart, retryPreparation, scope, documentAttempt]);

  useEffect(() => {
    if (!frameId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight: Promise<void> | null = null;
    /** Consecutive failed renewals, which is what widens the retry interval. */
    let failures = 0;
    const after = (delay: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => { void renew(); }, Math.max(1_000, delay));
    };
    // Halfway through what is left, so a renewal has the whole second half of
    // the lease to succeed in before anything is lost, and a background tab's
    // throttled timers still have room.
    const schedule = (expiresAt: number) => after((expiresAt - Date.now()) * 0.5);
    const renew = (): Promise<void> => {
      if (inFlight) return inFlight;
      const prior = currentBinding.current;
      if (!live || !prior || prior.frameId !== frameId) return Promise.resolve();
      clearTimeout(timer);
      setRenewing(true);
      inFlight = renewWebRuntimeUiFrame(prior).then(value => {
        if (!live) { void releaseWebRuntimeUiFrame(prior.frameId).catch(() => {}); return; }
        if (value.frameId !== prior.frameId || value.frameUrl !== prior.frameUrl
          || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now()
          || typeof value.renewalToken !== "string" || !value.renewalToken) throw new Error("Invalid renewed binding");
        failures = 0;
        currentBinding.current = value;
        setBinding(value);
        setLeaseFailure(null);
        schedule(value.expiresAt);
        if (!nativeReady.current) iframe.current?.contentWindow?.postMessage({
          type: "evimed.runtime-ui.resume", version: 1, frameId, projectId, seq: ++outgoing.current,
        }, origin);
      }).catch((cause: unknown) => {
        if (!live) return;
        // An expired login is the one failure retrying cannot fix: the shell is
        // already moving to the login route on the same answer. Everything else
        // is retried underneath, and the lease outlives the whole ladder.
        const expiredLogin = cause instanceof WebApiError && cause.status === 401;
        failures += 1;
        // The renewal answers with the same envelope the creation does, so an
        // expired login or a revoked project says so instead of arriving as a
        // sentence about the connection.
        setLeaseFailure({ text: webErrorMessage(cause, { fallback: "连接中断，正在重连" }), final: expiredLogin });
        if (!expiredLogin) after(RENEW_RETRY_MS[Math.min(failures - 1, RENEW_RETRY_MS.length - 1)]);
      }).finally(() => {
        inFlight = null;
        if (live) setRenewing(false);
      });
      return inFlight;
    };
    const resume = () => { void renew(); };
    const foreground = () => { if (document.visibilityState === "visible") resume(); };
    renewBinding.current = resume;
    schedule(currentBinding.current?.expiresAt ?? Date.now());
    document.addEventListener("visibilitychange", foreground);
    window.addEventListener("online", resume);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", foreground);
      window.removeEventListener("online", resume);
      if (renewBinding.current === resume) renewBinding.current = null;
    };
  }, [frameId, origin, projectId]);

  // When this frame's lease runs out, timed from the lease itself. Only a
  // failure that is still standing at that moment is worth covering the
  // conversation for; before it, a retry is still ahead of the reader.
  useEffect(() => {
    if (!binding) { setLeaseExpired(false); return; }
    const remaining = binding.expiresAt - Date.now();
    if (remaining <= 0) { setLeaseExpired(true); return; }
    setLeaseExpired(false);
    const timer = setTimeout(() => setLeaseExpired(true), remaining);
    return () => clearTimeout(timer);
  }, [binding]);

  useEffect(() => {
    if (error) releaseBinding.current?.();
  }, [error, binding]);

  // The runtime is up once the control plane says so or the kernel's own page
  // has booted inside the frame, whichever is heard first.
  const runtimeUp = navigated || ready || booted > 0 || startStatus?.running === true;
  // Which moment the opening is in, for its deadline; opening the task (a
  // request in flight) is timed by its own deadline further down.
  const runtimeMoment = startStatus?.startStage ?? "environment";
  const deadlineMoment: OpenMoment | null = navigated || pending || ready || waiting !== null || preparing ? null
    : (runtimeUp || startedAttempt === documentAttempt) && binding ? "interface" : runtimeMoment;
  useEffect(() => {
    if (!active || suspended || error || deadlineMoment === null) return;
    // A slow start is not a failure while it is moving: each moment the
    // control plane reports, and the frame's bridge booting, restarts the
    // count (see OPEN_DEADLINES_MS).
    return foregroundDeadline(OPEN_DEADLINES_MS[deadlineMoment], () => {
      console.warn(`EviMed: opening a conversation stalled at "${deadlineMoment}" for ${OPEN_DEADLINES_MS[deadlineMoment] / 1000} s`, { projectId });
      setError(frameFailure(OPEN_TIMEOUT_TEXT));
    });
  }, [active, suspended, error, attempt, deadlineMoment, booted, projectId]);

  // A renewed lease does not mean the document has a live transport. A bridge with no
  // new generation may never answer resume. Keep its draft until the reader elects to reopen.
  useEffect(() => {
    setReconnectStalled(false);
    if (!active || suspended || !navigated || ready || error || waiting || !frameId) return;
    const timer = setTimeout(() => setReconnectStalled(true), RECONNECT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [active, suspended, navigated, ready, error, waiting, frameId]);

  // Hold the first personal frame GET until the explicit start completes or its project reports running.
  // Otherwise the GET can spend a whole proxy timeout waiting for the kernel. The opening may make room
  // for this project, and only its own refusal may fail this attempt. Module frames use their scoped routes.
  useEffect(() => {
    let live = true;
    void startCurrentRuntime().then(() => {
      if (live && !scope && documentAttempt.owner === sessionOwner()) setStartedAttempt(documentAttempt);
    }).catch((cause: unknown) => {
      if (live && documentAttempt.owner === sessionOwner()) meetStartRefusal(cause);
    });
    return () => { live = false; };
  }, [documentAttempt, meetStartRefusal, scope, startCurrentRuntime]);

  // A capacity/cleanup wait has its own timer. Poll only for progress on a foreground start.
  useEffect(() => {
    if (!active || suspended || error || runtimeUp || waiting) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let delay = 1_500;
      try {
        if (document.visibilityState !== "hidden") {
          const status = await (scope ? geoConversationStatus(scope) : fetchWebRuntimeStatus(projectId));
          if (!live || documentAttempt.owner !== sessionOwner()) return;
          if (!scope && status.running) setStartedAttempt(documentAttempt);
          setStartStatus(status);
          if (status.startWait === "memory_source_cleanup_busy" && preparingRetries.current !== Infinity) {
            preparingSince.current ??= Date.now();
            setPreparing(status.startWait);
          }
        }
      } catch (cause) {
        if (cause instanceof WebApiError && cause.status === 429) {
          delay = Math.max(5_000, (cause.retryAfterSeconds ?? 0) * 1_000);
        }
      } finally {
        if (live) timer = setTimeout(poll, delay);
      }
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [active, suspended, error, runtimeUp, waiting, documentAttempt, projectId, scope]);

  // 重新连接: the reader asking for this conversation back. Its runtime may
  // have yielded to a project opened in another tab, and the frame's own
  // reconnects may not take a runtime back (`makeRoomFor`), so the button is
  // an opening as well as a renewal; a start still refused says why.
  const reconnect = useCallback(() => {
    void startCurrentRuntime().catch(meetStartRefusal);
    renewBinding.current?.();
  }, [meetStartRefusal, startCurrentRuntime]);

  /** One message to the frame's bridge, in the envelope and sequence it checks. */
  const postToFrame = useCallback((type: string, fields: object) => {
    if (!frameId || !bindingOwner.current || bindingOwner.current !== sessionOwner()) return;
    iframe.current?.contentWindow?.postMessage({
      ...fields, type: `evimed.runtime-ui.${type}`, version: 1, frameId, projectId, seq: ++outgoing.current,
    }, origin);
  }, [frameId, projectId, origin]);

  useLayoutEffect(() => {
    if (!binding) return;
    const onMessage = (event: MessageEvent) => {
      const frameWindow = iframe.current?.contentWindow;
      if (!frameWindow || !bindingOwner.current || bindingOwner.current !== sessionOwner() || event.origin !== origin || event.source !== frameWindow) return;
      const message = event.data;
      // A notice page carries no frame claims and no sequence: it is served
      // INSTEAD of the kernel's application, so the bridge that owns those
      // never loaded. Origin and source are the check; the payload only
      // selects which sentence is shown. Before this existed the shell learned
      // nothing from a refusal and waited out its own 30 s deadline, which
      // then blamed a slow cold start for a ceiling the server had already
      // named (2026-09-15 walk, A8).
      if (message?.type === "evimed.runtime-ui.notice" && message.version === 1 && typeof message.code === "string") {
        if (isPreparingCode(message.code)) {
          retryPreparation(message.code);
          return;
        }
        const wait = runtimeStartRecovery(message.code);
        if (wait === "room" || wait === "wait") { waitToStart(wait === "room" ? "room" : "cleanup", null); return; }
        setError(noticedFrame(message.code, typeof message.detail === "string" ? message.detail.slice(0, 200) : "",
          typeof message.title === "string" ? message.title.slice(0, 200) : ""));
        return;
      }
      if (scope && message?.type === "evimed.runtime-ui.session" && message.sessionId !== scope.sessionId) return;
      if (scope && message?.type === "evimed.runtime-ui.task" && message.rootSessionId !== scope.sessionId) return;
      if (!message || message.version !== 1 || message.frameId !== binding.frameId || message.projectId !== projectId
        || !Number.isSafeInteger(message.seq) || message.seq <= incoming.current) return;
      // A module conversation keeps its own research tool and its own study: the frame cannot rebind either.
      if (scope && ["evimed.runtime-ui.bind-capability", "evimed.runtime-ui.vcr-options"].includes(message.type)) {
        incoming.current = message.seq;
        toast.error("请使用对话中的工具，或从项目页面打开这项内容。");
        return;
      }
      // A member acts in the owner's runtime through the module's routes, which serve no run file, saved source or knowledge-base
      // copy of the owner's: those run for the owner below, as in any conversation. For a member the references the frame asks
      // about are answered as unread, which the frame draws as nothing, and a file or source asked to open is said plainly.
      if (scope && !scopeOwner && ["evimed.runtime-ui.open-artifact", "evimed.runtime-ui.save-to-knowledge-base", "evimed.runtime-ui.source-citations", "evimed.runtime-ui.open-source"].includes(message.type)) {
        incoming.current = message.seq;
        if (message.type === "evimed.runtime-ui.source-citations") postToFrame("source-citations-result", { requestId: message.requestId, ok: false, items: [] });
        else toast.error(message.type === "evimed.runtime-ui.save-to-knowledge-base" ? MEMBER_SAVE_TEXT : MEMBER_OPEN_TEXT);
        return;
      }
      if (message.type === "evimed.runtime-ui.home-visibility" && !scope && typeof message.visible === "boolean") {
        incoming.current = message.seq;
        setNativeHome(message.visible);
        return;
      }
      if (message.type === "evimed.runtime-ui.turn-settled") {
        if (typeof message.sessionId !== "string" || message.sessionId !== frameTask
          || (scope && message.sessionId !== scope.sessionId)) return;
        incoming.current = message.seq;
        window.dispatchEvent(new CustomEvent(CONVERSATION_SETTLED_EVENT, { detail: { sessionId: message.sessionId } }));
        return;
      }
      if (message.type === "evimed.runtime-ui.booted") {
        incoming.current = message.seq;
        setNativeHome(false);
        setBooted(value => value + 1);
      } else if (message.type === "evimed.runtime-ui.ready") {
        nativeReady.current = true;
        recoveryAttempted.current = false;
        // This document can take the opening now. A later refusal of that command can schedule its own retry.
        if (intent) {
          clearTimeout(preparingTimer.current);
          preparingTimer.current = undefined;
        } else endPreparation();
        endWait();
        setNativeError(null);
        incoming.current = message.seq; lastSent.current = ""; setReady(true);
        setReadyGeneration(value => value + 1);
      } else if (message.type === "evimed.runtime-ui.connecting") {
        nativeReady.current = false;
        incoming.current = message.seq; setReady(false);
        if (navigated && !recoveryAttempted.current) { recoveryAttempted.current = true; renewBinding.current?.(); }
      } else if (message.type === "evimed.runtime-ui.error") {
        nativeReady.current = false;
        incoming.current = message.seq;
        if (navigated) {
          setReady(false);
          if (!recoveryAttempted.current) { recoveryAttempted.current = true; renewBinding.current?.(); }
          else setNativeError("连接暂时无法恢复，请重试");
        } else setError(frameFailure("对话没有完成初始化，请重试。"));
      } else if (message.type === "evimed.runtime-ui.shell-navigate") {
        // The rail inside the frame asking the shell to move. A closed
        // vocabulary, mapped here: the frame runs third-party-composed code on
        // its own origin, so a destination it could spell freely would be a
        // redirect it could choose.
        const routes: Record<string, string> = {
          // The materials of the project on screen: a bare /app/files is the account's, which the frame's rail did not mean.
          "new-task": "/app/chat", knowledge: listPath({ scope: projectId, kind: null, q: "" }),
          memory: "/app/memory", capabilities: "/app/home", account: "/app/account",
          geo: "/app/geo", "virtual-research": "/app/virtual-research", autopilot: "/app/autopilot",
        };
        const to = routes[String(message.destination)];
        if (!to) return;
        // Leaving for a new conversation abandons any pending tool choice. A
        // late write belongs to the old conversation and cannot open it again.
        if (message.destination === "new-task") {
          capabilitySelection.current += 1; knownBoundCapability.current = null; capabilityBindingQueue.current = Promise.resolve(); capabilityAgentsRead.current = null;
        }
        if (message.destination === "geo") {
          // 「循证 GEO」, at one of this project's tabs when the frame names
          // one (a run's report linking to 诊断): the tab is a closed
          // vocabulary, and the project is the tab's own, never the frame's word.
          incoming.current = message.seq;
          const tab = isGeoTab(typeof message.tab === "string" ? message.tab : null) ? message.tab as string : null;
          if (scope) navigate(`/app/geo/${encodeURIComponent(scope.geoProjectId)}${tab ? `/${tab}` : ""}`);
          else void geoProjectPath(projectId, tab).then((path) => navigate(path));
          return;
        }
        // A brief from a capability card in the kernel's hero. Bounded here as
        // well as in the frame: this is a message from another origin, and
        // `newRuntimeUiIntent` hands whatever it is to the composer.
        const draft = typeof message.draft === "string" && message.draft && message.draft.length <= 100_000
          ? message.draft : undefined;
        incoming.current = message.seq;
        navigate(to, to === "/app/chat" ? { state: { runtimeUiIntent: prepareRuntimeUiIntent(newRuntimeUiIntent(draft)) } } : undefined);
      } else if (message.type === "evimed.runtime-ui.shell-shortcut") {
        // A shell shortcut pressed while focus was inside the frame (U8). The
        // same closed set the bridge forwards; anything else is dropped.
        const ui = useUiStore.getState();
        const shortcuts: Record<string, () => void> = {
          sidebar: () => ui.toggleSidebar(),
          // `?` is a single-character shortcut and has an off switch (设置 · 外观, WCAG 2.2 SC 2.1.4): off, the key the frame
          // forwarded does nothing here either. The chord (sidebar) is not a character key and is never switched off.
          shortcuts: () => { if (ui.singleKeyShortcuts) window.dispatchEvent(new Event(SHORTCUT_HELP_TOGGLE_EVENT)); },
        };
        const run = shortcuts[String(message.shortcut)];
        if (!run) return;
        incoming.current = message.seq;
        run();
      } else if (message.type === "evimed.runtime-ui.open-artifact") {
        // A file the frame's 交付物 or 依据 tab asked to read. It opens in the
        // shell's reader, behind the control plane's own file boundary; the
        // frame never reads a file itself.
        const runId = typeof message.runId === "string" && SESSION_ID.test(message.runId) ? message.runId : null;
        const path = artifactPath(message.path);
        if (!runId || !path) return;
        incoming.current = message.seq;
        const anchor = typeof message.anchor === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(message.anchor) ? `#${message.anchor}` : "";
        navigate(`/app/runs/${encodeURIComponent(runId)}/files/${path.split("/").map(encodeURIComponent).join("/")}${anchor}`);
      } else if (message.type === "evimed.runtime-ui.save-to-knowledge-base") {
        // 「存入知识库」 on a delivered file's card: a copy of the run's file in this project's knowledge base. The frame
        // names a file of a run and nothing else; the control plane reads it through its own guarded file boundary and
        // writes it under the project's knowledge base. The answer is the toast: the frame is another origin and has
        // no way to show it.
        const runId = typeof message.runId === "string" && SESSION_ID.test(message.runId) ? message.runId : null;
        const path = artifactPath(message.path);
        if (!runId || !path) return;
        incoming.current = message.seq;
        // A module conversation's files are its project's: the owner's copy goes into that project's knowledge base.
        void (scope ? saveToKnowledgeBase(path, { projectId }) : saveToKnowledgeBase(path)).then(
          (saved) => toast.success(saved.duplicate ? "这份文件已经在知识库里" : "已存入知识库，正在读取"),
          (failure) => toast.error(`没能存入知识库：${webErrorMessage(failure)}`),
        );
      } else if (message.type === "evimed.runtime-ui.search-result" && typeof message.requestId === "string" && searches.current.has(message.requestId)) {
        incoming.current = message.seq;
        const settle = searches.current.get(message.requestId)!;
        searches.current.delete(message.requestId);
        const raw: unknown[] = Array.isArray(message.items) ? message.items : [];
        const items = raw
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
          .filter((item) => typeof item.sessionId === "string" && SESSION_ID.test(item.sessionId))
          .slice(0, 20)
          .map((item) => ({ sessionId: String(item.sessionId), title: String(item.title ?? "").slice(0, 200), snippet: String(item.snippet ?? "").slice(0, 240) }));
        settle(message.ok === true
          ? { ok: true, items, hasMore: message.hasMore === true }
          : { ok: false, items: [], hasMore: false, error: typeof message.error === "string" ? message.error.slice(0, 80) : "search_failed" });
      } else if (message.type === "evimed.runtime-ui.stop-run" && typeof message.runId === "string" && SESSION_ID.test(message.runId)) {
        incoming.current = message.seq;
        // Stopping is not undone, so nothing is shown until the control plane has answered; every end is told to the frame
        // (UX-15): stopped, already over, or could not.
        const reply = (result: { ok: boolean; reason?: "finished" }) => postToFrame("stop-run-result", result);
        void readCurrentRuns().then(async runs => {
          const run = runs.find(item => item.id === message.runId && item.sessionId === (sessionId ?? frameTask));
          if (!run?.availableActions?.some(action => action.kind === "stop" && action.targetId === run.id)) { reply({ ok: false, reason: "finished" }); return; }
          // A module conversation's run is stopped under the module's authority: it is in the owner's project, not the person's.
          await (scope ? stopGeoConversationRun(scope, run.id) : cancelWebAgentRun(run.id));
          announceRunsChanged();
          reply({ ok: true });
        }).catch(failure => {
          // A stop for a run that is no longer active is the answer 「已经结束」, not a failure.
          if (failure instanceof WebApiError && failure.status === 409) { announceRunsChanged(); reply({ ok: false, reason: "finished" }); return; }
          toast.error(webErrorMessage(failure));
          reply({ ok: false });
        });
      } else if (message.type === "evimed.runtime-ui.capability-reread") {
        incoming.current = message.seq;
        rereadCapability.current?.();
      } else if (message.type === "evimed.runtime-ui.source-citations"
        && typeof message.requestId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(message.requestId)
        && Array.isArray(message.references) && message.references.length <= 20
        && message.references.every((ref: { sourceId?: unknown; quote?: unknown }) => typeof ref?.sourceId === "string"
          && /^src_[a-f0-9]{32}$/.test(ref.sourceId) && typeof ref.quote === "string" && ref.quote.length >= 4 && ref.quote.length <= 2000)) {
        incoming.current = message.seq;
        void Promise.all(message.references.map((ref: { sourceId: string; quote: string }) => locateSourceQuote(ref.sourceId, ref.quote)))
          .then(items => postToFrame("source-citations-result", { requestId: message.requestId, ok: true, items }))
          .catch(() => postToFrame("source-citations-result", { requestId: message.requestId, ok: false, items: [] }));
      } else if (message.type === "evimed.runtime-ui.open-event" && typeof message.eventId === "string" && /^[a-z0-9]{12,32}$/.test(message.eventId)) {
        incoming.current = message.seq;
        navigate(`/app/frontier/events/${encodeURIComponent(message.eventId)}`);
      } else if (message.type === "evimed.runtime-ui.open-item" && typeof message.itemId === "string" && /^[a-z0-9]{12,32}$/.test(message.itemId)) {
        incoming.current = message.seq;
        navigate(`/app/frontier/items/${encodeURIComponent(message.itemId)}`);
      } else if (message.type === "evimed.runtime-ui.open-vcr-result"
        && typeof message.studyId === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(message.studyId) && typeof message.tab === "string" && isVcrTab(message.tab)) {
        // A 虚拟临床研究 result a reply linked to (the entry a research tool's answer carries): one of the seven tabs of a study. The
        // frame names the study and the tab from the closed shapes; the address is spelled here, and the page reads the study for the
        // account itself (a study that is not theirs is not found).
        incoming.current = message.seq;
        // The comparison tab opens on the saved comparison the reply cited; the id is of the shape the application puts in an address.
        const object = message.tab === "comparator" && typeof message.object === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(message.object) ? message.object : null;
        navigate(`${vcrTabPath(message.studyId, message.tab)}${object ? `?${new URLSearchParams({ object })}` : ""}`);
      } else if (message.type === "evimed.runtime-ui.open-source"
        && typeof message.sourceId === "string" && /^src_[a-f0-9]{32}$/.test(message.sourceId)) {
        incoming.current = message.seq;
        const params = new URLSearchParams({ tab: "original" });
        if (Number.isInteger(message.page) && message.page > 0 && message.page <= 100_000) params.set("page", String(message.page));
        if (Number.isSafeInteger(message.start) && message.start >= 0 && Number.isSafeInteger(message.end)
          && message.end > message.start && message.end - message.start <= 2000 && /^[a-f0-9]{64}$/.test(message.sha)) {
          params.set("start", String(message.start)); params.set("end", String(message.end)); params.set("sha", message.sha);
        }
        navigate(`/app/files/${encodeURIComponent(message.sourceId)}?${params}`);
      } else if (message.type === "evimed.runtime-ui.source-scope"
        && typeof message.requestId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(message.requestId)
        && typeof message.sessionId === "string" && SESSION_ID.test(message.sessionId)
        && (message.sourceScopeMode === undefined || message.sourceScopeMode === "project" || message.sourceScopeMode === "selected")
        && (message.sourceIds === undefined || (Array.isArray(message.sourceIds) && message.sourceIds.length <= 50
        && message.sourceIds.every((id: unknown) => typeof id === "string" && /^src_[a-f0-9]{32}$/.test(id))))) {
        incoming.current = message.seq;
        const requestId = message.requestId;
        const operation = scope ? (message.sessionId === scope.sessionId ? geoConversationSourceScope(scope, message.sourceIds, message.sourceScopeMode) : Promise.reject(new Error("Conversation scope mismatch"))) : message.sourceIds === undefined ? getWebSessionSourceScope(message.sessionId, projectId)
          : putWebSessionSourceScope(message.sessionId, message.sourceIds, projectId, message.sourceScopeMode);
        void operation.then(
          value => postToFrame("source-scope-result", { requestId, ok: true, sessionId: message.sessionId, sourceIds: value.sourceScope ?? [], sourceScopeMode: Array.isArray(value.sourceScope) ? "selected" : "project", originReference: value.originReference ?? null }),
          () => postToFrame("source-scope-result", { requestId, ok: false }),
        );
      } else if (message.type === "evimed.runtime-ui.kb-query"
        && typeof message.requestId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(message.requestId)) {
        // The frame's `@` menu asking for the project's parsed sources. The
        // answer carries ids and names only; the run reads the text from its
        // own synced knowledge base.
        incoming.current = message.seq;
        const requestId = message.requestId;
        const query = typeof message.query === "string" ? message.query.slice(0, 200) : "";
        void (scope ? geoConversationSources(scope).then(items => items.filter(item => item.title.toLowerCase().includes(query.toLowerCase())).slice(0, 20)) : searchKnowledgeSources(projectId, query)).then(
          (items) => postToFrame("kb-result", { requestId, ok: true, items }),
          () => postToFrame("kb-result", { requestId, ok: false, items: [] }),
        );
      } else if (message.type === "evimed.runtime-ui.bind-capability") {
        // The frame's tool grid, tool page or `/工具` command choosing which
        // research tool this conversation runs. The frame shows the choice; the
        // control plane is what makes it true — a bound session is the route
        // the router does not re-decide. A binding cannot change once its
        // session has run, so the answer may be a fresh conversation, and the
        // draft the researcher had already typed travels with it.
        incoming.current = message.seq;
        const capabilityId = typeof message.capabilityId === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(message.capabilityId)
          ? message.capabilityId : null;
        const draft = typeof message.draft === "string" && message.draft.length <= 100_000 ? message.draft : "";
        const from = typeof message.sessionId === "string" && SESSION_ID.test(message.sessionId) ? message.sessionId : null;
        // One pick, run again unchanged by the failure toast's 重试 while the person is still on the same conversation: the
        // write is idempotent (same session, same binding), and every newer pick still supersedes it.
        const select = () => {
          const owner = sessionOwner();
          const task = currentFrameTask.current;
          const target = currentSessionTarget.current;
          const selection = ++capabilitySelection.current;
          const isCurrent = () => owner === sessionOwner() && currentBinding.current?.frameId === binding.frameId
            && currentFrameTask.current === task && currentSessionTarget.current === target && capabilitySelection.current === selection;
          /** Why a pick failed: the tool is not offered now (a retry will not help) or the platform did not answer. */
          let cause: "unoffered" | "transient" = "transient";
          void (async () => {
            const catalogue = capabilityId ? await readCapabilityAgents() : null;
            if (!isCurrent()) return null;
            const agent = capabilityId ? catalogue?.get(capabilityId) ?? null : null;
            // A later pick must observe an earlier write before binding; hiding an
            // old response alone cannot prevent the control plane ending on it.
            const write = capabilityBindingQueue.current.then(() => {
              if (!isCurrent()) return null;
              if (capabilityId && !agent) {
                // A list that was read and does not offer the tool is a different fact from a list that could not be read.
                if (catalogue) cause = "unoffered";
                throw new Error("Research tool unavailable");
              }
              // A binding the host already confirmed for this conversation is not asked for again: the pick is one write.
              const known = from && confirmedFor.current === from ? { capabilityId: confirmedCapability.current } : undefined;
              return bindConversationCapability(from, agent, known);
            });
            capabilityBindingQueue.current = write.then(() => {}, () => {});
            return write;
          })()
            .then((bound) => {
              if (!bound || !isCurrent()) return;
              confirmedCapability.current = capabilityId; confirmedFor.current = bound.sessionId; setFrameCapability(capabilityId);
              if (!bound.rebound) { postToFrame("capability", { capabilityId, sessionId: bound.sessionId }); return; }
              knownBoundCapability.current = { sessionId: bound.sessionId, capabilityId };
              // Address the bound session directly with its project scope so the
              // live frame switches smoothly without mounting the new-home cover
              // or triggering a second route canonicalisation redirect.
              navigate(scopedConversationPath(`/app/chat/${encodeURIComponent(bound.sessionId)}`, projectId), {
                replace: true,
                state: {
                  ...conversationNavigationState(location.state, projectId),
                  runtimeUiIntent: prepareRuntimeUiIntent(newRuntimeUiIntent(draft || undefined, bound.sessionId)),
                  capabilityId,
                },
              });
            })
            .catch(async () => {
              if (!isCurrent()) return;
              // A previous queued choice may have completed while this choice was
              // pending. Read the control plane before restoring the chip.
              const actual = from ? await conversationCapability(from).catch(() => confirmedCapability.current) : null;
              if (!isCurrent()) return;
              confirmedCapability.current = actual; confirmedFor.current = from; setFrameCapability(actual);
              postToFrame("capability", { capabilityId: actual, sessionId: from });
              if (cause === "unoffered") { toast.error(CAPABILITY_UNOFFERED_TEXT); return; }
              toast.error(capabilityId ? CAPABILITY_PICK_FAILED_TEXT : CAPABILITY_CLEAR_FAILED_TEXT, { action: { label: "重试", onClick: () => {
                // A retry belongs to the conversation the pick was made in; on another one it does nothing.
                if (owner === sessionOwner() && currentBinding.current?.frameId === binding.frameId
                  && currentFrameTask.current === task && currentSessionTarget.current === target) select();
              } } });
            });
        };
        select();
      } else if (message.type === "evimed.runtime-ui.geo-options") {
        // 覆盖周期 or AI 引擎 changed beside the 「循证 GEO」 chip; the handler
        // validates it again and writes it to this project's GEO row.
        incoming.current = message.seq;
        geoOptionsHandler.current?.({ sessionId: message.sessionId, coverageDays: message.coverageDays, engines: message.engines });
      } else if (message.type === "evimed.runtime-ui.vcr-options") {
        // 起点 or 预期用途 changed beside the 「虚拟临床研究」 chip; the handler
        // validates it again and writes it to this project's study.
        incoming.current = message.seq;
        vcrOptionsHandler.current?.({ sessionId: message.sessionId, start: message.start, intendedUse: message.intendedUse });
      } else if (message.type === "evimed.runtime-ui.ack") {
        // The answer to the cover's follow-up draft: the text is in the composer, or the reader is told it is not.
        const followUp = coverFollowUp.current;
        if (followUp && message.requestId === followUp.requestId) {
          if (followUp.owner !== sessionOwner() || typeof message.ok !== "boolean" || (message.ok && message.sessionId !== followUp.sessionId)) return;
          incoming.current = message.seq;
          coverFollowUp.current = null;
          if (followUp.opening !== lastSent.current || !roomHold.current.active || roomHold.current.suspended) return;
          const submission = committedSend.current;
          if (submission?.phase === "opening" && submission.owner === followUp.owner && submission.projectId === projectId
            && submission.sessionId === followUp.sessionId) {
            if (message.ok) updateHomeSend({ ...submission, phase: "ready" });
            else setError(frameFailure("暂时无法准备输入框，请重试。"));
          }
          if (message.ok === true) setCoverDraft(null);
          else if (!submission) toast.error("刚输入的内容没能带进输入框，请重新输入。");
          return;
        }
        const delivery = typeof message.requestId === "string" ? deliveredRequests.current.get(message.requestId) : undefined;
        if (!delivery || delivery.owner !== sessionOwner() || delivery.projectId !== projectId || typeof message.ok !== "boolean"
          || (message.ok && (typeof message.sessionId !== "string" || !SESSION_ID.test(message.sessionId)
            || (delivery.kind === "open" && message.sessionId !== delivery.sessionId)))) return;
        incoming.current = message.seq;
        deliveredRequests.current.delete(delivery.requestId);
        if (message.ok) acknowledgeRuntimeUiIntent(delivery);
        // A superseded delivery may retire its history entry. It never owns the newer visible operation.
        const request = currentRequest.current;
        if (request?.requestId !== delivery.requestId || intent?.requestId !== delivery.requestId) return;
        if (!message.ok) {
          if (isPreparingCode(message.error)) {
            setPending(false);
            retryPreparation(message.error);
          } else setError({ ...frameFailure("这条对话暂时无法打开"), newTask: !scope && request.kind === "open" });
          return;
        }
        endPreparation();
        settledRequest.current = delivery.requestId;
        if (request.panel === "schedules") setNativeHome(false);
        if (request.restoreDraft && message.draftRestored === false) toast.error("输入框已有内容或暂不能确认草稿状态，旧草稿仍已保留。可先查看当前输入，再返回恢复。");
        currentRequest.current = null; setPending(false); setNavigated(true);
        // What the cover holds now differs from what the composer was handed (nothing yet, or an earlier state of the box): the
        // opened conversation gets the box as its draft, so nothing typed while it opened is lost with the cover.
        const handed = coverHanded.current;
        const submission = committedSend.current;
        const sendingHere = submission?.phase === "opening" && submission.owner === request.owner && submission.projectId === projectId
          && roomHold.current.active && !roomHold.current.suspended
          && (submission.openingId === request.requestId || submission.sessionId === message.sessionId);
        if (sendingHere) {
          // A click can land after the draft crossed the bridge. Clear that draft before exposing the native Send button.
          const clearDraft = Boolean(handed?.text) || Boolean(submission.sessionId);
          updateHomeSend({ ...submission, sessionId: message.sessionId, phase: clearDraft ? "opening" : "ready" });
          if (clearDraft) {
            const requestId = crypto.randomUUID();
            coverFollowUp.current = { requestId, owner: request.owner, sessionId: message.sessionId, opening: lastSent.current };
            postToFrame("navigate", { requestId, intent: { kind: "open", sessionId: message.sessionId, draft: "" } });
          }
          setCoverDraft(null);
        } else if (handed?.key === `${binding.frameId}:${request.requestId}` && coverTakesText(request, scope)) {
          const text = coverDraftRef.current.trim() ? coverDraftRef.current : "";
          if (text !== handed.text) {
            const followUp = crypto.randomUUID();
            coverFollowUp.current = { requestId: followUp, owner: request.owner, sessionId: message.sessionId, opening: lastSent.current };
            postToFrame("navigate", { requestId: followUp, intent: { kind: "open", sessionId: message.sessionId, draft: text } });
          } else setCoverDraft(null);
        }
        mirroredSession.current = { sessionId: message.sessionId, attempt };
        setFrameTask(message.sessionId);
        if (!mirrorAddress && roomHold.current.active && !roomHold.current.suspended) onPaneAcknowledgedRef.current?.(request.requestId, message.sessionId);
        // Remove only this acknowledged request. A later navigation intent
        // must survive an acknowledgement from the previous operation.
        if (roomHold.current.active && !roomHold.current.suspended && (mirrorAddress || geoIdFromChatPath(location.pathname) || geoConversationPane(location.pathname, location.search)) && intent?.requestId === request.requestId) {
          const nextState = conversationNavigationState(location.state, projectId);
          const geoId = geoIdFromChatPath(location.pathname);
          navigate(geoId ? `${geoChatPath(geoId, message.sessionId)}${location.search}${location.hash}` : geoConversationPane(location.pathname, location.search) ? geoPanePath(location.pathname, location.search, location.hash, message.sessionId) : scopedConversationPath(`/app/chat/${encodeURIComponent(message.sessionId)}`, projectId), { replace: true, state: nextState });
        }
      } else if (message.type === "evimed.runtime-ui.session" && message.subagent === true
        && typeof message.sessionId === "string" && SESSION_ID.test(message.sessionId)
        && typeof message.rootSessionId === "string" && SESSION_ID.test(message.rootSessionId)) {
        // A delegated child's view. Its address is its parent's — the kernel
        // refuses to open a child by its own id — so it is not a task of its
        // own: the URL stays on the task, and the run bound to the task keeps
        // drawing in the frame.
        incoming.current = message.seq;
        if (!currentRequest.current && navigated) setFrameTask(message.rootSessionId);
      } else if (message.type === "evimed.runtime-ui.session" && (message.sessionId === null
        || (typeof message.sessionId === "string" && SESSION_ID.test(message.sessionId)))) {
        incoming.current = message.seq;
        if (openingNewHome) return;
        if (!currentRequest.current && navigated) setFrameTask(message.sessionId);
        if (!roomHold.current.active || roomHold.current.suspended || currentRequest.current || !navigated || mirroredSession.current?.sessionId === message.sessionId) return;
        mirroredSession.current = message.sessionId === null ? null : { sessionId: message.sessionId, attempt };
        // Pushed, not replaced: choosing another task inside the frame is a
        // navigation the reader expects Back to undo (U9). A native clear is a
        // deliberate new task, and says so, so the route does not go looking
        // for a recent task to resume instead.
        const geoId = geoIdFromChatPath(location.pathname);
        const queryPane = geoConversationPane(location.pathname, location.search);
        if (!mirrorAddress && !geoId && !queryPane) return;
        if (message.sessionId === null) {
          const next = newRuntimeUiIntent();
          navigate(geoId ? `${geoChatPath(geoId, next.sessionId)}${location.search}${location.hash}` : queryPane ? geoPanePath(location.pathname, location.search, location.hash, next.sessionId) : scopedConversationPath("/app/chat", projectId), { state: { ...conversationNavigationState(location.state, projectId), runtimeUiIntent: prepareRuntimeUiIntent(next) } });
        }
        // A branch of a finished turn (`session/fork`) is a task of its own —
        // the control plane takes it into the ledger — and says where it came
        // from, for whatever renders the task.
        else navigate(geoId ? `${geoChatPath(geoId, message.sessionId)}${location.search}${location.hash}` : queryPane ? geoPanePath(location.pathname, location.search, location.hash, message.sessionId) : scopedConversationPath(`/app/chat/${encodeURIComponent(message.sessionId)}`, projectId), {
          state: { ...conversationNavigationState(location.state, projectId), ...(typeof message.forkedFrom === "string" && SESSION_ID.test(message.forkedFrom) ? { forkedFrom: message.forkedFrom } : {}) },
        });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [binding, origin, projectId, sessionId, frameTask, intent, location, navigate, navigated, openingNewHome, attempt, postToFrame, waitToStart, endWait, retryPreparation, endPreparation, mirrorAddress, scope, scopeOwner, readCurrentRuns, readCapabilityAgents, updateHomeSend]);

  useEffect(() => {
    if (!ready || error || !binding || !intent || !iframe.current?.contentWindow) return;
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(intent.sessionId)) { setError(frameFailure("这条对话暂时无法打开")); return; }
    const deliveries = deliveredRequests.current;
    const key = `${binding.frameId}:${intent.requestId}`;
    if (intent.owner !== sessionOwner() || lastSent.current === key) return;
    lastSent.current = key; currentRequest.current = intent; setPending(true);
    const alreadyDelivered = deliveries.get(intent.requestId);
    if (alreadyDelivered) {
      // Reconnect can ask again, but the bridge only accepts the exact same command for this id.
      if (alreadyDelivered.generation !== readyGeneration) {
        postToFrame("navigate", alreadyDelivered.command);
        alreadyDelivered.generation = readyGeneration;
      }
      return;
    }
    if (deliveries.size >= NATIVE_DELIVERY_LIMIT) {
      setError(frameFailure("等待打开的对话过多，请重试"));
      return;
    }
    let alive = true;
    void (async () => {
      if (scope && (intent.scope?.geoProjectId !== scope.geoProjectId || intent.sessionId !== scope.sessionId || intent.kind !== "open" || intent.originReference)) throw new Error("Conversation scope changed");
      // A reference is an enhancement of the conversation, never a condition for opening it (UX-reference-never-blocks, E8 §24): a save
      // that fails leaves the conversation to open without it, and says so.
      let referenceMissed = false;
      if (intent.originReference) await putConversationReference(intent.sessionId, projectId, intent.originReference).catch(() => { referenceMissed = true; });
      const stagedReference = intent.vcrReference
        ? await stageVcrConversationReference(intent.sessionId, projectId, intent.vcrReference).catch(() => { referenceMissed = true; return undefined; })
        : undefined;
      const frame = iframe.current?.contentWindow;
      if (!alive || !frame || intent.owner !== sessionOwner() || bindingOwner.current !== intent.owner || currentBinding.current?.frameId !== binding.frameId) return;
      // What the reader typed while this was opening travels as the composer's draft. The frame takes one draft per request, so the
      // first hand-over of an opening is the one recorded and re-sent; text typed after it travels at the acknowledgement.
      if (coverTakesText(intent, scope) && coverHanded.current?.key !== key) {
        coverHanded.current = { key, text: coverDraftRef.current.trim() ? coverDraftRef.current : "" };
      }
      const typed = coverTakesText(intent, scope) && coverHanded.current?.text ? coverHanded.current.text : undefined;
      const draft = intent.draft ?? typed;
      const { kind, sessionId, owner, requestId, scope: deliveredScope } = intent;
      const command = { requestId,
        intent: { kind, sessionId, ...(intent.panel ? { panel: intent.panel } : {}), ...(draft === undefined ? {} : { draft }), ...(intent.restoreDraft ? { restoreDraft: true } : {}), ...(intent.resultRevision ? { resultRevision: intent.resultRevision } : {}), ...(stagedReference ? { vcrReference: stagedReference } : {}), ...(intent.geoPlanContext ? { geoPlanContext: intent.geoPlanContext } : {}), ...(intent.references ? { references: intent.references } : {}) },
      };
      postToFrame("navigate", command);
      deliveries.set(requestId, { kind, projectId, sessionId, owner, requestId, scope: deliveredScope, command, generation: readyGeneration });
      if (referenceMissed) toast.error("引用没有附上，对话已打开。");
    })().catch(() => { if (alive && intent.owner === sessionOwner()) setError(frameFailure("这条对话暂时无法打开")); });
    return () => {
      alive = false;
      if (lastSent.current === key && !deliveries.has(intent.requestId) && currentRequest.current?.requestId === intent.requestId) {
        lastSent.current = "";
        currentRequest.current = null;
      }
    };

  }, [ready, readyGeneration, error, binding, intent, projectId, scope, postToFrame]);

  // The shell's light/dark/system choice, in the frame (C9 `theme`). The
  // kernel's page has no channel of its own for it — no parameter, no storage
  // key — so the bridge applies it with the theme runtime's `setTheme`. Sent
  // the moment the frame's bridge is listening, which is before the kernel's
  // application is ready: the flip happens under the waiting cover, not in
  // front of the reader. `resolved` follows the system scheme while the
  // preference is `system`.
  useEffect(() => {
    if (!booted || error || !frameId) return;
    const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    const post = () => {
      const resolved = theme === "system" ? (media?.matches ? "dark" : "light") : theme;
      postToFrame("theme", { preference: theme, resolved });
    };
    post();
    if (theme !== "system" || !media) return;
    media.addEventListener("change", post);
    return () => media.removeEventListener("change", post);
  }, [booted, error, frameId, theme, postToFrame]);

  // The kernel's full-text conversation search, offered to the shell's task
  // list while the frame is ready: only the frame holds the connection that
  // can ask. Each question is answered by request id or given up after 8 s.
  useEffect(() => {
    if (!ready || error || !frameId) return undefined;
    const pending = searches.current;
    const release = provideFrameSessionSearch((query, signal) => new Promise<FrameSessionSearchResult>((resolve) => {
      const trimmed = query.trim().slice(0, 200);
      if (!trimmed) { resolve({ ok: true, items: [], hasMore: false }); return; }
      const requestId = `s${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
      const finish = (result: FrameSessionSearchResult) => { clearTimeout(timer); pending.delete(requestId); resolve(result); };
      const timer = setTimeout(() => finish({ ok: false, items: [], hasMore: false, error: "search_timeout" }), 8000);
      pending.set(requestId, finish);
      signal?.addEventListener("abort", () => finish({ ok: false, items: [], hasMore: false, error: "aborted" }), { once: true });
      postToFrame("search", { requestId, query: trimmed });
    }));
    return () => {
      release();
      for (const settle of [...pending.values()]) settle({ ok: false, items: [], hasMore: false, error: "search_unavailable" });
      pending.clear();
    };
  }, [ready, error, frameId, postToFrame, active]);

  // The run bound to the task on screen, for the frame's cards and panels
  // (C9 `run-state`, plus the claims and sources of its report). Only once the
  // frame's bridge is listening and a task is open; cleared when the task
  // changes or has no run.
  useEffect(() => {
    void readCapabilityAgents();
  }, [readCapabilityAgents]);

  // Which tool the conversation on screen runs, as the control plane holds it.
  // The frame draws the chip and the tool's page from this; it never decides it.
  useEffect(() => {
    if (!booted || error || !frameId) return undefined;
    let active = true;
    confirmedCapability.current = null;
    confirmedFor.current = null;
    if (!frameTask) { confirmedCapability.current = null; postToFrame("capability", { capabilityId: null, sessionId: null }); setFrameCapability(null); rereadCapability.current = null; return undefined; }
    const known = knownBoundCapability.current;
    if (known && known.sessionId === frameTask) {
      knownBoundCapability.current = null;
      confirmedCapability.current = known.capabilityId;
      confirmedFor.current = frameTask;
      postToFrame("capability", { capabilityId: known.capabilityId, sessionId: frameTask });
      setFrameCapability(known.capabilityId);
      return undefined;
    }
    const selection = capabilitySelection.current;
    const read = () => {
      void (scope ? geoConversationCapability(scope) : conversationCapability(frameTask))
        .then((capabilityId) => {
          if (!active || selection !== capabilitySelection.current) return;
          confirmedCapability.current = capabilityId;
          confirmedFor.current = frameTask;
          postToFrame("capability", { capabilityId, sessionId: frameTask });
          setFrameCapability(capabilityId);
        })
        // A binding that could not be read is "not known", never "none": the frame draws a retry in place of the
        // picker, because choosing again would open a different conversation (UX-8).
        .catch(() => {
          if (!active || selection !== capabilitySelection.current) return;
          postToFrame("capability", { capabilityId: null, sessionId: frameTask, unknown: true });
        });
    };
    rereadCapability.current = read;
    read();
    return () => { active = false; if (rereadCapability.current === read) rereadCapability.current = null; };
  }, [booted, error, frameId, frameTask, postToFrame, scope]);

  // 循证 GEO's options beside its chip, for a conversation bound to one of the
  // module's capabilities (`useFrameGeoOptions`).
  const postGeo = useCallback((payload: object) => postToFrame("geo", payload), [postToFrame]);
  geoOptionsHandler.current = useFrameGeoOptions({
    projectId, geoId: scope?.geoProjectId, sessionId: frameTask, capabilityId: frameCapability, enabled: active && booted > 0 && !error && Boolean(frameId), post: postGeo,
  });
  // 虚拟临床研究's options beside its chip, for a conversation bound to one of the
  // module's capabilities (`useFrameVcrOptions`).
  const postVcr = useCallback((payload: object) => postToFrame("vcr", payload), [postToFrame]);
  vcrOptionsHandler.current = useFrameVcrOptions({
    projectId, sessionId: frameTask, capabilityId: frameCapability, enabled: !scope && booted > 0 && !error && Boolean(frameId), post: postVcr,
  });

  const postRunState = useCallback((state: object) => postToFrame("run-state", state), [postToFrame]);
  const postEvidence = useCallback((evidence: object | null) => postToFrame("evidence", evidence ?? { runId: null }), [postToFrame]);
  // The run bound to the conversation on screen, as the ledger holds it, for
  // what the shell shows beside the frame: a data source that run went without
  // (`ConnectorNeedNotice`). Kept only when what the strip reads has changed, so
  // the ledger's twenty-second polls of an idle conversation re-render nothing.
  const [boundRun, setBoundRun] = useState<WebAgentRun | null>(null);
  const onBoundRun = useCallback((run: WebAgentRun | null) => {
    setBoundRun((previous) => (previous?.id === run?.id && previous?.status === run?.status
      && JSON.stringify(previous?.connectorNeeds ?? null) === JSON.stringify(run?.connectorNeeds ?? null) ? previous : run));
  }, []);
  useFrameRunBinding({ scope, readRuns: readCurrentRuns, sessionId: frameTask, enabled: booted > 0 && !error && Boolean(frameId), postRunState, postEvidence, onRun: onBoundRun });
  // The independent reviewer's checks of this conversation's answers (L1): a
  // row under each checked answer, drawn by the frame from what the shell reads.
  const postReplyChecks = useCallback((payload: object) => postToFrame("reply-check", payload), [postToFrame]);
  useFrameReplyChecks({ projectId, ...(scope ? { readChecks: readCurrentChecks } : {}), sessionId: frameTask, enabled: booted > 0 && !error && Boolean(frameId), post: postReplyChecks });

  // Focus goes where the next keystroke belongs (U8): into the conversation
  // once it is open — unless the reader already put focus somewhere else in the
  // shell — and onto 「重试」 when opening failed, instead of staying on
  // whatever had it before the page changed under it.
  useEffect(() => {
    if (!navigated || pending || openingNewHome || error || !ready) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body) iframe.current?.focus();
  }, [navigated, pending, openingNewHome, error, ready]);
  useEffect(() => {
    if (error?.retryable) retryButton.current?.focus();
  }, [error]);

  useEffect(() => {
    if (!active || suspended || !pending || error || preparing) return;
    return foregroundDeadline(20_000, () => setError(frameFailure("这条对话暂时无法打开")));
  }, [active, suspended, pending, error, preparing, attempt, intent?.requestId]);

  // A ready bridge normally starts the opening immediately. If the frame or its intent cannot be
  // handed off, neither the startup deadline nor the pending-request deadline owns the cover.
  // Bound that gap as well, while leaving intentionally suspended or off-screen frames alone.
  useEffect(() => {
    if (!active || suspended || (navigated && !openingNewHome) || !ready || pending || error || preparing || waiting) return;
    return foregroundDeadline(20_000, () => setError(frameFailure("这条对话暂时无法打开")));
  }, [active, suspended, navigated, openingNewHome, ready, pending, error, preparing, waiting, attempt]);

  // How long this opening took, reported once (`OPEN_COLD`, `OPEN_WARM`): the browser's own measures cannot see inside the frame.
  const openStartedAt = useRef(0);
  const openWasCold = useRef<boolean | null>(null);
  const openReported = useRef(false);
  useEffect(() => {
    if (!active || suspended || navigated) return;
    if (!openStartedAt.current) openStartedAt.current = performance.now();
    if (openWasCold.current === null && startStatus) openWasCold.current = !startStatus.running;
  }, [active, suspended, navigated, startStatus]);
  useEffect(() => {
    if (!navigated || openReported.current || !openStartedAt.current || openWasCold.current === null) return;
    openReported.current = true;
    const name = openWasCold.current ? "OPEN_COLD" : "OPEN_WARM";
    const device = window.matchMedia("(max-width: 767px)").matches ? "mobile" : "desktop";
    void recordWebVital({ route: "/app/chat", device, name, id: crypto.randomUUID(), value: Math.round(performance.now() - openStartedAt.current) }).catch(() => {});
  }, [navigated]);

  // What covers the conversation, and when: until this frame has opened one,
  // the conversation's title and 「正在打开…」, cold start or warm alike. Once
  // it has, a history selection keeps the kernel on screen. Starting a new
  // global conversation covers the previous transcript until the new one opens.
  //
  // The line says what the opening is waiting for when it is something other than a start: a full
  // house, or the previous task's runtime still being cleaned up — which the control plane
  // reports (`cleanupPending`) before the start that will be refused for it has even been asked.
  useEffect(() => {
    if (!runtimeUiIntentMarkerFromState(location.state, projectId)) settledRequest.current = null;
  }, [location.state, projectId]);

  const cleaning = waiting === "cleanup" || (startStatus?.cleanupPending === true && !runtimeUp);
  const waitLine = waiting === "room" ? ROOM_FULL_LINE : cleaning ? CLEANUP_LINE : null;
  const preparation = preparing ?? startStatus?.startWait;
  const coverLine = waitLine ?? (preparation ? preparingLine(preparation) : undefined);
  const committedIntent = active ? runtimeUiIntentFromState(location.state, projectId) : null;
  const scheduleOpeningIntent = intent ?? committedIntent;
  const openingSchedules = scheduleOpeningIntent?.panel === "schedules"
    && (pending || !navigated || suspended || Boolean(intent));
  const frameHiddenByCover = openingNewHome || openingSchedules || Boolean(homeSubmission);
  const draftCover = coverTakesText(intent, scope) && !sessionId;
  // Prepared references and revisions are delivered by the native composer's transport hook.
  const plainHome = generalHome && draftCover && !intent?.originReference && !intent?.references?.length
    && !intent?.resultRevision && !intent?.vcrReference && !intent?.geoPlanContext && !intent?.restoreDraft;
  const covered = !navigated || openingNewHome || openingSchedules || Boolean(homeSubmission);
  const showHome = active && generalHome && !error && (covered ? draftCover || Boolean(homeSubmission) : nativeHome);
  useLayoutEffect(() => {
    onHomeChange?.(showHome);
    return () => onHomeChange?.(false);
  }, [onHomeChange, showHome]);
  const cover = !covered ? null : draftCover || homeSubmission
    ? <ConversationCover line={error && homeSubmission?.phase === "opening" ? "问题已保留，尚未发送" : coverLine}
        submission={homeSubmission} draft={homeSubmission?.text ?? coverText}
        onWithdraw={homeSubmission?.phase === "opening" && !homeSubmission.sessionId ? () => {
          if (committedSend.current !== homeSubmission) return;
          coverDraftRef.current = homeSubmission.text;
          setCoverDraft({ requestId: homeSubmission.openingId, text: homeSubmission.text });
          updateHomeSend(null);
        } : undefined}
        onSend={!plainHome && !homeSubmission ? undefined : () => {
        const pendingSend = committedSend.current;
        if (pendingSend) {
          if (pendingSend === homeSubmission && pendingSend.phase === "failed") updateHomeSend({ ...pendingSend, phase: "ready", error: undefined });
          return;
        }
        if (!intent || !generalHome || !draftCover || !coverText.trim() || intent.owner !== sessionOwner()) return;
        coverDraftRef.current = "";
        updateHomeSend({ openingId: intent.requestId, dispatchId: crypto.randomUUID(), owner: intent.owner, projectId,
          text: coverText, sessionId: null, phase: "opening" });
        if (error?.retryable) retry();
      }} onDraft={text => {
        if (coverRequestId) setCoverDraft({ requestId: coverRequestId, text });
      }}
        generalHome={generalHome} displayName={displayName} />
    : <FrameSkeleton title={scheduleOpeningIntent?.panel === "schedules" ? "定时任务" : active ? conversationTitle(sessionId) : null} line={coverLine} />;
  // A renewal that failed is only worth saying once the lease it renews has
  // actually run out — or when it is an expired login, which no retry fixes.
  const leaseAlert = leaseFailure && (leaseFailure.final || leaseExpired) ? leaseFailure.text : null;
  const connectionNotice = leaseAlert ?? nativeError;
  const canReopen = reconnectStalled && !leaseAlert && !pending && sessionId && frameTask === sessionId
    && opening?.implicit && opening.intent.kind === "open";
  const blockDisconnectedFrame = Boolean(leaseAlert || waiting);
  // 重试: another opening with a fresh allowance of waiting, on the same intent — a brief handed over by a
  // capability card or a hand-off lives in the address's state and is sent again with it.
  const retry = () => { endWait(); endPreparation(); setAttempt(value => value + 1); };
  // 查看已有成果: what the control plane holds of this conversation reads without a runtime — its delivered
  // report when the ledger has one, else the project's files. The conversation's own text lives in the kernel's
  // session store and is not faked from the ledger, which keeps no reply text.
  const openExistingResults = async () => {
    if (scope) { navigate(`/app/geo/${encodeURIComponent(scope.geoProjectId)}/articles`); return; }
    // The project's files, by name: a bare /app/files is the account's materials.
    let target = listPath({ scope: projectId, kind: null, q: "" });
    try {
      const runs = (await readCurrentRuns()).filter((run) => sessionId && run.sessionId === sessionId);
      for (const run of runs.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
        const file = reportPathOf({ runId: run.id, artifacts: run.artifacts, unverifiedArtifacts: run.unverifiedArtifacts }) ?? run.artifacts?.[0] ?? null;
        const path = artifactPath(file);
        if (path) { target = `/app/runs/${encodeURIComponent(run.id)}/files/${path.split("/").map(encodeURIComponent).join("/")}`; break; }
      }
    } catch {
      // The ledger could not be read: the project's files are still the honest place.
    }
    navigate(target);
  };

  return (
    <div className="flex h-full w-full flex-col">
      {/* A source this conversation's last run went without: a strip above the
          kernel's frame, never inside it, with the credential form in place and
          a 继续 that asks for the skipped part in the same conversation. */}
      {active && !error && !frameHiddenByCover && <ConnectorNeedNotice run={boundRun} />}
      {/* The frame's container keeps the device's bottom inset (E-17). The composer
          inside the frame leaves at least max(16px, env(safe-area-inset-bottom))
          under its card, but `env()` is the browser's to fill and a frame on
          another origin is not promised an inset of its own (it reads 0 unless
          the top-level page asks for the full screen, and this page does not),
          so the inset is this container's: padding the frame never draws into,
          and no second 16 px, because the frame already adds its own. */}
      <div className="min-h-0 flex-1" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        <div className="relative h-full w-full">
          {error ? (
            <div className="absolute inset-0 flex flex-col bg-bg">
            <div role="alert" className="flex shrink-0 flex-col items-center justify-center px-6 py-8 text-center">
              <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-panel border border-border bg-surface px-6 py-6 shadow-e2">
                <span aria-hidden="true" className="grid h-10 w-10 place-items-center rounded-full bg-danger-soft text-danger">
                  <AlertCircle size={20} />
                </span>
                <p className="text-ui text-text">{error.text}</p>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  {error.retryable && <Button ref={retryButton} variant="secondary" onClick={retry}>重试</Button>}
                  {error.newTask && <Button variant="ghost" onClick={() => navigate("/app/chat", { state: { runtimeUiIntent: prepareRuntimeUiIntent(newRuntimeUiIntent()) } })}>新建对话</Button>}
                  {/* A cleanup that outlasted the wait: what the project already holds needs no runtime. */}
                  {error.recovery === "wait" && <Button variant="ghost" onClick={() => { void openExistingResults(); }}>查看已有成果</Button>}
                  {error.recovery === "autopilot" && <Button variant="ghost" onClick={() => navigate("/app/autopilot")}>查看定时任务</Button>}
                  {/* The usage section of settings, where a spend ceiling is stated — or,
                      for a simulated allowance that ran out, the page that tops it up. */}
                  {error.recovery === "spend" && (error.code === SIMULATED_CREDITS_EXHAUSTED ? <SimulatedRechargeButton /> : <UsageButton />)}
                </div>
              </div>
            </div>
            {generalHome && (draftCover || homeSubmission) && cover
              ? <div className="relative min-h-0 flex-1">{cover}</div>
              : <PreservedConversation scope={scope} projectId={projectId} sessionId={sessionId ?? frameTask} />}
            </div>
          ) : (
            <>
              {navigated && !frameHiddenByCover && (connectionNotice || !ready) && (
                <div role={connectionNotice ? "alert" : "status"} className={cn("absolute inset-x-0 z-sticky flex justify-center px-4 text-center",
                  blockDisconnectedFrame ? "inset-y-0 items-center bg-bg" : "pointer-events-none top-3")}>
                  <div className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-2 rounded-panel border border-border bg-surface px-4 py-2 shadow-e2">
                    <span aria-hidden="true" className={connectionNotice && waiting !== "cleanup" ? "text-danger" : "text-info"}>
                      {connectionNotice && waiting !== "cleanup" ? <AlertCircle size={16} /> : <LoaderCircle size={16} className="motion-safe:animate-spin" />}
                    </span>
                    <p className="text-ui text-text">{waiting === "cleanup" ? CLEANUP_LINE : connectionNotice ?? (reconnectStalled ? "连接尚未恢复" : "正在重连")}</p>
                    {waiting !== "cleanup" && (canReopen
                      ? <Button variant="secondary" onClick={retry}>重新打开对话</Button>
                      : (connectionNotice || reconnectStalled) && <Button variant="secondary" onClick={reconnect} disabled={renewing}>重新连接</Button>)}
                  </div>
                </div>
              )}
              {cover}
              {binding && boundAttempt.current === documentAttempt && (scope || startedAttempt === documentAttempt) && <iframe
                key={binding.frameId} ref={iframe} src={binding.frameUrl} title="对话"
                className={cn("absolute inset-0 h-full w-full border-0", frameHiddenByCover && "invisible")}
                inert={frameHiddenByCover || (navigated && blockDisconnectedFrame) || undefined}
                // A link the conversation opens in a new tab (an answer's citation, a source card, 2026-10-27) is the site's own page,
                // not a page that inherits this frame's sandbox and so loses its scripts' origin, its storage and its logins.
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
                allow="clipboard-read; clipboard-write"
              />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
