import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { addFrontierFollow, removeFrontierFollow, listFrontierFollows, frontierErrorMessage,
  FRONTIER_SPECIALTIES, FRONTIER_FOLLOWS_CHANGED, type FrontierFollow } from "@/lib/frontierClient";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Input";
import { DataTable } from "@/components/ui/DataTable";
import { Tag } from "@/components/ui/Tag";
import { performWrite, unknownOutcomeMessage } from "@/lib/writeOutcome";
import { FrontierPrefsRow } from "./FrontierOnboarding";
import { FrontierSourceAvatar } from "./FrontierSourceAvatar";

/** The kinds a follow can be, in the reader's words; the card's menu makes the source and event ones, the feed's tag chip the tag ones. */
const KIND_WORDS: Record<FrontierFollow["kind"], string> = { topic: "主题", drug: "药物", specialty: "专科", source: "来源", event: "事件", tag: "标签", query: "关注词" };
/** What a typed follow was read as, in the reader's words. */
const READING_WORDS: Record<NonNullable<FrontierFollow["query"]>["kind"], string> = { drug: "药物", trial: "试验", disease: "疾病", topic: "主题", question: "问题" };

/** What a typed follow will match, said as the names it looks for: the things it is about, together. */
export function followReadingText(follow: FrontierFollow): string | null {
  if (!follow.query) return null;
  return follow.query.concepts.map((names) => names.join("、")).join(" ＋ ");
}

/**
 * Anatomy: preferences, optional zone creation, specialty form, compact follow table and directory links.
 * Variants: creation is available only when the parent supplies its action.
 * States: loading, read failure/retry, empty and content; mutation failures and duplicates remain visible.
 * Hit area: shared Buttons and Select own actions; each zone destination is a native link.
 * Keyboard: native form, shared table controls and links retain keyboard activation.
 * Long content: labels wrap within their table cells; directory links may wrap.
 * Theme: shared primitives and semantic text tokens.
 * Responsive: details share one table cell and actions stack on phones, keeping management in view.
 * Verification: FrontierFollows.test.tsx covers reads, mutations, selection races and directory destinations.
 */
export function FrontierFollows({ selected, onSelect, onChanged, onCreateZone }: {
  selected: string | null; onSelect: (id: string | null) => void; onChanged: () => void;
  /** 「新建专区」, where a typed follow used to be added (2026-10-29): what a reader wants to keep reading is a zone of their own. */
  onCreateZone?: () => void;
}) {
  const [specialty, setSpecialty] = useState(FRONTIER_SPECIALTIES[0]?.key ?? "");
  const [rows, setRows] = useState<FrontierFollow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  /** The follow the reader tried to add twice, said where they are looking. */
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const selection = useRef(selected);
  selection.current = selected;
  const alive = useRef(true);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const at = ++generation.current;
    setLoading(true); setError(null);
    try { const result = await listFrontierFollows(); if (alive.current && at === generation.current) setRows(result); }
    catch (failure) { if (alive.current && at === generation.current) setError(frontierErrorMessage(failure)); }
    finally { if (alive.current && at === generation.current) setLoading(false); }
  }, []);
  useEffect(() => {
    alive.current = true;
    void load();
    const changed = () => { void load(); };
    window.addEventListener(FRONTIER_FOLLOWS_CHANGED, changed);
    return () => { alive.current = false; window.removeEventListener(FRONTIER_FOLLOWS_CHANGED, changed); };
  }, [load]);
  // Following, muting and removing are reversible and almost always accepted (`WRITE_GRADES["frontier.follow"]`): a row's change is
  // drawn at once (`patch`), a refusal puts the rows back and says why, an answer that never came keeps the change and says the result
  // is not yet known; the list is read again after every answer (UX-follow-optimistic).
  const act = async (operation: () => Promise<unknown>, clearSelection?: string, patch?: (rows: FrontierFollow[]) => FrontierFollow[]) => {
    if (pending) return;
    setPending(true); setActionError(null);
    const before = rows;
    const outcome = await performWrite("frontier.follow", {
      write: operation,
      apply: () => { if (patch) setRows(patch); },
      rollback: () => { if (patch) setRows(before); },
    });
    if (!alive.current) return;
    if (outcome.kind === "refused") setActionError(frontierErrorMessage(outcome.error));
    else {
      if (outcome.kind === "unknown") setActionError(unknownOutcomeMessage("关注设置"));
      if (clearSelection && selection.current === clearSelection) onSelect(null);
      onChanged();
      await load();
    }
    if (alive.current) setPending(false);
  };
  const label = FRONTIER_SPECIALTIES.find((item) => item.key === specialty)?.label ?? specialty;
  const submitSpecialty = () => {
    if (!specialty) return;
    // The server upserts on the kind and key, so a second add changes nothing: say so instead of asking. A muted follow is the one
    // exception — adding it again is how it is turned back on.
    const held = rows.find((row) => row.kind === "specialty" && row.key === specialty);
    if (held && !held.muted) { setDuplicate(`已经关注了“${held.label}”`); return; }
    setDuplicate(null);
    void act(() => addFrontierFollow({ kind: "specialty", key: specialty, label }));
  };
  return <div className="space-y-4">
    <FrontierPrefsRow />
    {/* What a reader wants to hear about, in their own words, is a zone of their own now (2026-10-29); the typed follows already made stay below. */}
    {onCreateZone && <Button variant="secondary" onClick={onCreateZone}>新建专区</Button>}
    <form className="flex flex-wrap items-end gap-3 rounded-panel bg-surface-1 p-4" onSubmit={(event) => { event.preventDefault(); submitSpecialty(); }}>
      <Select label="按专科关注" value={specialty} onChange={(event) => { setSpecialty(event.target.value); setDuplicate(null); }}>
        {FRONTIER_SPECIALTIES.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
      </Select>
      <Button type="submit" variant="secondary" disabled={!specialty || pending}>关注专科</Button>
    </form>
    {duplicate && <p role="status" className="text-ui text-text-2">{duplicate}</p>}
    {actionError && <p role="alert" className="text-caption text-error">{actionError}</p>}
    <DataTable label="我的关注" minWidth="min-w-0" rows={rows} rowKey={(row) => row.id} state={loading ? "loading" : error ? "error" : "content"}
      errorMessage={error ?? undefined} onRetry={() => void load()} emptyText="还没有关注。" columns={[
        { key: "label", header: "关注内容", rowHeader: true, cell: (row) => <div className="min-w-0 max-w-40 sm:max-w-xs">
          <div className="relative inline-flex max-w-full items-center gap-1.5">
            {row.kind === "source" && <FrontierSourceAvatar source={{ name: row.label }} />}
            <Button size="sm" variant="text" className="static h-auto min-w-0 shrink whitespace-normal text-left after:absolute after:inset-0 after:content-['']" aria-pressed={selected === row.id} disabled={row.muted} onClick={() => onSelect(row.id)}>{row.label}</Button>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Tag>{row.query ? `${KIND_WORDS[row.kind]} · ${READING_WORDS[row.query.kind]}` : KIND_WORDS[row.kind]}</Tag>
            <span className="text-caption text-text-3">{row.muted ? "已屏蔽" : "关注中"}</span>
          </div>
          {row.newItems ? <p className="text-caption tabular-nums text-text-3">{row.newItems >= 99 ? "99+" : row.newItems} 条新动态</p> : null}
          {followReadingText(row) && <p className="text-caption text-text-3">匹配：{followReadingText(row)}</p>}
        </div> },
        { key: "actions", header: "管理", cell: (row) => {
          const { kind } = row;
          return <div className="flex flex-col gap-1 sm:flex-row sm:gap-2">
            {kind !== "query" && <Button size="sm" variant="text" disabled={pending} aria-label={`${row.muted ? "取消屏蔽" : "屏蔽"} ${row.label}`}
              onClick={() => void act(() => addFrontierFollow({ kind, key: row.key, label: row.label, muted: !row.muted }), !row.muted ? row.id : undefined,
                (list) => list.map((entry) => (entry.id === row.id ? { ...entry, muted: !row.muted } : entry)))}>{row.muted ? "取消屏蔽" : "屏蔽"}</Button>}
            <Button size="sm" variant="text" disabled={pending} aria-label={`移除 ${row.label}`}
              onClick={() => void act(() => removeFrontierFollow(row.id), row.id, (list) => list.filter((entry) => entry.id !== row.id))}>移除</Button>
          </div>;
        } },
      ]} />
    <p className="flex flex-wrap items-center gap-3 text-caption text-text-3">
      <Link to="/app/frontier?view=zones&scope=recommended" className="rounded text-accent hover:underline hover:underline-offset-4">证据专区</Link>
      <Link to="/app/frontier?view=zones&scope=mine" className="rounded text-accent hover:underline hover:underline-offset-4">我的关注</Link>
    </p>
  </div>;
}
