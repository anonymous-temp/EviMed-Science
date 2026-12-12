// The frame's own rows in a browser DOM: what a click on a subtask's 「查看」,
// a delivered file or a reply check's ⚠ line does. The bodies are the ones the
// socket's build serializes into the kernel's page; here they run against a
// recording slot registry.
import * as React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { BLANK_EXAMPLES } from "@evimed/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFrameKit } from "../../../../../packages/harness-port/src/runtimeUiKit.mjs";
import { FRAME_VOCABULARY } from "../../../../../packages/harness-port/src/runtimeUiFrame.mjs";
import { GEO_DEFAULT_COVERAGE_DAYS, GEO_DEFAULT_ENGINES } from "@/components/geo/geoText";
import { VCR_START_OPTIONS, frameVcrOptions } from "@/components/vcr/frameVcrOptions";
import { apply as applyToolviews } from "../../../../../packages/harness-port/src/runtimeUiToolviews.mjs";
import { apply as applyPanels } from "../../../../../packages/harness-port/src/runtimeUiPanels.mjs";
import { apply as applyReplyChecks } from "../../../../../packages/harness-port/src/runtimeUiReplyChecks.mjs";
import { apply as applyShell } from "../../../../../packages/harness-port/src/runtimeUiShell.mjs";
import { apply as applyCommands } from "../../../../../packages/harness-port/src/runtimeUiCommands.mjs";

type Listener = () => void;
type Component = (props: Record<string, unknown>) => React.ReactElement | null;
type Registration = { options: { name: string; key?: string; id?: string; priority?: number }; component: Component; inject?: () => unknown };

/**
 * A 0.1.7 session list: the session on screen is the row the main view
 * retains, and a parent's catalogue is its `subagentCatalog` projection.
 */
function mainView(sessionId: string, catalogue?: Array<Record<string, unknown>>) {
  return {
    ids: [sessionId], phase: "ready",
    byId: { [sessionId]: { id: sessionId, retainedBy: { mainView: 1 } } },
    projectionsBySession: catalogue ? { [sessionId]: { state: "idle", values: { subagentCatalog: catalogue } } } : {},
  };
}

function frame(entries: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
  // The kernel's own answer row, registered the way `ui-chat` registers it: with the hooks it injects.
  // A takeover is made over the entry that exists, so a frame with none has nothing to take over (E-11).
  const registrations: Registration[] = [{
    options: { name: "conversation.chat.node", key: "assistant-step" },
    component: () => null,
    inject: () => ({ hooks: { presentation: () => true } }),
  }];
  const listeners = new Set<Listener>();
  let snapshot = mainView("session-a", entries);
  const sessions = {
    list: { getSnapshot: () => snapshot, subscribe: (fn: Listener) => { listeners.add(fn); return () => listeners.delete(fn); } },
    refreshProjections: vi.fn(async () => {}),
  };
  // Where 0.1.7 opens a session, a child's catalogue address included.
  const uiWorkspace = { openSession: vi.fn() };
  const ctx: Record<string, unknown> = {
    sessions,
    uiWorkspace,
    slots: {
      inject: (_name: string, setup: () => unknown) => setup(),
      register: (options: Registration["options"] & { inject?: () => unknown }, component: Component) => { registrations.push({ options, component, inject: options.inject }); return () => {}; },
      entries: (name: string) => registrations.filter((entry) => entry.options.name === name)
        .sort((a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0)),
    },
    effect: (setup: () => unknown) => setup(),
    on: () => () => {},
    ...extra,
  };
  const target = {
    __EVIMED_FRAME__: { version: 1, frameId: "f", projectId: "p", shellOrigin: "https://app.example", cwd: "/workspace", capabilities: [] },
    parent: { postMessage() {} }, addEventListener() {}, removeEventListener() {}, console, setTimeout, clearTimeout,
    setInterval: globalThis.setInterval.bind(globalThis), clearInterval: globalThis.clearInterval.bind(globalThis),
  };
  const kit = createFrameKit(ctx, target, (id: string) => (id === "react" ? React : undefined), FRAME_VOCABULARY);
  applyToolviews(ctx, {}, target, undefined, kit);
  applyReplyChecks(ctx, {}, target, undefined, kit);
  applyPanels(ctx, {}, target, undefined, kit);
  applyShell(ctx, {}, { ...target, document: undefined }, undefined, kit);
  kit.hub.deliver("session", { sessionId: "session-a" });
  const find = (name: string, key?: string) => registrations
    .filter((entry) => entry.options.name === name && (key === undefined || entry.options.key === key))
    .sort((a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0))[0]?.component;
  return {
    ctx, sessions, uiWorkspace, kit, registrations, find, card: find("tool.call.toolview", "evimed_delegate")!,
    publish(next: Array<Record<string, unknown>>) { snapshot = mainView("session-a", next); act(() => { for (const fn of [...listeners]) fn(); }); },
  };
}

const started = {
  kind: "tool-result", seq: 3, time: Date.now(), callId: "c1", callTime: Date.now() - 1000,
  call: { name: "evimed_delegate", argsRaw: JSON.stringify({ deliverableId: "evidence" }) },
  content: [{ type: "text", text: `ok\n${JSON.stringify({ handle: "h-1", deliverableId: "evidence", childSessionId: "child-1", status: "started" }, null, 2)}` }],
  isError: false, subCalls: [],
};

describe("the subtask card's link to the child", () => {
  afterEach(() => { cleanup(); });

  it("opens the kernel's own subagent view at the address the parent's catalogue lists", () => {
    const f = frame([{ id: "child-1", mode: "one-shot", label: "证据", createdAt: 1 }]);
    const Card = f.card;
    render(<Card block={started} />);
    fireEvent.click(screen.getByRole("button", { name: /^查看/ }));
    expect(f.uiWorkspace.openSession).toHaveBeenCalledWith({ parentSessionId: "session-a", childSessionId: "child-1", mode: "one-shot" });
    expect(f.sessions.refreshProjections).not.toHaveBeenCalled();
  });

  it("waits for the catalogue, asks for it once, and comes alive when the child is listed", () => {
    const f = frame([]);
    const Card = f.card;
    const view = render(<Card block={started} />);
    const button = screen.getByRole("button", { name: /^查看/ });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(f.uiWorkspace.openSession).not.toHaveBeenCalled();
    view.rerender(<Card block={{ ...started }} />);
    expect(f.sessions.refreshProjections).toHaveBeenCalledTimes(1);
    expect(f.sessions.refreshProjections).toHaveBeenCalledWith("session-a");
    f.publish([{ id: "child-1", mode: "continuable", label: "证据", createdAt: 1 }]);
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    expect(f.uiWorkspace.openSession).toHaveBeenCalledWith({ parentSessionId: "session-a", childSessionId: "child-1", mode: "continuable" });
  });

  it("follows the run state the shell sends with its title and state, and nothing else", () => {
    const f = frame([{ id: "child-1", mode: "one-shot", label: "证据", createdAt: 1 }]);
    const Card = f.card;
    const view = render(<Card block={started} />);
    expect(screen.getByText("已启动")).toBeInTheDocument();
    act(() => f.kit.hub.deliver("run-state", { runId: "run-1", sessionId: "session-a", progress: {
      deliverables: [{ id: "evidence", title: "老年房颤抗凝证据综述", status: "delegated", attempts: 0 }],
      children: [{ childSessionId: "child-1", deliverableId: "evidence", state: "running", lastActivityAt: null }],
      currentPhase: "search", sources: { searched: 40, included: 3, fullText: 0 },
    } }));
    expect(screen.getByText("老年房颤抗凝证据综述")).toBeInTheDocument();
    expect(screen.getByText("进行中")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看「老年房颤抗凝证据综述」" })).toBeInTheDocument();
    // No clock, no phase, no source count, no submission tally.
    expect(view.container.textContent).toBe("老年房颤抗凝证据综述进行中查看");
  });
});

describe("the files after the answer that delivered them", () => {
  afterEach(() => { cleanup(); });
  const TURN_START = Date.parse("2026-09-22T10:00:00.000Z");
  const TURN_END = Date.parse("2026-09-22T10:25:00.000Z");
  const live = {
    runId: "run-1", sessionId: "session-a", state: "succeeded",
    artifacts: ["deliverables/evidence/clinical-evidence-report.md", "deliverables/evidence/clinical-evidence-matrix.json"],
    unverifiedArtifacts: [],
    progress: { deliverables: [{ id: "evidence", title: "老年房颤抗凝证据综述", status: "accepted", attempts: 2 }], children: [],
      startedAt: new Date(TURN_START + 1000).toISOString(), updatedAt: new Date(TURN_END + 5000).toISOString() },
  };
  const answerProps = {
    node: { kind: "assistant-step", data: { turn: 1, step: 3, finalNode: { seq: 40 } }, location: { kind: "step", turn: { turn: 1, start: { time: TURN_START } } } },
    useTurnData: (key: string) => (key === "turn-tail" ? { turn: 1, time: TURN_END, closing: { finalNode: { seq: 40 } } } : undefined),
    useChat: (selector: (snapshot: unknown) => unknown) => selector({ timeline: { turnOrder: [1] } }),
    useResource: (address: string) => (address.endsWith("clinical-evidence-report.md") ? { status: "live", value: { bytes: 24_576 } } : { status: "loading" }),
  };

  it("opens a file through the shell, and registers no card above the composer, tab or view of its own", () => {
    const registered: string[] = [];
    const f = frame([], { sidebarRightTabs: { register: (definition: { id: string }) => { registered.push(definition.id); return () => {}; } }, sidebarRight: { openTab: vi.fn() } });
    const sent: Array<[string, Record<string, unknown>]> = [];
    f.kit.hub.attach((type: string, fields: Record<string, unknown>) => { sent.push([type, fields]); });
    act(() => f.kit.hub.deliver("run-state", live));
    expect(registered).toEqual([]);
    expect(f.find("conversation.view")).toBeUndefined();
    const Dock = f.find("conversation.input.dock")!;
    const dock = render(<Dock />);
    expect(dock.container).toBeEmptyDOMElement();
    dock.unmount();
    const Answer = f.find("conversation.chat.node", "assistant-step")!;
    render(<Answer {...answerProps} />);
    // The document's name, as the shell's reader titles it; the size the kernel reports.
    expect(screen.getByText("证据分析报告")).toBeInTheDocument();
    expect(screen.getByText("Markdown · 24 KB")).toBeInTheDocument();
    expect(screen.getByText("证据矩阵")).toBeInTheDocument();
    expect(screen.getByText("JSON")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开证据分析报告" }));
    expect(sent).toEqual([["open-artifact", { runId: "run-1", path: "deliverables/evidence/clinical-evidence-report.md" }]]);
    expect(document.body.textContent).not.toMatch(/已交付|已核对|用时|¥|结论/);
  });

  // 2026-10-07 plan §2.3: a conversation's file can be kept in the project's knowledge base from its own card.
  it("keeps a file in the knowledge base from its card, without opening it, and names only the run's file", () => {
    const openResource = vi.fn();
    const f = frame([], { sidebarRight: { openResource } });
    const sent: Array<[string, Record<string, unknown>]> = [];
    f.kit.hub.attach((type: string, fields: Record<string, unknown>) => { sent.push([type, fields]); });
    act(() => f.kit.hub.deliver("run-state", live));
    const Answer = f.find("conversation.chat.node", "assistant-step")!;
    render(<Answer {...answerProps} />);
    const save = screen.getByRole("button", { name: "把证据分析报告存入知识库" });
    expect(save).toHaveAttribute("data-evimed-file-save", "deliverables/evidence/clinical-evidence-report.md");
    // One button per card for each thing, and the save is not inside the one that opens: a button cannot hold a button.
    expect(screen.getByRole("button", { name: "打开证据分析报告" }).contains(save)).toBe(false);
    expect(screen.getAllByRole("button", { name: /存入知识库/ })).toHaveLength(2);
    fireEvent.click(save);
    expect(sent).toEqual([["save-to-knowledge-base", { runId: "run-1", path: "deliverables/evidence/clinical-evidence-report.md" }]]);
    expect(openResource).not.toHaveBeenCalled();
  });

  it("a reply check with a problem is one line that opens into each flagged sentence, its reason, the source's words and link", () => {
    const f = frame([]);
    act(() => f.kit.hub.deliver("reply-check", { sessionId: "session-a", checks: [{ turnSeq: 40, status: "done", cautions: [], verdicts: [
      { sentence: "二甲双胍可使 HbA1c 降低约 1% [1]。", verdict: "supported", reason: "一致", evidence: "fell by 1.1%", safety: "none", source: null },
      { sentence: "华法林与布洛芬合用无妨 [2]。", verdict: "unsupported", reason: "来源说增加出血", evidence: "NSAIDs increased the risk of major bleeding", safety: "none",
        source: { number: 2, title: "Warfarin and NSAIDs", url: "https://pubmed.ncbi.nlm.nih.gov/2/" } },
    ] }] }));
    const Answer = f.find("conversation.chat.node", "assistant-step")!;
    render(<Answer {...answerProps} />);
    const toggle = screen.getByRole("button", { name: "复核：1 处引用可能不支持所述结论" });
    expect(toggle.textContent).not.toContain("⚠");
    expect(screen.queryByText("华法林与布洛芬合用无妨 [2]。")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("华法林与布洛芬合用无妨 [2]。")).toBeInTheDocument();
    expect(screen.getByText("来源不支持：来源说增加出血")).toBeInTheDocument();
    expect(screen.getByText("原文：「NSAIDs increased the risk of major bleeding」")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "[2] Warfarin and NSAIDs" })).toHaveAttribute("href", "https://pubmed.ncbi.nlm.nih.gov/2/");
    expect(screen.queryByText(/二甲双胍/)).toBeNull();
  });

  it("tells the kernel its left column is collapsed whenever it says it is not, and never opens it", () => {
    const layout = { toggleSidebar: vi.fn() };
    const f = frame([], { layout });
    const LeftColumn = f.find("sidebar")!;
    const view = render(<LeftColumn collapsed={false} />);
    expect(layout.toggleSidebar).toHaveBeenCalledTimes(1);
    view.rerender(<LeftColumn collapsed />);
    view.rerender(<LeftColumn collapsed />);
    expect(layout.toggleSidebar).toHaveBeenCalledTimes(1);
  });
});

describe("the tools on a blank conversation", () => {
  afterEach(() => { cleanup(); });

  it("explains when the workflow catalogue is empty", () => {
    const f = frame([]);
    applyCommands(f.ctx, {}, { __EVIMED_FRAME__: {} }, undefined, f.kit);
    const Workflows = f.registrations.find((entry) => entry.options.name === "conversation.input.left" && entry.options.id === "evimed-workflows")!.component;
    const view = render(<Workflows />);
    fireEvent.click(view.getByRole("button", { name: "选择科研工具" }));
    expect(view.getByRole("status")).toHaveTextContent("暂无可选择的科研工具");
  });

  it("offer a few things to start from until a tool is chosen, then a chip and its starters under the composer on the same unified home, which can be left", () => {
    const drafts: string[] = [];
    const components = new Map<string, (props: Record<string, unknown>) => unknown>();
    const ctx: Record<string, unknown> = {
      slots: { inject: (_name: string, setup: () => unknown) => setup(),
        register: (options: { name: string; id?: string }, component: (props: Record<string, unknown>) => unknown) => { components.set(options.id ?? options.name, component); return () => {}; } },
      sessions: { list: { getSnapshot: () => mainView("session-a"), subscribe: () => () => {} }, scope: (id: string) => ({ id }) },
      conversation: { input: { for: () => ({ setDraft: (text: string) => { drafts.push(text); }, state: { getSnapshot: () => ({ draft: "老年房颤该不该抗凝？" }) } }) } },
      effect: (setup: () => unknown) => setup(),
      on: () => () => {},
    };
    const target = {
      __EVIMED_FRAME__: { version: 1, frameId: "f", projectId: "p", shellOrigin: "https://app.example", cwd: "/workspace", capabilities: [
        { id: "clinical-evidence-synthesis", title: "临床证据深度分析", category: "临床证据", brief: "b", summary: "围绕一个临床问题检索并综合证据。", minutes: [30, 70], starters: ["≥70 岁人群阿司匹林一级预防的获益与出血风险。"], outputs: ["证据综述报告"], limits: [], materials: "" },
        { id: "hidden-tool", title: "隐藏工作流", listed: false },
        { id: "internal-tool", title: "内部工作流", internal: true },
      ] },
      parent: { postMessage() {} }, addEventListener() {}, removeEventListener() {}, console, document,
    };
    const kit = createFrameKit(ctx, target, (id: string) => (id === "react" ? React : undefined), FRAME_VOCABULARY);
    const sent: Array<[string, Record<string, unknown>]> = [];
    kit.hub.attach((type: string, fields: Record<string, unknown>) => { sent.push([type, fields]); });
    applyCommands(ctx, {}, target, undefined, kit);
    // The hero seat carries general task starters while unbound; the workflow
    // picker lives in the composer toolbar beside uploads.
    const Hero = components.get("conversation.hero.agentPreset") as (props: Record<string, unknown>) => React.ReactElement;
    const Workflows = components.get("evimed-workflows") as (props: Record<string, unknown>) => React.ReactElement;
    const heroView = render(<>
      <Workflows />
      <Hero />
    </>);
    // General task suggestions remain available on the blank home.
    expect(heroView.queryByRole("region", { name: "科研工具" })).toBeNull();
    for (const example of BLANK_EXAMPLES.slice(0, 3)) expect(heroView.getByRole("button", { name: example.label })).toBeInTheDocument();
    expect(heroView.container.querySelector("[data-evimed-hero-tools]")).toBeNull();
    fireEvent.click(heroView.getByRole("button", { name: BLANK_EXAMPLES[1].label }));
    expect(drafts).toEqual([BLANK_EXAMPLES[1].draft]);
    expect(sent.some(([type]) => type === "bind-capability")).toBe(false);
    drafts.length = 0;
    const workflowTrigger = heroView.getByRole("button", { name: "选择科研工具" });
    expect(workflowTrigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(workflowTrigger);
    expect(workflowTrigger).toHaveAttribute("aria-expanded", "true");
    const workflows = heroView.getByRole("dialog", { name: "选择科研工具" });
    expect(workflows).toBeInTheDocument();
    expect(heroView.queryByText("隐藏工作流")).toBeNull();
    expect(heroView.queryByText("内部工作流")).toBeNull();
    // Escape closes the popover and returns focus to the trigger.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(heroView.queryByRole("dialog", { name: "选择科研工具" })).toBeNull();
    expect(workflowTrigger).toHaveFocus();
    fireEvent.click(workflowTrigger);
    fireEvent.click(heroView.getByRole("button", { name: /^临床证据深度分析/ }));
    expect(sent.at(-1)).toEqual(["bind-capability", { capabilityId: "clinical-evidence-synthesis", sessionId: "session-a", draft: "老年房颤该不该抗凝？" }]);
    act(() => kit.hub.deliver("capability", { capabilityId: "clinical-evidence-synthesis", sessionId: "session-a" }));
    expect(heroView.container.querySelector("[data-evimed-blank-examples]")).toBeNull();
    expect(heroView.container.querySelector("[data-evimed-workflow-trigger]")).toBeNull();
    const boundHero = heroView.container.querySelector("[data-evimed-hero-tools]");
    expect(boundHero).not.toBeNull();
    expect(boundHero).toHaveAttribute("data-evimed-general-home", "");
    expect(heroView.container.querySelector("[data-evimed-tool-page]")).toBeNull();
    expect(heroView.getByText("临床证据深度分析")).toBeInTheDocument();
    // A starter goes into the composer of the open session.
    fireEvent.click(heroView.getByRole("button", { name: "≥70 岁人群阿司匹林一级预防的获益与出血风险。" }));
    heroView.unmount();
    act(() => kit.hub.deliver("session", { sessionId: "session-b" }));
    // In a session the chip is in the composer's toolbar; the starters stay on the hero.
    expect(components.has("evimed-tool-starters")).toBe(false);
    const Chip = components.get("evimed-tool") as (props: Record<string, unknown>) => React.ReactElement;
    const view = render(<><Workflows /><Chip /></>);
    expect(view.getByRole("button", { name: "选择科研工具" })).toBeInTheDocument();
    expect(view.container.querySelector("[data-evimed-tool-chip]")).toBeNull();
    act(() => kit.hub.deliver("capability", { capabilityId: "clinical-evidence-synthesis", sessionId: "session-a" }));
    expect(view.queryByRole("button", { name: "选择科研工具" })).toBeNull();
    expect(screen.getByText("临床证据深度分析")).toBeInTheDocument();
    // The tool's name alone: how long it takes was said on 科研工具.
    expect(view.container.textContent).toBe("临床证据深度分析×");
    expect(screen.queryByRole("button", { name: "≥70 岁人群阿司匹林一级预防的获益与出血风险。" })).toBeNull();
    // The blank conversation of a session has this toolbar too: the hero seat
    // then holds the starters alone, so the chip is on the page once.
    const withToolbar = render(<Hero />);
    expect(withToolbar.container.querySelector("[data-evimed-tool-chip]")).toBeNull();
    expect(withToolbar.container.querySelector("[data-evimed-hero-tools]")).toHaveAttribute("data-evimed-general-home", "");
    expect(document.querySelectorAll("[data-evimed-tool-chip]")).toHaveLength(1);
    withToolbar.unmount();
    // A tool with no settings has no menu: just its name and the way out.
    expect(view.container.querySelector("[aria-haspopup]")).toBeNull();
    // Leaving the tool is the chip's ×, one click: the shell is told, with the draft.
    const leave = screen.getByRole("button", { name: "不用“临床证据深度分析”，新开对话" });
    expect(leave).not.toHaveAttribute("title");
    fireEvent.click(leave);
    expect(sent.at(-1)).toEqual(["bind-capability", { capabilityId: null, sessionId: "session-a", draft: "老年房颤该不该抗凝？" }]);
    act(() => kit.hub.deliver("capability", { capabilityId: null, sessionId: "session-a" }));
    expect(view.getByRole("button", { name: "选择科研工具" })).toBeInTheDocument();
  });

  it("portals the workflow menu to document.body when react-dom is available so clicks inside bind without occlusion", async () => {
    const reactDom = await import("react-dom");
    const components = new Map<string, (props: Record<string, unknown>) => unknown>();
    const sent: Array<[string, Record<string, unknown>]> = [];
    const ctx: Record<string, unknown> = {
      slots: {
        inject: (_name: string, setup: () => unknown) => setup(),
        register: (options: { name: string; id?: string }, component: (props: Record<string, unknown>) => unknown) => {
          components.set(options.id ?? options.name, component);
          return () => {};
        },
      },
      sessions: {
        list: { getSnapshot: () => mainView("session-a"), subscribe: () => () => {} },
        scope: (id: string) => ({ id }),
      },
      conversation: { input: { for: () => ({ setDraft: () => {}, state: { getSnapshot: () => ({ draft: "" }) } }) } },
      effect: (setup: () => unknown) => setup(),
      on: () => () => {},
    };
    const target = {
      document,
      innerWidth: 1280,
      innerHeight: 800,
      parent: { postMessage() {} },
      console,
      addEventListener: window.addEventListener.bind(window),
      removeEventListener: window.removeEventListener.bind(window),
      __EVIMED_FRAME__: {
        version: 1,
        frameId: "f".repeat(32),
        projectId: "default",
        shellOrigin: "https://app.example",
        cwd: "/workspace",
        capabilities: [
          { id: "clinical-evidence-synthesis", title: "临床证据深度分析", category: "临床证据", brief: "b", summary: "综合临床证据" },
        ],
      },
    };
    const requireModule = (id: string) => (id === "react" ? React : id === "react-dom" ? reactDom : null);
    const kit = createFrameKit(ctx, target, requireModule, FRAME_VOCABULARY);
    kit.hub.attach((type: string, fields: Record<string, unknown>) => { sent.push([type, fields]); });
    applyCommands(ctx, {}, target, requireModule, kit);
    const Workflows = components.get("evimed-workflows") as (props: Record<string, unknown>) => React.ReactElement;
    const view = render(<div data-testid="clipped-host"><Workflows /></div>);
    fireEvent.click(view.getByRole("button", { name: "选择科研工具" }));
    const dialog = screen.getByRole("dialog", { name: "选择科研工具" });
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog).toHaveAttribute("data-portal", "");
    expect(view.getByTestId("clipped-host").contains(dialog)).toBe(false);
    // Pointerdown inside the portaled menu must not close it before click binds.
    const item = screen.getByRole("button", { name: /^临床证据深度分析/ });
    fireEvent.pointerDown(item);
    expect(screen.getByRole("dialog", { name: "选择科研工具" })).toBeInTheDocument();
    fireEvent.click(item);
    expect(sent.at(-1)).toEqual(["bind-capability", { capabilityId: "clinical-evidence-synthesis", sessionId: "session-a", draft: "" }]);
    expect(screen.queryByRole("dialog", { name: "选择科研工具" })).toBeNull();
  });
});

describe("the 循证 GEO chip", () => {
  afterEach(() => { cleanup(); });

  function geoFrame() {
    const components = new Map<string, (props: Record<string, unknown>) => unknown>();
    const drafts: string[] = [];
    const ctx: Record<string, unknown> = {
      slots: { inject: (_name: string, setup: () => unknown) => setup(),
        register: (options: { name: string; id?: string }, component: (props: Record<string, unknown>) => unknown) => { components.set(options.id ?? options.name, component); return () => {}; } },
      sessions: { list: { getSnapshot: () => mainView("session-a"), subscribe: () => () => {} }, scope: (id: string) => ({ id }) },
      conversation: { input: { for: () => ({ setDraft: (text: string) => { drafts.push(text); }, state: { getSnapshot: () => ({ draft: "" }) } }) } },
      effect: (setup: () => unknown) => setup(),
      on: () => () => {},
    };
    // The GEO capabilities are hidden from the tool list: the catalogue has none.
    const target = {
      __EVIMED_FRAME__: { version: 1, frameId: "f", projectId: "p", shellOrigin: "https://app.example", cwd: "/workspace", capabilities: [] },
      parent: { postMessage() {} }, addEventListener() {}, removeEventListener() {}, console,
      // The menu closes on Escape and on a press outside it: it listens on the page.
      document,
    };
    const kit = createFrameKit(ctx, target, (id: string) => (id === "react" ? React : undefined), FRAME_VOCABULARY);
    const sent: Array<[string, Record<string, unknown>]> = [];
    kit.hub.attach((type: string, fields: Record<string, unknown>) => { sent.push([type, fields]); });
    applyCommands(ctx, {}, target, undefined, kit);
    const options = {
      sessionId: "session-a", controls: true, coverageDays: 90, coverageOptions: [30, 60, 90, 180],
      engines: ["doubao", "qianwen", "deepseek", "yuanbao", "kimi"],
      offered: [{ id: "doubao", name: "豆包" }, { id: "qianwen", name: "千问" }, { id: "deepseek", name: "DeepSeek" }, { id: "yuanbao", name: "元宝" }, { id: "kimi", name: "Kimi" }, { id: "baidu", name: "百度" }],
      starters: [{ label: "完整方案", draft: "做一套完整的循证 GEO 方案，从证据、问题、诊断到内容、投放和监测，产品是：" }, { label: "去 AI 味", draft: "给这批稿件去 AI 味：" }],
    };
    return { components, drafts, kit, sent, options };
  }

  it("says 「循证 GEO」 and changes the coverage window and the engines from the chip's menu through the shell, never sending the composer", () => {
    const f = geoFrame();
    const Hero = f.components.get("conversation.hero.agentPreset") as (props: Record<string, unknown>) => React.ReactElement;
    const view = render(<Hero />);
    act(() => f.kit.hub.deliver("capability", { capabilityId: "geo-insight", sessionId: "session-a" }));
    expect(view.getByText("循证 GEO")).toBeInTheDocument();
    // Without the project's options there is nothing to set: the chip is a name and a way out.
    expect(view.container.querySelector("[aria-haspopup]")).toBeNull();
    act(() => f.kit.hub.deliver("geo", f.options));

    // At the defaults the chip says nothing more; the settings are one click away, in a menu.
    const trigger = view.getByRole("button", { name: "循证 GEO，设置" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(view.queryByRole("radiogroup", { name: "覆盖周期" })).toBeNull();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const menu = view.getByRole("dialog", { name: "循证 GEO设置" });
    const coverage = within(menu).getByRole("radiogroup", { name: "覆盖周期" });
    expect(within(coverage).getByRole("radio", { name: "90 天" })).toBeChecked();
    fireEvent.click(within(coverage).getByRole("radio", { name: "180 天" }));
    expect(f.sent.at(-1)).toEqual(["geo-options", { sessionId: "session-a", coverageDays: 180 }]);
    expect(within(coverage).getByRole("radio", { name: "180 天" })).toBeChecked();
    // One setting off its default is named on the chip.
    expect(view.getByRole("button", { name: "循证 GEO · 180 天，设置" })).toBeInTheDocument();

    const engines = within(menu).getByRole("group", { name: "AI 引擎" });
    fireEvent.click(within(engines).getByRole("checkbox", { name: "百度" }));
    expect(f.sent.at(-1)).toEqual(["geo-options", { sessionId: "session-a", engines: ["doubao", "qianwen", "deepseek", "yuanbao", "kimi", "baidu"] }]);
    fireEvent.click(within(engines).getByRole("checkbox", { name: "Kimi" }));
    expect(f.sent.at(-1)).toEqual(["geo-options", { sessionId: "session-a", engines: ["doubao", "qianwen", "deepseek", "yuanbao", "baidu"] }]);
    // Both settings off their defaults: a count, not a sentence.
    expect(view.getByRole("button", { name: "循证 GEO · 2 项设置，设置" })).toBeInTheDocument();

    // Escape closes the menu and puts focus back on the chip.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(view.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(view.getByRole("button", { name: "循证 GEO · 2 项设置，设置" }));

    // A starter fills the composer; nothing is sent.
    fireEvent.click(view.getByRole("button", { name: "完整方案" }));
    expect(f.drafts).toEqual(["做一套完整的循证 GEO 方案，从证据、问题、诊断到内容、投放和监测，产品是："]);
    expect(f.sent.filter(([type]) => type !== "geo-options" && type !== "home-visibility")).toEqual([]);
  });

  it("keeps one engine chosen", () => {
    const f = geoFrame();
    const Chip = f.components.get("evimed-tool") as (props: Record<string, unknown>) => React.ReactElement;
    const view = render(<Chip />);
    act(() => f.kit.hub.deliver("capability", { capabilityId: "geo-content", sessionId: "session-a" }));
    act(() => f.kit.hub.deliver("geo", { ...f.options, engines: ["doubao"] }));
    fireEvent.click(view.getByRole("button", { name: /循证 GEO.*设置/ }));
    const only = within(view.getByRole("group", { name: "AI 引擎" })).getByRole("checkbox", { name: "豆包" });
    expect(only).toBeChecked();
    expect(only).toBeDisabled();
    // The starters are the blank conversation's: not under the composer.
    expect(view.queryByRole("button", { name: "完整方案" })).toBeNull();
  });
});

describe("what a module's chip leaves unsaid", () => {
  // The frame names a setting on its chip only when it is not the default, and
  // knows the defaults as data (`FRAME_VOCABULARY.chipDefaults`). The shell holds
  // its own copies of the same facts; if they ever differ, a chip would say 「180 天」
  // for a project the shell shows at its default, or say nothing for one that is not.
  it("agrees with the defaults the shell shows", () => {
    const defaults = FRAME_VOCABULARY.chipDefaults;
    expect(defaults.geo.coverageDays).toBe(GEO_DEFAULT_COVERAGE_DAYS);
    expect([...defaults.geo.engines]).toEqual([...GEO_DEFAULT_ENGINES]);
    expect(defaults.vcr.start).toBe(VCR_START_OPTIONS[0].id);
    // A study nobody has touched is for exploration, on the first of the intended uses.
    const untouched = frameVcrOptions("session-a", null);
    expect(defaults.vcr.intendedUse).toBe(untouched.intendedUse);
    expect(defaults.vcr.intendedUse).toBe(untouched.useOptions[0].id);
  });
});
