// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { EVIMED_DICTIONARIES } from "../../../../packages/harness-port/src/runtimeUiLocale.mjs";
import { sourceRelative as relative } from "@/test/sourceStrings";

/**
 * The writing rules a string can be checked for mechanically (spec §5.5,
 * §13.7, §14.1; appendix E #25, #26), over every string the shell can render:
 *
 *  - quotation marks are “” (and ‘’ inside them), never 「」『』, which belong
 *    to vertical and Hong Kong / Taiwan typesetting;
 *  - status text is 正在 + a verb with no ellipsis — “加载中…” is the shape
 *    this replaced, and 加载中 / 处理中 / 思考中 are not written at all;
 *  - interface copy types a half-width space between Chinese and a Latin
 *    letter or a digit (“共 29 条”, “打开 PubMed 检索”), except inside a
 *    formatted date (“9月26日”);
 *  - the whole shell sets its Chinese at 400 or 600: no `font-medium`, no
 *    `font-bold` (the lead's 2026-09-27 GEO sweep, widened to every file in
 *    R19.2: Microsoft YaHei has no 500 cut, so a 500 title rendered at 400
 *    on Windows; ESLint holds the same rule at the editor);
 *  - a step in progress is never an orphan 「正在进行」 (R19): `StepState` says
 *    what is being done, how far, since when and where the conversation is.
 *    The four sites that still say it the old way are listed below and may
 *    only be removed, by the migration to `StepState`.
 *
 * Only strings are read — string and template literals and JSX text, parsed
 * with TypeScript — so a comment quoting old copy, a regular expression or an
 * identifier cannot trip it. “失败/错误 as the subject” is a judgement about a
 * sentence, not a pattern, and stays with review.
 *
 * The conversation page's language pack (`zh-x-evimed`, in `harness-port`) is
 * copy the shell ships too — the working line under a reply, the connection and
 * retry states, the sub-task loader — so its values are read by the same four
 * rules (design reference E-13). The kernel's own `zh` dictionary is upstream's
 * and stays out of scope; only what the pack overrides is ours.
 *
 * The whole shell is in scope. The knowledge-base pages, the settings row that
 * imports from a network drive, 循证 GEO and its charts were held out while
 * they were being rewritten (appendix E.6 #10) and were swept on 2026-09-27;
 * GEO's own copy test was folded in here the same day, so there is one rule
 * test and one walk.
 */
const SRC = fileURLToPath(new URL("..", import.meta.url));
/** 循证 GEO: where the walk-through of the module's own files is held (the weight rule used to be only theirs). */
const GEO_SCOPE = [/^components\/geo\//, /^components\/charts\//, /^lib\/geoClient\.ts$/, /^app\/routes\/Geo/];

function files(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((entry) => files(join(path, entry)));
}

/** Every piece of text a file can render: literals, template parts, JSX text. */
function strings(path: string): { line: number; text: string; binding?: string }[] {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { line: number; text: string; binding?: string }[] = [];
  const add = (node: ts.Node, text: string) => {
    const declaration = node.parent;
    const binding = ts.isVariableDeclaration(declaration) && declaration.initializer === node && ts.isIdentifier(declaration.name)
      ? declaration.name.text : undefined;
    found.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text, binding });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    // Object property names are lookup keys, not rendered copy. Check their
    // values as usual, including labels in configuration objects.
    if (ts.isStringLiteral(node) && ts.isPropertyAssignment(node.parent) && node.parent.name === node) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) add(node, node.text);
    else if (ts.isTemplateExpression(node)) {
      add(node.head, node.head.text);
      for (const span of node.templateSpans) add(span.literal, span.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const CORNER_QUOTES = /[「」『』]/;
const STATUS_ELLIPSIS = /(正在[^"'`\n…]{0,16}|[㐀-鿿]中)(…|\.\.\.)/;
const IDLE_STATUS = /加载中|处理中|思考中/;
const UNSPACED = /[㐀-鿿][A-Za-z0-9]|[A-Za-z0-9][㐀-鿿]/;
const WEIGHT_500_OR_700 = /\bfont-(medium|bold)\b/;
/** Caption-sized labels use regular weight except for the single field-label role recorded in DS12. */
const smallTypeIsSemibold = (text: string) => /\btext-(badge|meta|caption|compact)\b/.test(text) && /\bfont-semibold\b/.test(text);
/** 「正在进行，做完会显示在这里」 and a lone 「正在进行：」 with the step's name behind it: what `StepState` replaces. */
const ORPHAN_PROGRESS = /正在进行，做完|正在进行[：:]/;
/** The files that still write it, with how many times. Migrating a page to `StepState` deletes its entry; nothing is added. */
const ORPHAN_PROGRESS_KNOWN: Readonly<Record<string, number>> = {
};
/** A formatted date or ordinal keeps its digits tight: 9月26日, 2026年. */
const DATE_PARTS = /\d+[年月日号]|[年月]\d+/g;

const sources = files(SRC)
  .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) && !/__fixtures__|\.fixtures\.ts$|\/test\//.test(path));
const geoSources = sources.filter((path) => GEO_SCOPE.some((pattern) => pattern.test(relative(SRC, path))));

function offenders(rule: (text: string) => boolean, within: string[] = sources): string[] {
  return within.flatMap((path) =>
    strings(path)
      .filter(({ text }) => rule(text))
      .map(({ line, text }) => `${relative(SRC, path)}:${line}  ${text.trim().slice(0, 60)}`),
  );
}

describe("copy follows the writing rules", () => {
  it("walks the shell it names", () => {
    // Prove the walk walked before trusting what it did not find.
    expect(sources.length).toBeGreaterThan(150);
    const names = sources.map((path) => relative(SRC, path));
    for (const name of [
      "components/ui/Toaster.tsx", "components/sidebar/ProjectBrowser.tsx", "components/settings/ProjectsSection.tsx", "lib/format.ts",
      // The areas that were held out until 2026-09-27: they are read now.
      "app/routes/SourcesPage.tsx", "lib/knowledgeBaseFiles.ts", "components/sources/SourceKeyPoints.tsx", "components/sources/SourceOriginal.tsx",
      "components/settings/ConnectorsSection.tsx", "lib/sourceClient.ts",
    ]) {
      expect(names).toContain(name);
    }
    const geo = geoSources.map((path) => relative(SRC, path));
    expect(geo.length).toBeGreaterThan(30);
    expect(geo).toEqual(expect.arrayContaining(["components/geo/tabs/OverviewTab.tsx", "components/charts/TrendChart.tsx", "app/routes/GeoProjectPage.tsx"]));
  });

  it("quotes with “”, never 「」 or 『』", () => {
    expect(offenders((text) => CORNER_QUOTES.test(text))).toEqual([]);
  });

  it("writes status as 正在 + a verb, without an ellipsis, and never 加载中", () => {
    expect(offenders((text) => STATUS_ELLIPSIS.test(text))).toEqual([]);
    expect(offenders((text) => IDLE_STATUS.test(text))).toEqual([]);
    // JSX splits “正在读取 {filename}…” into pieces; an ellipsis that is JSX
    // text after an expression is the same status.
    const jsxEllipsis = sources.flatMap((path) => {
      const found: string[] = [];
      const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (ts.isJsxText(node) && /^\s*…/.test(node.text)) found.push(`${relative(SRC, path)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
        ts.forEachChild(node, visit);
      };
      if (path.endsWith(".tsx")) visit(source);
      return found;
    });
    expect(jsxEllipsis).toEqual([]);
  });

  it("writes no orphan 「正在进行」: the known ones may only be removed", () => {
    const counts = new Map<string, number>();
    for (const found of offenders((text) => ORPHAN_PROGRESS.test(text))) {
      const file = found.slice(0, found.indexOf(":"));
      counts.set(file, (counts.get(file) ?? 0) + 1);
    }
    const added = [...counts].filter(([file, n]) => n > (ORPHAN_PROGRESS_KNOWN[file] ?? 0)).map(([file, n]) => `${file}: ${n}`);
    expect(added, "an orphan 「正在进行」 was written: use StepState, which says what is being done and where to look").toEqual([]);
    const gone = Object.entries(ORPHAN_PROGRESS_KNOWN).filter(([file, n]) => (counts.get(file) ?? 0) < n).map(([file]) => file);
    if (gone.length > 0) console.info(`ORPHAN_PROGRESS_KNOWN can be lowered: ${gone.join(", ")}`);
  });

  it("types a space between Chinese and Latin letters or digits, except inside a date", () => {
    expect(offenders((text) => UNSPACED.test(text.replace(DATE_PARTS, "")))).toEqual([]);
  });

  it("sets the shell's Chinese at 400 or 600 only", () => {
    expect(offenders((text) => WEIGHT_500_OR_700.test(text))).toEqual([]);
  });

  it("keeps caption-sized text free of semibold emphasis", () => {
    const emphasized = sources.flatMap((path) => strings(path)
      .filter(({ text }) => smallTypeIsSemibold(text))
      .map(({ text, binding }) => ({ file: relative(SRC, path), binding, text })));
    // DS12 now gives AI-brief field labels the 14px UI role. No caption-sized
    // semibold exception remains; new small emphasis must still fail this check.
    expect(emphasized).toEqual([]);
  });

  it("holds the conversation language pack to the same rules", () => {
    const values = Object.entries(EVIMED_DICTIONARIES).flatMap(([namespace, dictionary]) =>
      Object.entries(dictionary as Record<string, string>).map(([key, text]) => ({ where: `${namespace}.${key}`, text })));
    // Prove the walk walked: the five status strings that carried an ellipsis
    // are in the set it reads, in their new shape.
    expect(values.length).toBeGreaterThan(30);
    const byKey = new Map(values.map(({ where, text }) => [where, text]));
    expect(byKey.get("chat.chat.deepDiving")).toBe("EviMed 正在思考");
    expect(byKey.get("conversation.placeholder.workspace")).toBe("正在连接");
    expect(byKey.get("chat.message.retry.active")).toBe("正在重试");
    expect(byKey.get("chat.message.retry.scheduled")).toBe("正在重试");
    expect(byKey.get("subagent.loading.label")).toBe("正在加载子任务");
    expect(byKey.get("schedule.manager.recommend.dailyBrief.prompt")).toContain("创建定时任务“每日简报”");
    const broken = (rule: (text: string) => boolean) => values.filter(({ text }) => rule(text)).map(({ where, text }) => `${where}  ${text}`);
    expect(broken((text) => CORNER_QUOTES.test(text))).toEqual([]);
    expect(broken((text) => STATUS_ELLIPSIS.test(text))).toEqual([]);
    expect(broken((text) => IDLE_STATUS.test(text))).toEqual([]);
    expect(broken((text) => UNSPACED.test(text.replace(DATE_PARTS, "")))).toEqual([]);
  });

  it("reads strings, not comments, and would see a string that breaks a rule", () => {
    const probe = join(SRC, "app/copyRules.test.ts");
    const own = strings(probe).map(({ text }) => text);
    expect(own.some((text) => text.includes("正在"))).toBe(true);
    expect(CORNER_QUOTES.test("搜索「阿司匹林」")).toBe(true);
    expect(STATUS_ELLIPSIS.test("加载中…")).toBe(true);
    expect(STATUS_ELLIPSIS.test("EviMed 思考中…")).toBe(true);
    expect(STATUS_ELLIPSIS.test("正在重试…")).toBe(true);
    expect(STATUS_ELLIPSIS.test("正在读取 报告.pdf…")).toBe(true);
    expect(IDLE_STATUS.test("加载中")).toBe(true);
    // The banned class is assembled here so that the lint rule that bans it does not forbid the proof that the test sees it.
    expect(WEIGHT_500_OR_700.test(`text-ui font-${"medium"} text-text`)).toBe(true);
    expect(WEIGHT_500_OR_700.test(`text-ui font-${"bold"}`)).toBe(true);
    expect(WEIGHT_500_OR_700.test("text-ui font-semibold")).toBe(false);
    expect(smallTypeIsSemibold("text-caption font-semibold")).toBe(true);
    expect(smallTypeIsSemibold("font-semibold text-compact")).toBe(true);
    expect(smallTypeIsSemibold("text-caption font-normal")).toBe(false);
    expect(smallTypeIsSemibold("text-ui font-semibold")).toBe(false);
    expect(ORPHAN_PROGRESS.test("正在进行，做完会显示在这里。")).toBe(true);
    expect(ORPHAN_PROGRESS.test("正在进行：证据")).toBe(true);
    expect(ORPHAN_PROGRESS.test("暂停后将取消正在进行和排队中的研究")).toBe(false);
    expect(UNSPACED.test("共29条".replace(DATE_PARTS, ""))).toBe(true);
    expect(UNSPACED.test("9月26日".replace(DATE_PARTS, ""))).toBe(false);
  });
});
