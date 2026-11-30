import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { livedIn, memoryMark, ownerFirstDay, receivedPack, TODAY } from "@/components/memory/overview/__fixtures__/overviewDocs";
import { MemoryOverviewPage } from "@/app/routes/MemoryOverviewPage";
import { memoryOverviewFindings } from "../../../../scripts/ops/ui-walk.mjs";
import { compositionFacts } from "./compositionFixtures";
import { expectComposed } from "./expectComposed";

/**
 * 总览 held to the data-page budget, as far as jsdom can read it (the walk's own numbers are measured in a browser, after a release): the
 * page table gives the budget (`budgets.data`: five size × weight pairs) and the walk's own judge (`memoryOverviewFindings`) reads the page as the
 * probe does, so what this test calls a page the walk would call one.
 *
 *  - **type pairs ≤ 5.** Read off the classes the components set, climbing to the nearest ancestor that names a size and a weight, which is
 *    what the browser's cascade does for the rungs (`TYPE_SCALE`: 12 / 14 / 18 …, weights 400 and 600).
 *  - **two canvases and the rest DOM.** The change chart and the offered relation graph or topic cloud are the page's `[data-chart]`s;
 *    the tiles, the sentence and the table are words and rows.
 *  - **colours from the map's palette only.** No inline colour, no arbitrary-value class, no hex in a class or a style on the page.
 *  - **at most two kinds of section** (`shapes` in the page table), counted as the walk counts them: an element and its first two kinds of child.
 *  - the framework's own assertions (`expectComposed`), and the walk's card judge on the page as drawn.
 */

const here = dirname(fileURLToPath(import.meta.url));
const table = JSON.parse(readFileSync(join(here, "../../../../scripts/ops/page-templates.json"), "utf8")) as {
  budgets: { data: { typePairs: number; controls: number } };
  views: Array<{ view: string; shapes?: number; template: string; budget?: string }>;
};
const entry = table.views.find((view) => view.view === "memory-overview")!;

const reads = vi.hoisted(() => ({ map: vi.fn(), received: vi.fn(), mine: vi.fn(), methods: vi.fn(), profile: vi.fn() }));
vi.mock("@/lib/methodsClient", async () => ({ ...(await vi.importActual<typeof import("@/lib/methodsClient")>("@/lib/methodsClient")), listAllMethods: reads.methods }));
vi.mock("@/lib/memoryMapClient", async () => ({ ...(await vi.importActual<typeof import("@/lib/memoryMapClient")>("@/lib/memoryMapClient")), fetchMemoryMap: reads.map }));
vi.mock("@/lib/memoryClient", async () => ({
  ...(await vi.importActual<typeof import("@/lib/memoryClient")>("@/lib/memoryClient")), fetchReceivedCapsules: reads.received, fetchMyCapsule: reads.mine,
}));
vi.mock("@/lib/apiClient", async () => ({
  ...(await vi.importActual<typeof import("@/lib/apiClient")>("@/lib/apiClient")),
  fetchMemorySettings: () => Promise.resolve({ learningPaused: false, recallPaused: false, pausedProjects: [], updatedAt: null }),
  fetchMemoryProfile: reads.profile,
}));
vi.mock("@/lib/memoryMapFeature", () => ({ useMemoryMapFeature: () => "on" }));
vi.mock("@/components/memory/useMemoryWritePrompt", () => ({ useMemoryWritePrompt: () => {} }));

const SIZE = /^text-(badge|meta|caption|compact|ui-sm|ui|body|wordmark|section|heading|title|doc-title|display|metric-lg|metric|hero)$/;
const WEIGHT = /^font-(normal|semibold)$/;

/** The size and weight an element's text is set in, from its own classes or the nearest ancestor's: base classes only, a variant is a width. */
function rungOf(element: Element, root: Element): string {
  let size: string | null = null;
  let weight: string | null = null;
  for (let at: Element | null = element; at && !size || !weight; at = at?.parentElement ?? null) {
    if (!at) break;
    for (const name of at.className?.toString().split(/\s+/) ?? []) {
      if (!size && SIZE.test(name)) size = name.slice(5);
      if (!weight && WEIGHT.test(name)) weight = name.slice(5);
    }
    if (at === root) break;
  }
  return `${size ?? "ui"}/${weight ?? "normal"}`;
}

/** The distinct size × weight pairs of the text a page holds. */
export function typePairs(root: Element): string[] {
  const pairs = new Set<string>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    if (!element || !node.textContent?.trim() || element.closest("[aria-hidden='true'], .sr-only, script, style")) continue;
    pairs.add(rungOf(element, root));
  }
  return [...pairs].sort();
}

const SECTION = "section, ul, ol, table, canvas, svg";
/** An icon is not a picture: the walk counts a drawing only from 160 × 64 px, and jsdom has no boxes to measure. */
const ICON = "svg.lucide, svg[aria-hidden='true']";
/** The shapes of the sections a page stacks, as the walk reads them: the tag and its first two distinct kinds of child, outermost only. */
function sectionShapes(root: Element): string[] {
  const units = [...root.querySelectorAll(SECTION)].filter((element) => {
    if (element.closest("header, nav, aside, [role='tablist'], [role='dialog'], li, button, a, [role='button']") || element.matches(ICON)) return false;
    if (element.matches("ul, ol") && !element.querySelector(":scope > li")) return false;
    const outer = element.parentElement?.closest(SECTION);
    return !(outer && root.contains(outer));
  });
  return [...new Set(units.map((element) => `${element.tagName.toLowerCase()}>${[...new Set([...element.children].map((child) => child.tagName.toLowerCase()))].slice(0, 2).join("+")}`))];
}

function draw() {
  return render(
    <MemoryRouter initialEntries={["/app/memory/overview"]}>
      <Routes><Route path="/app/memory/overview" element={<MemoryOverviewPage />} /></Routes>
    </MemoryRouter>,
  );
}
const loaded = () => waitFor(() => {
  expect(document.querySelectorAll("section[aria-label='记忆胶囊的四个数字'] > div > *")).toHaveLength(4);
  expect(document.querySelectorAll("section[aria-label='记忆胶囊的四个数字'] [aria-hidden='true'].animate-pulse")).toHaveLength(0);
  // The page has rows of changes, or the one recipe of an account with nothing (since 2026-11-30 no sentence over the tiles).
  expect(document.querySelector("[data-overview-row], [data-empty]")).not.toBeNull();
}, { timeout: 4_000 });

/** What the walk's probe reads of the drawn page, rebuilt from the same markers (the probe does it in a browser; the judge is the same). */
function probeRead(root: Element) {
  const band = root.querySelector("section[aria-label='记忆胶囊的四个数字']");
  const tiles = [...(band?.querySelectorAll(":scope > div > *") ?? [])].map((element) => {
    const value = element.querySelector("[data-stat-value]");
    const number = value ? Number((value.textContent ?? "").replace(/[,\s]/g, "")) : Number.NaN;
    const label = element.querySelector(".truncate");
    const note = [...element.querySelectorAll(".text-caption")].filter((node) => node !== label).map((node) => (node.textContent ?? "").replace(/\s+/g, " ").trim()).join(" ");
    return { label: (label?.textContent ?? "").trim(), value: Number.isFinite(number) ? number : null, note, href: element.getAttribute("href"), loading: element.getAttribute("aria-hidden") === "true" };
  });
  const list = root.querySelector("ul[aria-label='最近变化'], ul[aria-label='需要看一眼的记忆']");
  return {
    headline: root.querySelector("[data-headline]")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
    tabs: [...root.querySelectorAll("nav[aria-label='记忆'] a")].map((link) => link.textContent ?? ""),
    canvases: root.querySelectorAll("[data-chart]").length, tiles,
    rows: list ? list.querySelectorAll(":scope > li [data-overview-row]").length : 0,
    recipe: root.querySelectorAll("[data-empty]").length, recipeButtons: root.querySelectorAll("[data-empty] button").length,
  };
}

const learned = (id: string, title: string, at: string) => ({
  id, projectId: null, revision: 1, name: `method-${id}`, title, description: "", whenToUse: "", status: "approved", statusReason: null, origin: "inferred", counts: null,
  promotion: { status: "approved", reasons: [], missing: [] }, body: "", createdAt: at, updatedAt: at,
});

/** A capsule with enough to draw the relation graph too: twelve memories, three relations. */
function withGraph() {
  const doc = livedIn();
  const extra = Array.from({ length: 8 }, (_unused, index) => memoryMark(`x${index}`, { label: `又一句 ${index}`, at: `2026-10-0${1 + (index % 8)}T02:00:00.000Z` }));
  return {
    ...doc, summary: { ...doc.summary, memories: 15 }, nodes: [...doc.nodes, ...extra],
    facets: { ...doc.facets, aboutYou: [{ id: "preference", label: "偏好", count: 12 }] },
    edges: [0, 1, 2].map((index) => ({ id: `e${index}`, from: `memory:x${index}`, to: "document:src_a1", type: "rests-on" as const })),
  };
}

/** `[name, arrange, tablists, toolbars]`: the relations card's own switch is a tab list and a toolbar of its block's. */
const ACCOUNTS: Array<[string, () => void, number, number]> = [
  ["the owner's first day", () => {
    reads.map.mockResolvedValue(ownerFirstDay());
    reads.methods.mockResolvedValue([]);
    reads.received.mockResolvedValue([]);
  }, 0, 1],
  ["an account that has lived a while", () => {
    reads.map.mockResolvedValue(livedIn());
    reads.methods.mockResolvedValue([learned("m1", "证据矩阵先行", "2026-09-24T02:00:00.000Z"), learned("m2", "先写方法学限制", "2026-10-02T02:00:00.000Z")]);
    reads.received.mockResolvedValue([receivedPack("a"), receivedPack("b", { enabled: true })]);
  }, 0, 1],
  ["an account with enough to draw the relations", () => {
    reads.map.mockResolvedValue(withGraph());
    reads.methods.mockResolvedValue([learned("m1", "证据矩阵先行", "2026-09-24T02:00:00.000Z")]);
    reads.received.mockResolvedValue([receivedPack("a", { enabled: true })]);
  // The page has no tab list (the left column's navigation is links); the relations card's own switch is its block's.
  }, 1, 2],
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TODAY);
  reads.mine.mockResolvedValue({ capsule: { id: "cap_1" }, capsules: [], entries: [], forgotten: [] });
  reads.profile.mockResolvedValue({ records: [], groups: {}, activeCount: 0, pendingCount: 0 });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

describe.each(ACCOUNTS)("总览 of %s", (_name, arrange, tablists, toolbars) => {
  beforeEach(arrange);

  it("is a data page of the framework with its band and its one toolbar row over its body, in order", async () => {
    const { container } = draw();
    await loaded();
    expect(entry).toMatchObject({ template: "T4", budget: "data" });
    const facts = expectComposed(container, { tablists });
    expect(facts.toolbars).toHaveLength(toolbars);
    expect(facts.chrome).not.toBeNull();
  });

  it("sets its text in at most the data page's five size × weight pairs", async () => {
    const { container } = draw();
    await loaded();
    const pairs = typePairs(container);
    expect(table.budgets.data.typePairs).toBe(5);
    expect(pairs.length, pairs.join(", ")).toBeLessThanOrEqual(table.budgets.data.typePairs);
    expect(pairs.some((pair) => pair.endsWith("/medium"))).toBe(false);
    // The tiles' figures are the one metric rung the page has; the page's title, the body and the notes are the others (a block's heading and the sentence share 18/600).
    expect(pairs).toEqual(expect.arrayContaining(["metric/semibold", "title/semibold", "ui/normal"]));
  });

  it("draws the charts it has as canvases and everything else in the document: at most two, and the table is rows", async () => {
    const { container } = draw();
    await loaded();
    const charts = [...container.querySelectorAll("[data-chart]")].map((chart) => chart.getAttribute("data-chart"));
    expect(charts.length).toBeLessThanOrEqual(2);
    expect(charts.every((kind) => kind === "growth" || kind === "relations" || kind === "topic-cloud")).toBe(true);
    expect(container.querySelectorAll("canvas").length).toBeLessThanOrEqual(2);
  });

  it("uses no colour of its own: no inline colour, no arbitrary-value class, no hex", async () => {
    const { container } = draw();
    await loaded();
    const html = container.innerHTML;
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
    expect(html).not.toMatch(/\b(?:text|bg|border|fill|stroke|ring)-\[/u);
    for (const element of container.querySelectorAll<HTMLElement>("[style]")) {
      const style = element.getAttribute("style") ?? "";
      expect(style, style).not.toMatch(/(?:^|;)\s*(?:color|background(?:-color)?|border(?:-color)?|fill|stroke)\s*:/u);
    }
  });

  it("stacks two kinds of section where the sky cannot be drawn (the numbers, and the charts' and table's blocks); the page table allows the sky its third", async () => {
    const { container } = draw();
    await loaded();
    const shapes = sectionShapes(container);
    // jsdom has no GPU, so this is the flat page; the night window of 记忆星环 (owner, 2026-10-31 and 2026-11-26) is the third kind the table allows.
    expect(entry.shapes).toBe(3);
    expect(shapes.length, shapes.join(", ")).toBeLessThanOrEqual(2);
  });

  it("is a page the walk's own judge reads as right: the tiles in order, a table behind them or one recipe", async () => {
    const { container } = draw();
    await loaded();
    const read = probeRead(container);
    const judged = memoryOverviewFindings("memory-overview@desktop", read);
    expect(judged.failures).toEqual([]);
    expect(compositionFacts(container).clickableTags).toEqual([]);
  });
});
