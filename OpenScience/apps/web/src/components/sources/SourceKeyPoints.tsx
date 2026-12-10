import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { sourcePageForOffset, sourceUnderstandingSchema } from "@evimed/domain";
import { Button } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import { Tooltip } from "@/components/ui/Tooltip";
import { LoadError } from "@/components/cards/LoadError";
import { getWebProjectId } from "@/lib/apiClient";
import { formatDay } from "@/lib/format";
import { productErrorMessage } from "@/lib/productClient";
import { chatPath } from "@/lib/runLocation";
import {
  getSourceNote, getSourceFamily, getSourceMaterials, getSourceUnderstanding, getSourceUses, sourceFailureMessage,
  type SourceAnchor, type SourceFamily, type SourceRecord, type SourceUnderstanding, type SourceUnderstandingResult, type SourceUse,
} from "@/lib/sourceClient";
import { coverageGap, materialEntries, type MaterialEntry, type SourceMaterialsStructure } from "@/lib/sourceMaterials";
import { labelFor } from "@/lib/statusLabel";
import { DatasetMeaningPanel } from "./DatasetMeaningPanel";
import { MarkdownViewer } from "@/components/markdown-viewer/MarkdownViewer";
import { isEditableNote, isReading } from "./sourceView";

/** The most key points a document page lists: what the document says, not everything it says. */
const KEY_POINTS = 8;
/** How many tables and figures are listed before 「显示全部」. */
const MATERIALS_SHOWN = 6;

/**
 * The slots of a paper, as a researcher names them, in the order they are shown. (A document's limits are not a slot: the reading writes them as a list, 「局限」 below.)
 * A paper is read the same way in any discipline
 * (its question, method, data or subjects, main results); the clinical elements are there only when the reading judged it a
 * clinical study. An understanding stored before the discipline-neutral slots has only the clinical ones and is shown with them:
 * a slot a record does not carry is not drawn. Only the ones a paper states are shown — and only for a paper: an understanding read
 * before 2026-10-07, when every PDF was read as one, keeps the paper's slots on its record for a product test, a policy or a
 * contract, and none of them is drawn for it (its type is on the record) until 「重新读取」 reads it with the slots that fit it.
 */
const SLOT_LABELS: Record<string, string> = {
  question: "研究问题", method: "方法", dataOrSubjects: "数据或对象", mainResults: "主要结果",
  design: "研究设计", population: "研究人群", interventionExposure: "干预或暴露", outcomes: "研究终点",
  effectEstimates: "效应估计", doi: "DOI",
};
const PAPER_SLOTS = ["question", "method", "dataOrSubjects", "mainResults", "design", "population", "interventionExposure", "outcomes", "effectEstimates", "doi"];

/** The pages a claim rests on, in order, from where its anchors fall in the text. */
function pagesOf(anchors: readonly SourceAnchor[], pageMap: SourceUnderstandingResult["pageMap"]): number[] {
  const pages = anchors.map((anchor) => sourcePageForOffset(pageMap, anchor.start)).filter((page): page is number => page != null);
  return [...new Set(pages)].sort((left, right) => left - right).slice(0, 2);
}

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The right column of a document's page: what the document says, in the order a researcher asks for it (design
 * reference §13.1, 「要点栏的顺序」), and only from what the control plane already holds:
 *
 *  1. the one-line gist — the same sentence the list row has (the summary's first);
 *  2. for a paper, what it is (who wrote it, where, and its question, method, data, results, DOI — for a clinical study also its design,
 *     people, intervention, endpoints and effect) — only what it states; for any other literature, who wrote it and where, under
 *     「文献信息」 (「研究信息」 is a paper's);
 *  3. what it contains (「包含什么」) and what limits it (「局限」), each only when the reading has some — the reading
 *     writes them from the document, for every type, and an understanding from before they existed has neither (N-17);
 *  4. up to eight key points, each with the page it rests on — a page of a PDF opens that page of the original;
 *  5. one sentence on what was not read, only when something was not (`coverageGap`); a document is never said to be
 *     understood because its file is there;
 *  6. its tables and figures, with their pages;
 *  7. under folds: the whole summary, and the versions before this one;
 *  8. the conversations that used it (「用过它的对话」), last, when there are any (N-16).
 *
 * A table has its data's meaning (`DatasetMeaningPanel`) where the key points would be. A sentence cut out of the summary
 * is never put in for 「包含什么」 or 「局限」: where the reading has none, the page has none, and 「重新读取」 produces them.
 * The column draws what the reading has and nothing about what it has not: a slot with no content is not a row, and is not a row
 * that says it has none (「本文档没有研究设计」); a document the reading has nothing on leaves the column without a sentence.
 */
export function SourceKeyPoints(props: {
  source: SourceRecord;
  busy: boolean;
  /** The address of the page of another version of this document. */
  versionPath: (sourceId: string) => string;
  onShowPage: (page: number) => void;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-6">
      {isEditableNote(props.source) ? <NotePreview key={props.source.id + ":" + props.source.revision} source={props.source} versionPath={props.versionPath} /> : <KeyPointsBody {...props} />}
      <UsedBy source={props.source} />
    </div>
  );
}

function NotePreview({ source, versionPath }: { source: SourceRecord; versionPath: (sourceId: string) => string }) {
  const [family, setFamily] = useState<SourceFamily | null>(null);
  useEffect(() => {
    let active = true;
    setFamily(null);
    if (source.payload.familyId) {
      getSourceFamily(source.id).then(
        (value) => { if (active) setFamily(value); },
        () => { /* Version history is supplementary to the saved note. */ },
      );
    }
    return () => { active = false; };
  }, [source.id, source.payload.familyId, source.payload.generation]);
  const [body, setBody] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError(null);
    getSourceNote(source.id).then(
      (note) => { if (active) setBody(note.body); },
      (failure) => { if (active) setError(`无法打开这篇笔记：${productErrorMessage(failure)}`); },
    );
    return () => { active = false; };
  }, [source.id, attempt]);
  if (error) return <LoadError message={error} onRetry={() => setAttempt((value) => value + 1)} />;
  if (body === null) return <p role="status">正在打开笔记</p>;
  return <div className="space-y-6">
    {body.trim() ? <MarkdownViewer>{body}</MarkdownViewer> : <p className="text-ui text-text-3">这篇笔记尚无正文。</p>}
    <Versions source={source} family={family} versionPath={versionPath} />
  </div>;
}

function KeyPointsBody({ source, busy, versionPath, onShowPage, onRetry }: {
  source: SourceRecord;
  busy: boolean;
  versionPath: (sourceId: string) => string;
  onShowPage: (page: number) => void;
  onRetry: () => void;
}) {
  const [detail, setDetail] = useState<SourceUnderstandingResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { generation, currentUnderstandingId, status, familyId } = source.payload;
  useEffect(() => {
    let active = true;
    setError(null);
    getSourceUnderstanding(source.id).then(
      (value) => { if (active) setDetail(value); },
      (failure) => { if (active) setError(`无法加载内容：${productErrorMessage(failure)}`); },
    );
    return () => { active = false; };
  }, [source.id, generation, currentUnderstandingId, status, attempt]);

  // The tables and figures are asked for only where the ledger says there are some. They are an addition: a read that
  // fails leaves the rest of the column as it is.
  const table = source.display.kind === "table";
  const ledger = source.payload.coverage?.materials;
  const wantsMaterials = !table && !!ledger && !ledger.unavailable && (ledger.tables?.total ?? 0) + (ledger.figures?.total ?? 0) > 0;
  const [structure, setStructure] = useState<SourceMaterialsStructure | null>(null);
  useEffect(() => {
    setStructure(null);
    if (!wantsMaterials) return undefined;
    let active = true;
    getSourceMaterials(source.id).then(
      (result) => { if (active) setStructure(result.materials?.structure ?? null); },
      () => { /* the list of tables and figures is left out; nothing else depends on it */ },
    );
    return () => { active = false; };
  }, [source.id, generation, wantsMaterials]);

  const [family, setFamily] = useState<SourceFamily | null>(null);
  useEffect(() => {
    setFamily(null);
    if (!familyId) return undefined;
    let active = true;
    getSourceFamily(source.id).then(
      (value) => { if (active) setFamily(value); },
      () => { /* the earlier versions are left out */ },
    );
    return () => { active = false; };
  }, [source.id, familyId, currentUnderstandingId]);

  const meaning = table ? (
    !source.personal && <DatasetMeaningPanel projectId={source.projectId} path={source.payload.paths[0] ?? ""} sha256={source.payload.fingerprint?.sha256 ?? null} />
  ) : null;
  if (error) return <LoadError message={error} onRetry={() => setAttempt((value) => value + 1)} />;
  if (!detail) {
    return <div role="status" aria-label="正在加载内容" className="animate-pulse space-y-2"><div className="h-4 w-2/3 rounded bg-surface-2" /><div className="h-4 w-full rounded bg-surface-2" /><div className="h-4 w-1/2 rounded bg-surface-2" /></div>;
  }
  const current = detail.current;
  const versions = <Versions source={source} family={family} versionPath={versionPath} />;
  if (!current) {
    if (isReading(source)) return <div className="space-y-6"><p className="text-ui text-text-3">正在读取</p>{meaning}</div>;
    if (status === "failed" || status === "needs_attention") {
      return (
        <div className="space-y-6">
          <div className="space-y-3">
            <p className="max-w-measure text-ui text-text-2">{sourceFailureMessage(source.payload.error) ?? "这份资料没能读取。"}</p>
            <Button actionKind="start" variant="secondary" disabled={busy} onClick={onRetry}>重新读取</Button>
          </div>
          {meaning}
          {versions}
        </div>
      );
    }
    const gap = coverageGap(source.payload.coverage);
    return (
      <div className="space-y-6">
        {meaning}
        {!meaning && !gap && <p className="text-ui text-text-3">尚无内容解读。<Link className="text-link" to={{ search: "?tab=original" }}>查看原文</Link></p>}
        {gap && <Gap>{gap}</Gap>}
        {versions}
      </div>
    );
  }
  return (
    <Understood source={source} understanding={current} pageMap={detail.pageMap ?? null} meaning={meaning}
      entries={materialEntries(structure)} versions={versions} onShowPage={onShowPage} />
  );
}

function Understood({ source, understanding, pageMap, meaning, entries, versions, onShowPage }: {
  source: SourceRecord; understanding: SourceUnderstanding; pageMap: SourceUnderstandingResult["pageMap"]; meaning: ReactNode;
  entries: MaterialEntry[]; versions: ReactNode; onShowPage: (page: number) => void;
}) {
  const metadata = source.payload.metadata;
  const literature = source.display.kind === "literature";
  const table = source.display.kind === "table";
  const rows: Array<[string, string]> = [];
  if (literature) {
    const authors = metadata?.authors?.filter(Boolean) ?? [];
    if (authors.length > 0) rows.push(["作者", `${authors.slice(0, 3).join("、")}${authors.length > 3 ? " 等" : ""}`]);
    const year = metadata?.publicationDate?.match(/\d{4}/)?.[0] ?? "";
    const published = [metadata?.source?.trim(), year].filter(Boolean).join(" ");
    if (published) rows.push(["发表", published]);
  }
  const paper = sourceUnderstandingSchema(source.display.docType || source.payload.docType).id === "paper";
  if (paper) {
    for (const key of PAPER_SLOTS) {
      const slot = understanding.slots[key];
      if (slot?.state === "known") rows.push([labelFor(SLOT_LABELS, key, "其他"), slot.value]);
    }
  }
  const openable = source.display.format === "pdf";
  const gist = source.display.gist;
  const summary = understanding.summary.trim();
  const gap = coverageGap(source.payload.coverage);
  const hasContents = Boolean(understanding.contents && understanding.contents.length > 0);
  const hasLimitations = Boolean(understanding.limitations && understanding.limitations.length > 0);
  return (
    <div data-kb-keypoints="" className="space-y-5 text-ui text-text">
      {gist ? <Section kind="gist" title="讲了什么"><p className="max-w-measure-body leading-relaxed">{gist}</p></Section>
        : summary ? <Section kind="gist" title="讲了什么"><p className="max-w-measure-body whitespace-pre-wrap leading-relaxed">{summary}</p></Section> : null}
      {table && gap && <Gap>{gap}</Gap>}
      {rows.length > 0 && (
        <Section kind="facts" title={paper ? "研究信息" : "文献信息"}>
          <dl data-kb-facts-grid="" className="grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2">
            {rows.map(([name, value]) => (
              <div key={name} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
                <dt className="w-20 shrink-0 text-caption text-text-3">{name}</dt>
                <dd className="min-w-0 max-w-measure whitespace-pre-wrap text-ui text-text">{value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
      {hasContents && hasLimitations ? (
        <div data-kb-highlights="" className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <TextList kind="contents" title="包含什么" items={understanding.contents} />
          <TextList kind="limitations" title="局限" items={understanding.limitations} />
        </div>
      ) : (
        <>
          <TextList kind="contents" title="包含什么" items={understanding.contents} />
          <TextList kind="limitations" title="局限" items={understanding.limitations} />
        </>
      )}
      {table ? meaning : (
        understanding.claims.length > 0 && (
          <Section kind="claims" title="要点">
            <ol className="space-y-2.5">
              {understanding.claims.slice(0, KEY_POINTS).map((claim, index) => (
                <li key={claim.id} data-kb-claim="" className="flex items-start gap-3">
                  <span data-kb-claim-num="" className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-caption tabular-nums">{index + 1}</span>
                  <span className="min-w-0 max-w-measure leading-relaxed">
                    {claim.statement}
                    <PageRefs pages={pagesOf(claim.evidence, pageMap)} openable={openable} onShowPage={onShowPage} />
                  </span>
                </li>
              ))}
            </ol>
          </Section>
        )
      )}
      {!table && gap && <Gap>{gap}</Gap>}
      {entries.length > 0 && <MaterialList entries={entries} openable={openable} onShowPage={onShowPage} />}
      {gist && summary && flat(summary) !== flat(gist) && (
        <Disclosure summary="完整摘要"><p className="max-w-measure-body whitespace-pre-wrap text-text-2">{summary}</p></Disclosure>
      )}
      {versions}
    </div>
  );
}

/** One of the two lists the reading writes from the document — what it contains, what limits it — or nothing where it has none. */
function TextList({ kind, title, items }: { kind?: string; title: string; items: readonly string[] | undefined }) {
  if (!items || items.length === 0) return null;
  return (
    <Section kind={kind} title={title}>
      <ul className="space-y-1.5">
        {items.map((item, index) => (
          <li key={`${index}:${item}`} className="flex gap-2">
            <span className="w-4 shrink-0 text-center text-text-3" aria-hidden="true">·</span>
            <span className="min-w-0 max-w-measure leading-relaxed">{item}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/**
 * 「用过它的对话」: the conversations that consulted this document — a passage of it came back from a search, or a run read its
 * text — newest first, each a link into the conversation, and last in the column. Nothing is said where there are none: the
 * record begins with the release that made it, and a document nothing used (or that a run read by a path that did not name
 * it) is not told it was unused. A conversation of another project opens through the run's own address, which finds it.
 */
function UsedBy({ source }: { source: SourceRecord }) {
  const [items, setItems] = useState<SourceUse[]>([]);
  const { generation } = source.payload;
  useEffect(() => {
    setItems([]);
    let active = true;
    getSourceUses(source.id).then(
      (result) => { if (active) setItems(Array.isArray(result.items) ? result.items : []); },
      () => { /* the list is an addition; the rest of the column stands without it */ },
    );
    return () => { active = false; };
  }, [source.id, generation]);
  if (items.length === 0) return null;
  const here = getWebProjectId();
  return (
    <Section kind="uses" title="用过它的对话">
      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item.sessionId} className="flex min-w-0 items-baseline justify-between gap-2">
            <Link to={item.projectId === here ? chatPath(item.sessionId) : `/app/runs?run=${encodeURIComponent(item.runId)}`}
              className="min-w-0 truncate text-link hover:underline">{item.title || "一段对话"}</Link>
            <span className="shrink-0 text-caption text-text-3 tabular-nums">{formatDay(item.lastUsedAt)}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Section({ kind, title, children }: { kind?: string; title: string; children: ReactNode }) {
  return (
    <section data-kb-section={kind} className="space-y-2.5">
      <h2 className="text-caption text-text-3">{title}</h2>
      {children}
    </section>
  );
}

/** What was not read, in one sentence; it is there only when something was not. */
function Gap({ children }: { children: string }) {
  return <p data-reader-gap="" className="max-w-measure-body text-text-2">{children}</p>;
}

/** The pages an entry rests on: a link that opens that page of a PDF original, or the page in plain words where there is no page to open on. */
function PageRefs({ pages, openable, onShowPage }: { pages: readonly number[]; openable: boolean; onShowPage: (page: number) => void }) {
  return (
    <>
      {pages.map((page) => openable
        ? <Button key={page} variant="text" size="sm" data-kb-page-ref="" className="ml-1.5 px-1.5 text-accent" onClick={() => onShowPage(page)}>第 {page} 页</Button>
        : <span key={page} className="ml-2 text-text-3">第 {page} 页</span>)}
    </>
  );
}

/** 「表格与图」: each with the page the page job placed it on; the first few, and the rest on request. */
function MaterialList({ entries, openable, onShowPage }: { entries: MaterialEntry[]; openable: boolean; onShowPage: (page: number) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? entries : entries.slice(0, MATERIALS_SHOWN);
  return (
    <Section kind="materials" title="表格与图">
      <ul className="space-y-2">
        {shown.map((entry) => (
          <li key={entry.key} className="flex items-baseline gap-1">
            <Tooltip content={entry.label} kind="label" whenTruncated><span className="min-w-0 truncate">{entry.label}</span></Tooltip>
            <span className="shrink-0"><PageRefs pages={entry.pages.slice(0, 2)} openable={openable} onShowPage={onShowPage} /></span>
          </li>
        ))}
      </ul>
      {entries.length > shown.length && <Button variant="text" size="sm" onClick={() => setAll(true)}>显示全部 {entries.length} 项</Button>}
    </Section>
  );
}

/** The versions before this one, folded; and, for an old version, the way to the newest. */
function Versions({ source, family, versionPath }: { source: SourceRecord; family: SourceFamily | null; versionPath: (sourceId: string) => string }) {
  if (!family || family.items.length < 2) return null;
  const mine = Number(source.payload.publication?.bindings?.[family.familyId ?? ""]?.publicationRevision ?? source.payload.version) || 0;
  const versionOf = (item: SourceRecord) => Number(item.payload.version) || 0;
  const older = family.items.filter((item) => versionOf(item) < mine);
  const newest = family.items.find((item) => versionOf(item) > mine);
  if (!newest && older.length === 0) return null;
  return (
    <div className="space-y-3">
      {newest && (
        <p className="text-caption text-text-3">
          这不是最新的版本。<Link to={versionPath(newest.id)} className="text-link hover:underline">打开最新版本</Link>
        </p>
      )}
      {older.length > 0 && (
        <Disclosure summary={`以前的版本（${older.length}）`}>
          <ul className="space-y-1">
            {older.map((item) => (
              <li key={`${item.id}:${versionOf(item)}`}>
                {item.id === source.id
                  ? <span>第 {versionOf(item)} 版 · {formatDay(item.createdAt)}（内容相同）</span>
                  : <Link to={versionPath(item.id)} className="text-link hover:underline">第 {versionOf(item)} 版 · {formatDay(item.createdAt)}</Link>}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}
