import { SourceConversationDelete } from "./SourceConversationDelete";
import { flushSync } from "react-dom";
import { useUnsavedGuard } from "@/lib/useUnsavedGuard";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { deleteStructuredMemory, forgetReplacedStatement, updateStructuredMemory, webErrorMessage, type WebStructuredMemory } from "@/lib/apiClient";
import { formatDateTime, formatDay } from "@/lib/format";
import { displayMemoryKind, kindTitle } from "@/lib/memoryGroups";
import { readerPath } from "@/lib/knowledgeNav";
import {
  announceMemoryChanged, archiveMemoryRecord, fetchMemorySources, retireCapsuleEntry, undoCapsuleEntry, undoMemoryRecord, type OwnCapsuleEntry,
} from "@/lib/memoryClient";
import { isMemoryConflict, MEMORY_CONFLICT_SENTENCE } from "@/lib/memoryErrors";
import { memoryExcerpt } from "@/lib/memoryText";
import { productErrorMessage, updateCapsuleEntry } from "@/lib/productClient";
import { getSource } from "@/lib/sourceClient";
import { toast } from "@/lib/toast";
import { performWrite, unknownOutcomeMessage } from "@/lib/writeOutcome";
import { MarkdownViewer } from "@/components/markdown-viewer/MarkdownViewer";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Drawer } from "@/components/ui/Drawer";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Tag } from "@/components/ui/Tag";
import { Textarea } from "@/components/ui/Input";
import { ConversationLink } from "./ConversationLink";
import { DrawerSection } from "./DrawerSection";
import { RelatedSection } from "./RelatedSection";
import type { FactItem } from "./memoryItems";
import { breath, displayMemoryText, fileTopic, isFileMemory, memoryText } from "./memoryNative";
import { ValidityBar, validitySpan } from "./ValidityBar";

function when(value: string | null | undefined) {
  if (!value) return "";
  return formatDateTime(value, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function failed(error: unknown) {
  return webErrorMessage(error, { fallback: "操作未完成，请重试。" });
}

/**
 * The conversation a memory came out of: the session its first evidence names.
 *
 * An evidence `sourceRef` is `sessions/<id>/messages/<n>`, which is also the
 * address the conversation opens at — so 「来源对话」 is a link back to the place
 * the memory was said, and not a claim the page cannot honour.
 */
export function memorySources(record: WebStructuredMemory) {
  return record.evidence.flatMap(item => {
    const sessionId = /^sessions\/([^/]+)\//.exec(item.sourceRef ?? "")?.[1];
    return sessionId ? [{ sessionId, at: item.observedAt ?? record.createdAt, projectId: item.projectId ?? undefined,
      titleKey: item.conversationTitleKey }] : [];
  });
}

export function memorySource(record: WebStructuredMemory) {
  return memorySources(record)[0] ?? null;
}

/**
 * One fact, opened from its row (2026-10-07 plan §3.2 item 4): the sentence,
 * where it came from, the versions it has had, and what the researcher can do
 * with it — 编辑 in place and 忘记.
 *
 * Under the title: since when, and the project when it is a project's fact. Whose
 * words a memory is follows its retained source attribution (G7): an uncertain
 * source is never displayed as a confirmed human fact. The researcher sees
 * the content, its date, source context and available actions. 「来源对话」
 * is a link in here and nowhere else, because opening a conversation can start
 * that project's runtime and a click on a row must never do that.
 *
 * Everything the old row did is here: a note an outside agent proposed waits to
 * be confirmed; the undo of the last change and 「不再记这条」 are in the 「⋯」.
 * 忘记 archives, as a revision the toast takes back and 已忘记的内容 restores;
 * 不再记这条 deletes and stops the engine from learning it again, so it is the one
 * that asks first.
 */
/** What a memory used to say and no longer does, as the map draws it in grey. */
export interface FormerStatement { id: string; text: string; until: string | null }

/**
 * Component: FactDrawer; owner: memory; rules: DS21, DESIGN.md.
 * Anatomy: memory text, edits, source context, versions and existing actions.
 * Variants: native record, capsule entry and proposed note.
 * States: reading, editing, saving, conflict and retryable error.
 * Hit area: shared Button and Menu controls.
 * Keyboard: Drawer focus, native controls and existing unsaved guard.
 * Long content: wraps and scrolls within the existing drawer.
 * Theme: semantic text, surfaces and controls.
 * Responsive: existing bounded drawer width.
 * Verification: FactDrawer tests; live native path acceptance is separate.
 */
export function FactDrawer({ item, formerly = [], projectName, conversations, siblings = [], onClose, onChanged, onOpenRecord, canOpenRecord, onAskAbout }: {
  /** Its old statements, which are the person's to have gone: where the map opened the drawer, it knows them. */
  formerly?: readonly FormerStatement[];
  item: FactItem;
  /** The project a project's fact belongs to, when the shell knows its name. */
  projectName: string | null;
  /** What each conversation was about, by its id (the memory profile's `conversations`): the 《…》 the source link names. */
  conversations?: Record<string, string>;
  /** The other lines of the document a line of the profile belongs to, so the drawer can show the line in its document. */
  siblings?: readonly WebStructuredMemory[];
  onClose: () => void;
  onChanged: () => void;
  /** Opens another memory in this drawer, from its 关联 section; absent where the page cannot. */
  onOpenRecord?: (recordId: string) => void;
  canOpenRecord?: (recordId: string) => boolean;
  /** Drafts the identity question in the ordinary composer; nothing is merged from this hint alone. */
  onAskAbout?: (draft: string, projectId: string) => void;
}) {
  const record = item.kind === "record" ? item.record : null;
  const entry: OwnCapsuleEntry | null = item.kind === "entry" ? item.entry : null;
  const text = record ? memoryText(record) : entry?.payload.content ?? "";
  // A memory kept as a file is a topic with statements under it: the drawer shows the file as it is written and edits all of it.
  const file = record ? isFileMemory(record) : false;
  // A filename-only topic is content too: expose it in the same editor as an H1.
  const editableText = file && record && !/^#\s/mu.test(text) ? `# ${fileTopic(record)}\n${text}` : text;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(editableText);
  const [busy, setBusy] = useState(false);
  const editGuard = useUnsavedGuard(editing && value !== editableText, () => setEditing(false), busy);
  const [rejecting, setRejecting] = useState(false);
  const [removingFormer, setRemovingFormer] = useState<FormerStatement | null>(null);
  useEffect(() => { if (!editing) setValue(editableText); }, [editableText, editing]);
  // 编辑 was a button a moment ago, so the field it opens takes the focus.
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (editing) field.current?.focus(); }, [editing]);
  // The knowledge-base documents the memory was written from, named by their titles: read when the drawer opens, because the
  // profile does not carry the sources of every row. A document the reader cannot open is not offered, and a failed read
  // leaves the drawer as it was (principle 19).
  const [materials, setMaterials] = useState<{ id: string; title: string }[]>([]);
  const recordId = record?.id ?? "";
  useEffect(() => {
    if (!recordId) return;
    let cancelled = false;
    void (async () => {
      try {
        const links = await fetchMemorySources(recordId);
        const ids = links.filter((link) => link.type === "knowledge_source").map((link) => link.id).slice(0, 3);
        const found = await Promise.all(ids.map(async (id) => {
          try {
            const title = (await getSource(id)).display?.title?.trim();
            return title ? { id, title } : null;
          } catch { return null; }
        }));
        const named = found.filter((item): item is { id: string; title: string } => item !== null);
        // Nothing to name is nothing to draw again.
        if (!cancelled && named.length > 0) setMaterials(named);
      } catch { /* the drawer stands without them */ }
    })();
    return () => { cancelled = true; };
  }, [recordId]);

  const run = async (operation: () => Promise<void>, error: (reason: unknown) => string = failed) => {
    setBusy(true);
    try {
      await operation();
      announceMemoryChanged();
      onChanged();
    } catch (reason) {
      // Someone changed the memory first (the memory itself, writing from a conversation): read it again, so the next try is made on what it says now.
      if (isMemoryConflict(reason)) { toast.error(MEMORY_CONFLICT_SENTENCE); onChanged(); }
      else toast.error(error(reason));
    } finally {
      setBusy(false);
    }
  };

  // ---- a memory record ----
  const saveRecord = (next: { value?: string; status?: "active" }) => run(async () => {
    if (!record) return;
    const edited = next.value?.trim();
    const saved = await updateStructuredMemory(record, {
      ...(edited ? { value: edited, summary: edited } : {}),
      ...(next.status ? { status: next.status } : {}),
    });
    flushSync(() => setEditing(false));
    toast.success(next.status && !edited ? "已确认" : "已保存");
    // A line of the profile is named by its words: the edited line has a new name, and the drawer follows it.
    if (saved && saved.id !== record.id) onOpenRecord?.(saved.id);
  });
  // Forgetting is reversible and almost always accepted (`WRITE_GRADES["memory.forget"]`): the drawer closes at once, the toast offers
  // 撤销 once the server confirmed, a refusal says so with the way back to the line, and an answer that never came says the result is
  // not yet known rather than that it failed (UX-memory-forget-optimistic).
  const forgetOptimistically = async <T,>(write: () => Promise<T>, undo: (done: T) => Promise<unknown>, reason: (error: unknown) => string, reopen?: () => void) => {
    const outcome = await performWrite("memory.forget", { write, apply: onClose });
    announceMemoryChanged();
    onChanged();
    if (outcome.kind === "succeeded") {
      toast.success("已忘记", {
        action: { label: "撤销", onClick: () => void undo(outcome.value).then(() => { announceMemoryChanged(); onChanged(); }, (error) => toast.error(reason(error))) },
      });
    } else if (outcome.kind === "unknown") toast.error(unknownOutcomeMessage("忘记"));
    else if (isMemoryConflict(outcome.error)) toast.error(MEMORY_CONFLICT_SENTENCE);
    else toast.error(`没能忘记：${reason(outcome.error)}`, reopen ? { action: { label: "重新打开", onClick: reopen } } : undefined);
  };
  const forgetRecord = () => {
    if (!record) return;
    void forgetOptimistically(() => archiveMemoryRecord(record.id, record.version), (archived) => undoMemoryRecord(record.id, archived.version), failed,
      onOpenRecord ? () => onOpenRecord(record.id) : undefined);
  };
  const undoRecord = () => run(async () => {
    if (!record) return;
    const result = await undoMemoryRecord(record.id, record.version);
    toast.success(result.undone === "removed" ? "已撤销这条记忆" : "已撤销上次改动");
    if (result.undone === "removed") onClose();
  });
  const reject = () => run(async () => {
    if (!record) return;
    setRejecting(false);
    await deleteStructuredMemory(record.id);
    onClose();
    toast.success("已删除");
  });

  const removeFormer = () => run(async () => {
    if (!record || !removingFormer) return;
    const { id } = removingFormer;
    setRemovingFormer(null);
    await forgetReplacedStatement(record.id, id);
    toast.success("已删除");
  });

  // ---- a note of the researcher's own capsule ----
  const capsuleId = entry?.payload.capsuleId ?? "";
  const saveEntry = () => run(async () => {
    if (!entry) return;
    await updateCapsuleEntry(capsuleId, entry.id, { content: value.trim(), expectedRevision: entry.revision });
    flushSync(() => setEditing(false));
    toast.success("已保存");
  }, productErrorMessage);
  const forgetEntry = () => {
    if (!entry) return;
    void forgetOptimistically(() => retireCapsuleEntry(capsuleId, entry.id, entry.revision), (retired) => undoCapsuleEntry(capsuleId, retired), productErrorMessage);
  };
  const undoEntry = () => run(async () => {
    if (!entry) return;
    const result = await undoCapsuleEntry(capsuleId, entry);
    toast.success(result.undone === "removed" ? "已撤销这一条" : "已撤销上次改动");
    if (result.undone === "removed") onClose();
  }, productErrorMessage);

  // A note an outside agent proposed (the agent-memory API's `/note`) waits for the researcher: 确认 to take it, 不要 to put it away
  // (retired, so 已忘记的内容 can bring it back).
  const candidate = entry?.payload.status === "candidate";
  const confirmEntry = () => run(async () => {
    if (!entry) return;
    await updateCapsuleEntry(capsuleId, entry.id, { status: "approved", expectedRevision: entry.revision });
    toast.success("已确认");
  }, productErrorMessage);
  const since = formatDay(record?.createdAt ?? entry?.createdAt ?? null);
  // When it was last used, and for one long unused that it is still kept: the map draws such a memory dim, and a dim mark is not a forgotten one.
  const used = record?.lastRecalledAt ? `最近用到：${formatDay(record.lastRecalledAt)}` : record && (record.freshness ?? 1) < 0.33 ? "很久没用到，仍然记着" : "";
  const source = record ? memorySource(record) : null;
  const hostSources = new Map<string, string>();
  for (const item of record?.evidence ?? []) {
    const id = /^external\/dsh-(external_[a-f0-9]{64})$/.exec(item.sourceRef ?? '')?.[1];
    if (id && item.projectId && item.externalSource?.operation === 'ingest') hostSources.set(id, item.projectId);
  }
  const revisions = record ? [...record.revisions].reverse().slice(0, 5) : [];
  const undoable = record ? record.revisions.length > 0 : (entry?.revision ?? 1) > 1;

  const menu: MenuEntry[] = [
    ...(undoable ? [{ label: "撤销上次改动", disabled: busy, onSelect: () => void (record ? undoRecord() : undoEntry()) }] : []),
    // On every memory, so that having the item says nothing about where the memory came from.
    ...(record ? [{ label: "不再记这条", destructive: true, disabled: busy, onSelect: () => setRejecting(true) }] : []),
  ];

  const sentence = memoryExcerpt(record ? displayMemoryText(record) : text, 4_000);
  const lines = record?.document ? siblings.filter((other) => other.document?.id === record.document?.id && other.id !== record.id) : [];
  const save = () => (record ? void saveRecord({ value, status: "active" }) : void saveEntry());

  return (
    <>
      {editGuard.confirming && <ConfirmDialog title="放弃未保存的修改？" confirmLabel="放弃修改" onConfirm={editGuard.discard} onCancel={editGuard.keepEditing} />}
      <Drawer
        title={record ? kindTitle(displayMemoryKind(record)) : kindTitle(entry?.payload.factKind ?? "")}
        description={[projectName, since, used].filter(Boolean).join(" · ")}
        onClose={onClose}
        dirty={editing && value !== editableText}
        busy={busy}
        actions={menu.length > 0 ? <Menu label="更多" items={menu} /> : undefined}
      >
        <div className="flex min-h-full flex-col gap-6">
          {editing ? (
            <form
              className="space-y-2"
              onSubmit={(event) => { event.preventDefault(); if (value.trim()) save(); }}
            >
              <Textarea ref={field} disabled={busy} value={value} onChange={(event) => setValue(event.target.value)} aria-label="编辑这条记忆" rows={4} maxLength={entry ? 20_000 : undefined} />
              <div className="flex gap-2">
                <Button actionKind="set" type="submit" size="sm" loading={busy} disabled={!value.trim()}>保存</Button>
                <Button size="sm" variant="text" data-text-action="cancel" disabled={busy} onClick={editGuard.requestClose}>取消</Button>
              </div>
            </form>
          ) : (
            file
              ? (
                <div className="space-y-2">
                  {/* A file is a topic with statements under it: the topic leads, unless the file's own first heading already is it. */}
                  {record && !/^#\s/u.test(text.trimStart()) && <p className="text-body font-semibold text-text">{fileTopic(record)}</p>}
                  <MarkdownViewer className="text-ui text-text">{sentence}</MarkdownViewer>
                </div>
              )
              : <p className="whitespace-pre-wrap text-body text-text">{sentence}</p>
          )}

          {lines.length > 0 && (
            <DrawerSection label="个人档案里的其他内容">
              <ul className="space-y-1 text-ui text-text-2">
                {lines.map((other) => (
                  <li key={other.id}>
                    {onOpenRecord && canOpenRecord?.(other.id)
                      ? <button type="button" className="text-left hover:underline" onClick={() => onOpenRecord(other.id)}>{memoryExcerpt(displayMemoryText(other), 120)}</button>
                      : memoryExcerpt(displayMemoryText(other), 120)}
                  </li>
                ))}
              </ul>
            </DrawerSection>
          )}

          {record && <ValidityBar span={validitySpan(record)} />}
          {record?.currentPreferenceId && onOpenRecord && canOpenRecord?.(record.currentPreferenceId) && (
            <Button size="sm" variant="secondary" onClick={() => onOpenRecord(record.currentPreferenceId!)}>查看当前值</Button>
          )}

          {record && onAskAbout && (record.possibleSamePerson?.length ?? 0) > 0 && (
            <DrawerSection label="可能是同一人">
              <ul className="space-y-2">
                {record.possibleSamePerson?.map((person) => (
                  <li key={person.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-ui text-text">{person.label}</span>
                    <Button size="sm" variant="secondary" onClick={() => onAskAbout(`请确认“${record.summary}”和“${person.label}”是否是同一人。请先问我，再按我的答复处理。`, item.projectId ?? "default")}>去确认</Button>
                  </li>
                ))}
              </ul>
            </DrawerSection>
          )}

          {candidate && (
            <div className="flex flex-wrap items-center gap-2">
              <Tag>待确认</Tag>
              <Button actionKind="set" size="sm" variant="secondary" loading={busy} onClick={() => void confirmEntry()}>确认</Button>
              <Button actionKind="set" size="sm" variant="secondary" disabled={busy} onClick={() => void forgetEntry()}>不要</Button>
            </div>
          )}

          {record && (record.attribution || record.evidence.length > 0 || source || materials.length > 0) && (
            <DrawerSection label="出处">
              {record.attribution && <p className="text-ui text-text-2">{({engine:"整理出的内容，尚未核实",unknown:"来源尚未核实",imported:"从其他来源导入",manual:"你编辑过的内容",mixed:"由多处内容整理",assistant:"助手曾提出的建议",document:"资料中的说法",opinion:"本人表达的看法"} as Record<string,string>)[record.origin] ?? "来源尚未核实"}</p>}
              {/* What the platform wrote from the person's own act has no conversation to open: it says what it was (an import, a choice made twice). */}
              {record.evidence.filter((evidence) => evidence.label).slice(0, 1).map((evidence) => (
                <p key={evidence.fingerprint || evidence.sourceRef} className="text-ui text-text-2">
                  {evidence.externalSource ? `${evidence.externalSource.operation === 'ingest' ? '外部智能体' : '来自外部助手'} ${evidence.externalSource.client}，${formatDay(evidence.externalSource.saidAt)}`
                    : <>{evidence.label}{formatDay(evidence.observedAt) ? `（${formatDay(evidence.observedAt)}）` : ""}</>}
                </p>
              ))}
              {/* A memory of the native engine names its conversation and keeps no quotation: only what was quoted is quoted. */}
              {record.evidence.filter((evidence) => evidence.quote).slice(-3).reverse().map((evidence) => (
                <div key={evidence.fingerprint || `${evidence.sourceRef}-${evidence.observedAt}`}>
                  <p className="text-ui text-text-2">“{memoryExcerpt(evidence.quote, 200)}”</p>
                  {evidence.observedAt && <p className="text-caption text-text-3">{when(evidence.observedAt)}</p>}
                </div>
              ))}
              {source && (
                <ConversationLink projectId={record.scope === "project" ? record.scopeId : source.projectId ?? null} sessionId={source.sessionId}>
                  {conversations?.[source.titleKey ?? source.sessionId] ? `来源对话：《${memoryExcerpt(conversations[source.titleKey ?? source.sessionId], 40)}》` : "来源对话"}
                  {formatDay(source.at) ? `（${formatDay(source.at)}）` : ""}
                </ConversationLink>
              )}
              {source && (record.scope === "project" ? record.scopeId : source.projectId) && (
                <SourceConversationDelete projectId={(record.scope === "project" ? record.scopeId : source.projectId)!} sessionId={source.sessionId} onChanged={onChanged} />
              )}
              {Array.from(hostSources, ([id, projectId]) => <SourceConversationDelete key={id} projectId={projectId} sessionId={id} onChanged={onChanged} />)}
              {materials.map((material) => (
                <Link key={material.id} to={readerPath(material.id, { scope: null, kind: null, q: "" })} className="block max-w-measure rounded text-left text-ui text-accent underline underline-offset-4 hover:decoration-2">
                  {`依据的资料：《${memoryExcerpt(material.title, 60)}》`}
                </Link>
              ))}
            </DrawerSection>
          )}

          {record && <RelatedSection recordId={record.id} onOpenRecord={onOpenRecord} canOpen={canOpenRecord} />}

          {formerly.length > 0 && (
            <DrawerSection label="以前的说法">
              <ul className="space-y-1 text-ui text-text-2">
                {formerly.map((statement) => (
                  <li key={statement.id} className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0">{statement.text}{statement.until ? `（到 ${formatDay(statement.until)}）` : ""}</span>
                    <Button actionKind="set" size="sm" variant="secondary" destructive disabled={busy} className="shrink-0" onClick={() => setRemovingFormer(statement)}>删掉</Button>
                  </li>
                ))}
              </ul>
            </DrawerSection>
          )}

          {revisions.length > 0 && (
            <DrawerSection label="以前的版本">
              <ul className="space-y-1 text-ui text-text-2">
                {revisions.map((revision) => (
                  <li key={revision.version}>
                    {when(revision.changedAt)}
                    {revision.changedAt ? "：" : ""}{memoryExcerpt(file ? breath(revision.value) : revision.summary || revision.value, 120)}
                  </li>
                ))}
              </ul>
            </DrawerSection>
          )}

          {!editing && (
            <div className="mt-auto flex gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => setEditing(true)}>编辑</Button>
              <Button actionKind="set" variant="secondary" destructive disabled={busy} onClick={() => void (record ? forgetRecord() : forgetEntry())}>忘记</Button>
            </div>
          )}
        </div>
      </Drawer>
      {removingFormer && (
        <ConfirmDialog
          title="删掉这条以前的说法？"
          body={`“${removingFormer.text}”会从历史里删除，不能恢复，以后也不会再记下同样的内容。现在的说法不变。`}
          confirmLabel="删除"
          onConfirm={() => void removeFormer()}
          onCancel={() => setRemovingFormer(null)}
        />
      )}
      {rejecting && (
        <ConfirmDialog
          title="不再记这条？"
          body="删除后也不会再记下类似的内容；只想暂时不用，请选“忘记”。"
          confirmLabel="删除"
          onConfirm={() => void reject()}
          onCancel={() => setRejecting(false)}
        />
      )}
    </>
  );
}
