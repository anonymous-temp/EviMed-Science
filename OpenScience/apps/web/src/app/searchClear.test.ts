// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { sourceRelative as relative } from "@/test/sourceStrings";

/**
 * A search box with text in it has a way out (design reference §3.5, §9.1): the
 * `SearchInput` primitive hides the browser's own cancel glyph, so a box that
 * does not pass `onClear` leaves the query to be deleted by hand, with no
 * 「清除搜索」 button and no Escape. This walks the parsed JSX of every product
 * page and fails on a `<SearchInput>` without `onClear`, and on any other
 * `type="search"` input that hides the browser's clear button without drawing
 * one of its own.
 *
 * `PENDING` is the boxes that belong to another R13 work package (the GEO
 * tabs, the knowledge-base page and the task page) and are wired there; each
 * is a path whose boxes this test does not yet hold. Empty the list the
 * moment those pages carry `onClear` — a path that is gone is reported.
 */
const SRC = fileURLToPath(new URL("..", import.meta.url));

/** The gallery draws the primitive bare, to show its states. */
const NOT_A_PRODUCT_PAGE = new Set(["app/routes/GalleryPage.tsx"]);

/** Boxes wired by the package that owns the page, not by this test's author. */
const PENDING = new Set<string>([]);

function files(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((entry) => files(join(path, entry)));
}

const sources = files(SRC).filter((path) => path.endsWith(".tsx") && !/\.test\.tsx$/.test(path));

function searchBoxes(path: string): { line: number; tag: string; clearable: boolean }[] {
  const text = readFileSync(path, "utf8");
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { line: number; tag: string; clearable: boolean }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
      const named = (name: string) => attrs.some((attr) => attr.name.getText(source) === name);
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      if (tag === "SearchInput") found.push({ line, tag, clearable: named("onClear") });
      if (tag === "input" && attrs.some((attr) => attr.name.getText(source) === "type" && /["']search["']/.test(attr.initializer?.getText(source) ?? ""))) {
        // A hand-made search field is fine while it draws its own clear button next to it.
        found.push({ line, tag, clearable: /label="清除搜索"/.test(text) });
      }
    }
    // A page that hands its search to the framework's toolbar (`toolbar={{ search: { label, value, onChange, onClear } }}`) has no
    // `<SearchInput>` of its own to see: the box is the toolbar's, and its way out is the `onClear` in that object (a spread may carry
    // it). Without it, it is the same box with no way out.
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "search" && ts.isObjectLiteralExpression(node.initializer)) {
      const props = node.initializer.properties;
      const names = props.map((property) => (property.name ? property.name.getText(source) : ""));
      const spread = props.some((property) => ts.isSpreadAssignment(property));
      if (spread || (names.includes("onChange") && names.includes("value"))) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        found.push({ line, tag: "Toolbar search", clearable: spread || names.includes("onClear") });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("search boxes can be cleared", () => {
  const all = sources
    .filter((path) => !relative(SRC, path).startsWith("components/ui/"))
    .flatMap((path) => searchBoxes(path).map((box) => ({ ...box, path: relative(SRC, path) })))
    .filter((box) => !NOT_A_PRODUCT_PAGE.has(box.path));

  it("walked the product pages and found their search boxes", () => {
    expect(sources.length).toBeGreaterThan(120);
    // A floor that proves the walk walked, not a count to keep: a page whose search box became the page shell's `Toolbar` `search`
    // (the GEO tabs, R19) no longer has a `<SearchInput>` of its own; its `search` object is walked below.
    expect(all.length).toBeGreaterThanOrEqual(8);
    // The GEO tabs' boxes are the toolbar's now, and are held as the toolbar's.
    expect(all.filter((box) => box.tag === "Toolbar search").map((box) => box.path)).toEqual(expect.arrayContaining([
      "components/geo/tabs/EvidenceTab.tsx",
      "components/geo/tabs/QuestionsTab.tsx",
      "components/geo/tabs/SourcesTab.tsx",
      "components/geo/tabs/ActionsTab.tsx",
    ]));
    expect(all.map((box) => box.path)).toEqual(expect.arrayContaining([
      "app/routes/MemoryHubPage.tsx",
      "app/routes/FrontierPage.tsx",
    ]));
  });

  it("gives every product-page search box a clear button and Escape", () => {
    const offenders = all
      .filter((box) => !box.clearable && !PENDING.has(box.path))
      .map((box) => `${box.path}:${box.line} <${box.tag}> has no onClear`);
    expect(offenders).toEqual([]);
  });

  it("names only pages that still exist in the pending list", () => {
    const present = new Set(sources.map((path) => relative(SRC, path)));
    expect([...PENDING].filter((path) => !present.has(path))).toEqual([]);
  });
});
