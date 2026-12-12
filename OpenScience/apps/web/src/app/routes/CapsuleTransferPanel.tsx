import { useEffect, useRef, useState } from "react";
import { CapsuleSharePanel } from "@/components/capsule/CapsuleSharePanel";
import { ReceivedShelf } from "@/components/capsule/ReceivedShelf";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Disclosure } from "@/components/ui/Disclosure";
import { Drawer } from "@/components/ui/Drawer";
import { Input, inputClasses } from "@/components/ui/Input";
import { List, ListRow } from "@/components/ui/ListRow";
import { Note } from "@/components/ui/Note";
import { Toolbar } from "@/components/ui/Toolbar";
import { useKnowledgeConversation } from "@/components/sources/useKnowledgeConversation";
import { getWebProjectId } from "@/lib/apiClient";
import { CAPSULE_SIGNATURE_MAX_CHARS, capsuleEntryPreview, fromSender, recipientsOf, takenEntries } from "@/lib/capsuleText";
import { downloadMethodPack, takeDownSnapshot } from "@/lib/capsuleShareClient";
import { useCapsuleShareFeature } from "@/lib/capsuleShareFeature";
import { formatDateTime } from "@/lib/format";
import { announceMemoryChanged, ensureMyCapsule } from "@/lib/memoryClient";
import { labelFor } from "@/lib/statusLabel";
import {
  downloadCapsuleExport, exportCapsule, importCapsule, listCapsuleExports, previewCapsuleExport, previewCapsuleImport,
  productErrorMessage, revokeCapsuleExport, saveCapsuleDownload,
  type CapsuleCard, type PrivateMemorySelection, type CapsuleExportInput, type CapsuleExportPreview, type CapsuleExportSnapshot, type CapsuleRecord, type CapsuleTransferPreview,
} from "@/lib/productClient";

const SCOPE_LABELS: Record<string, string> = { workstyle: "工作方式", "+profile": "个人背景", "+knowledge": "知识与项目事实" };

function stamp(value: string) {
  return formatDateTime(value, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * One action at a time with its own error and notice: the busy state that keeps
 * a second click from racing the first, and a result that is said where the
 * button is. Both tabs of the drawer use it, each with its own copy.
 */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const perform = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(null); setNotice(null);
    try { await action(); } catch (caught) { if (mounted.current) setError(productErrorMessage(caught)); }
    finally { if (mounted.current) setBusy(false); }
  };
  return { busy, error, notice, setError, setNotice, perform, mounted };
}

/**
 * 导出, the first tab of 分享与导入: hand the researcher's own capsule to
 * someone as an encrypted file, to people of this platform, or as a folder of
 * methods — and the versions already handed out.
 *
 * One column, and each password sits next to the button that needs it
 * (2026-10-07 plan §3.2 item 7): 更新 used to be disabled by a field a page
 * above, which read as a click that did nothing. A version that was handed out
 * is 撤回 in one action with one confirmation that says what happens — it was
 * two red buttons, 撤销 and 下架并停用副本, side by side, that did different
 * irreversible things. What cannot be taken back is said in that confirmation,
 * and nowhere else.
 *
 * The panel opens with one line that says the capsule is the person's and can be taken along (the 2026-08 Manus shutdown showed users
 * told to back up and restore their own agent state, B-landscape 1.9): the file for another account, the method pack for other tools.
 * Under the export button one more says a file cannot be taken back, which is what decides between a file and a link or a delivery.
 *
 * 署名 (2026-10-10 review C4c) is the one optional field above the ways of
 * sharing: the name this share is signed with, which every recipient sees. It
 * arrives filled in with the name the account already has, and a share is made
 * with a signature of its own only when the field holds a different one.
 *
 * What the sender sees is what the recipient will: every entry that would go is
 * listed with a tick (an unticked one stays out of the file, the delivery and the
 * link alike) and, under the list, one sentence per reason for what the platform
 * leaves out (2026-10-23: a person who remembers saying something and cannot find
 * it in the list is told why, and an export was empty with no word of it). A file
 * may be sealed for named accounts of this platform as a delivery names them, so
 * they open it without a password; the title and the summary the recipient reads
 * first can be written (the generated ones are the placeholders), and an update
 * says what changed in the sender's own words.
 *
 * Anatomy: scope controls, entry preview, per-person opt-in, signature, file action and share channels.
 * Variants: new export or an update of a previous snapshot.
 * States: waiting, empty, busy, success and recoverable failure; private selections start empty for each share.
 * Hit area: native labelled checkboxes and shared Button targets.
 * Keyboard: native inputs, disclosure buttons and dialog controls retain their standard keyboard behavior.
 * Long content: entry text wraps in a measured column; preview lists remain scrollable with the drawer.
 * Theme: shared semantic text, surface and action roles in either scheme.
 * Responsive: controls wrap and the drawer keeps one reading column.
 * Verification: CapsuleTransferPanel tests exercise preview selection, digest propagation and consent reset.
 */
export function ExportPanel({ capsule }: { capsule: CapsuleRecord | null }) {
  const [password, setPassword] = useState("");
  const [profile, setProfile] = useState(false);
  const [knowledge, setKnowledge] = useState(false);
  /** 「对方会看到什么」 for the scopes chosen; null until read, or when it cannot be. */
  const [outgoing, setOutgoing] = useState<CapsuleExportPreview | null>(null);
  /** The entries the sender unticked, by the ids the preview gave them. */
  const [unticked, setUnticked] = useState<string[]>([]);
  const [includePrivateEntries, setIncludePrivateEntries] = useState<PrivateMemorySelection[]>([]);
  useEffect(() => { setIncludePrivateEntries([]); setUnticked([]); }, [capsule?.id]);
  /** The accounts of this platform a file is to be sealed for, as typed; the title and the summary the recipient reads first. */
  const [names, setNames] = useState("");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [history, setHistory] = useState<CapsuleExportSnapshot[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  /** The version being updated, the password typed beside its button and what the sender says changed. */
  const [updating, setUpdating] = useState<{ id: string; password: string; changelog: string } | null>(null);
  /** The version a researcher asked to withdraw, held until they confirm. */
  const [withdrawing, setWithdrawing] = useState<CapsuleExportSnapshot | null>(null);
  // Sharing between accounts has its own switch: its panel, and the copies a withdrawal also stops, exist only where the server says so.
  const sharing = useCapsuleShareFeature() === "on";
  const [loading, setLoading] = useState(false);
  /** 署名: filled in with the name the account has once the preview says it, and the sender's own after that. */
  const [signature, setSignature] = useState("");
  const signatureTyped = useRef(false);
  const { busy, error, notice, setError, setNotice, perform, mounted } = useAction();
  // What a conversation begun from an empty export leaves in the composer, unsent: the blanks are the person's to fill.
  const speak = useKnowledgeConversation(getWebProjectId());
  const capsuleId = capsule?.deletedAt ? null : capsule?.id;
  const currentCapsuleId = useRef(capsuleId);
  currentCapsuleId.current = capsuleId;
  const scopes = ["workstyle", ...(profile ? ["+profile"] : []), ...(knowledge ? ["+knowledge"] : [])];
  const accountSignature = outgoing?.card?.author ?? "";
  useEffect(() => { if (!signatureTyped.current && accountSignature) setSignature(accountSignature); }, [accountSignature]);
  /**
   * The card a share is signed with: the signature typed, unless it is the name the account has (or nothing), which the server fills in
   * itself, and the title and summary the sender wrote — the server writes the ones left blank.
   */
  const typedSignature = signature.trim();
  const signedCard: CapsuleCard | undefined = (() => {
    const card: CapsuleCard = {};
    if (typedSignature && typedSignature !== accountSignature) card.author = typedSignature;
    if (title.trim()) card.title = title.trim();
    if (summary.trim()) card.summary = summary.trim();
    return Object.keys(card).length ? card : undefined;
  })();
  const recipientNames = recipientsOf(names);
  const listed = outgoing?.entries ?? [];
  const includedCount = listed.filter(entry => entry.included !== false).length;

  useEffect(() => {
    let active = true; setHistory([]); setHistoryCursor(null);
    if (!capsuleId) { setLoading(false); return; }
    setLoading(true);
    void listCapsuleExports(capsuleId).then(page => { if (active) { setHistory(page.items); setHistoryCursor(page.nextCursor); } })
      .catch(caught => { if (active) setError(productErrorMessage(caught)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [capsuleId, refresh, setError]);

  // What a file of the chosen scopes would carry, read before any password is typed: an account with nothing to share is told so
  // here, not by a refused export (2026-09-26 audit, M-6).
  useEffect(() => {
    let active = true;
    setOutgoing(null);
    if (!capsuleId) return;
    void (async () => {
      try {
        const result = await previewCapsuleExport(capsuleId, { scopes: ["workstyle", ...(profile ? ["+profile"] : []), ...(knowledge ? ["+knowledge"] : [])],
          ...(unticked.length ? { excludeEntryIds: unticked } : {}), ...(includePrivateEntries.length ? { includePrivateEntries } : {}) });
        if (active) setOutgoing(result ?? null);
      } catch { if (active && includePrivateEntries.length) setIncludePrivateEntries([]); /* A changed selection needs fresh consent. */ }
    })();
    return () => { active = false; };
  }, [capsuleId, profile, knowledge, refresh, unticked, includePrivateEntries]);

  /** A file, sealed with `secret`, for the names typed, or both; an update also says in the sender's words what changed. */
  const createExport = (secret: string, supersedes?: string, changelog = "") => perform(async () => {
    if (!capsuleId || (!secret && recipientNames.length === 0)) return;
    const card: CapsuleCard | undefined = changelog.trim() ? { ...signedCard, changelog: changelog.trim() } : signedCard;
    const input: CapsuleExportInput = { scopes, ...(secret ? { password: secret } : {}), ...(recipientNames.length ? { recipientNames } : {}),
      ...(supersedes ? { supersedes } : {}), ...(card ? { card } : {}), ...(unticked.length ? { excludeEntryIds: unticked } : {}), ...(includePrivateEntries.length ? { includePrivateEntries } : {}) };
    const result = await exportCapsule(capsuleId, input);
    saveCapsuleDownload(result.archive, result.filename);
    if (mounted.current) {
      setPassword(""); setUpdating(null); setIncludePrivateEntries([]); setRefresh(value => value + 1);
      // How many of the names the file opens for — the count, never which: the same words a delivery uses.
      const reached = result.reached;
      setNotice(!reached ? "已下载"
        : reached.sealed === 0 ? "已下载，名字没有对上，只能用密码打开"
          : reached.sealed === reached.requested ? `已下载，${reached.sealed} 位不用密码就能打开`
            : `已下载，${reached.sealed} 位不用密码就能打开；其余 ${reached.requested - reached.sealed} 个名字没有对上，或对方不能接收。`);
    }
  });

  /** 导出做法: the approved methods as a folder each, for other tools. It hands nothing to anyone on this platform, so it needs no sharing switch. */
  const exportMethods = () => perform(async () => {
    if (!capsuleId) return;
    await downloadMethodPack(capsuleId);
    if (mounted.current) setNotice("已下载。每个做法一个文件夹，带署名和来源，可以放进其他支持技能的工具。");
  });

  /** 撤回: the version stops being importable here and, where sharing is on, the copies others took stop working. */
  const withdraw = (snapshot: CapsuleExportSnapshot) => perform(async () => {
    if (!capsuleId) return;
    if (snapshot.status !== "revoked") await revokeCapsuleExport(capsuleId, snapshot);
    const done = sharing ? await takeDownSnapshot(capsuleId, snapshot.id, "") : null;
    if (mounted.current) {
      setRefresh(value => value + 1);
      setNotice(done && done.copies > 0 ? `已撤回，别人收下的 ${done.copies} 份副本已停用` : "已撤回");
    }
  });

  return <div className="space-y-8">
    {withdrawing && <ConfirmDialog
      title="撤回这个版本？"
      body={sharing
        ? `撤回后它不能再被导入，别人已经收下的副本会停用并收到一条说明，无法恢复；已下载的离线文件无法收回。${stamp(withdrawing.createdAt)} · ${withdrawing.entryCount} 条。`
        : `撤回后它不能再被导入，无法恢复；已下载的离线文件无法收回。${stamp(withdrawing.createdAt)} · ${withdrawing.entryCount} 条。`}
      confirmLabel="撤回"
      onCancel={() => setWithdrawing(null)}
      onConfirm={() => {
        const snapshot = withdrawing;
        setWithdrawing(null);
        void withdraw(snapshot);
      }}
    />}
    {error && <div role="alert" className="flex flex-wrap items-center gap-3 text-ui text-error">
      <span>{error}</span>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setError(null); setRefresh(value => value + 1); }}>刷新记录</Button>
    </div>}
    {notice && <p role="status" className="text-ui text-text-2">{notice}</p>}

    <div className="max-w-measure">
      <Input label="署名" value={signature} disabled={busy || !capsuleId} maxLength={CAPSULE_SIGNATURE_MAX_CHARS}
        onChange={event => { signatureTyped.current = true; setSignature(event.target.value); }} />
    </div>

    <section className="space-y-3" aria-label="加密导出">
      <h3 className="text-ui font-semibold text-text">导出为加密文件</h3>
      <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ui text-text">
        <legend className="sr-only">包含</legend>
        <span className="text-text-2">包含：工作方式</span>
        <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={profile} disabled={busy} onChange={event => setProfile(event.target.checked)} />个人背景</label>
        <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={knowledge} disabled={busy} onChange={event => setKnowledge(event.target.checked)} />知识与项目事实</label>
      </fieldset>
      {outgoing?.empty ? (
        <Note action={<Button size="sm" variant="secondary" onClick={() => speak("我的工作方式是：\n\n我常做的事：\n我偏好的写作和回答方式：", [])}>说说你的工作方式</Button>}>
          还没有可以分享的内容：学到做法，或在对话里说明你的工作方式之后，就可以分享了。
        </Note>
      ) : listed.length > 0 ? (
        <Disclosure summary={includedCount > 0 && outgoing?.card?.summary ? `对方会看到：${outgoing.card.summary}` : "对方会看到的内容"}>
          <ul className="space-y-2">
            {listed.map((entry, index) => { const shown = capsuleEntryPreview(entry); return (
              <li key={entry.id ?? index} className="text-ui">
                <label className="flex items-start gap-2">
                  {entry.id
                    ? <input type="checkbox" className="mt-1" checked={entry.included !== false} disabled={busy} aria-label={`分享这一条：${shown.summary}${shown.text ? `，${shown.text.slice(0, 40)}` : ""}`}
                      onChange={event => {
                        if (entry.requiresSelection) {
                          setIncludePrivateEntries(current => event.target.checked && entry.id && entry.sha256
                            ? [...current.filter(item => item.id !== entry.id), { id: entry.id, sha256: entry.sha256 }]
                            : current.filter(item => item.id !== entry.id));
                        } else setUnticked(current => event.target.checked ? current.filter(id => id !== entry.id) : [...current, entry.id as string]);
                      }} />
                    : null}
                  <span className="min-w-0">
                    <span className="text-text-3">{shown.summary}</span>
                    {shown.text && <span className={entry.included === false ? "block max-w-measure whitespace-pre-wrap text-text-3 line-through" : "block max-w-measure whitespace-pre-wrap text-text"}>{shown.text}</span>}
                  </span>
                </label>
              </li>
            ); })}
          </ul>
        </Disclosure>
      ) : null}
      {/* Why something the person remembers saying is not in the list: one plain sentence for each reason, with its count. */}
      {outgoing && (outgoing.excluded?.length ?? 0) > 0 && <ul aria-label="没有放进来的内容" className="space-y-1 text-ui text-text-3">
        {outgoing.excluded?.map(item => <li key={item.reason}>{item.text}</li>)}
      </ul>}
      <Disclosure summary="写标题和摘要">
        <div className="max-w-measure space-y-3">
          <Input label="标题" value={title} disabled={busy || !capsuleId} maxLength={150} placeholder={outgoing?.card?.title ?? ""} onChange={event => setTitle(event.target.value)} />
          <Input label="摘要" value={summary} disabled={busy || !capsuleId} maxLength={500} placeholder={outgoing?.card?.summary ?? ""} onChange={event => setSummary(event.target.value)} />
        </div>
      </Disclosure>
      <div className="max-w-measure">
        <Input label="给平台里的某人（选填）" placeholder="账号名或账号 ID，完全一致；多个用逗号隔开" value={names} disabled={busy || !capsuleId}
          hint="写了名字，对方不用密码就能打开。" onChange={event => setNames(event.target.value)} maxLength={2000} />
      </div>
      {/* The password and the button that needs it, in one row. */}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-48 flex-1">
          <Input label="文件密码" type="password" autoComplete="new-password" value={password} disabled={busy || !capsuleId} onChange={event => setPassword(event.target.value)} maxLength={1024} />
        </div>
        <Button disabled={busy || !capsuleId || (!password && recipientNames.length === 0) || outgoing?.empty === true || (outgoing !== null && includedCount === 0)} loading={busy} onClick={() => void createExport(password)}>加密导出</Button>
      </div>
      {/* Said where it helps to choose: a file is the one way out that cannot be taken back; a link or a delivery can. */}
      <p className="max-w-measure text-ui text-text-3">
        {sharing ? "文件交出去就由对方保管，收不回来；发给平台里的账号或用分享链接的，之后还可以撤回。" : "文件交出去就由对方保管，收不回来。"}
      </p>
    </section>

    {sharing && <CapsuleSharePanel capsuleId={capsuleId ?? null} card={signedCard} scopes={scopes} excludeEntryIds={unticked} includePrivateEntries={includePrivateEntries} onShared={() => setIncludePrivateEntries([])} />}

    {/* Not a share between accounts, so not behind its switch: the approved methods as a folder each, for other tools. */}
    {/* The one line about whose it is: a person's way of working is theirs to take along, to another account or another tool. */}
    <section className="space-y-2" aria-label="导出做法">
      <Note action={<Button variant="secondary" disabled={busy || !capsuleId} onClick={() => void exportMethods()}>导出做法</Button>}>这份记忆胶囊是你的，随时可以带走：加密文件能在别的账号里打开，导出的做法能放进其他支持技能的工具。</Note>
    </section>

    {capsuleId && <section className="space-y-2" aria-label="导出的版本">
      <h3 className="text-ui font-semibold text-text">导出的版本</h3>
      {loading ? <p role="status" className="text-ui text-text-3">正在读取</p> : history.length === 0 ? <p className="text-ui text-text-3">还没有导出过。</p> : (
        <List label="导出的版本" divided>
          {history.map(snapshot => <ListRow key={snapshot.id}
            title={`${stamp(snapshot.createdAt)} · ${snapshot.entryCount} 条 · ${snapshot.scopes.map(scope => labelFor(SCOPE_LABELS, scope, "其他范围")).join("、")}${snapshot.status === "revoked" ? " · 已撤回" : ""}`}
            actions={<>
              <Button size="sm" variant="text" data-text-action="view" disabled={busy || snapshot.status === "revoked"} onClick={() => void perform(() => downloadCapsuleExport(capsuleId, snapshot.id))}>再次下载</Button>
              <Button size="sm" variant="text" data-text-action="view" disabled={busy || snapshot.status === "revoked"} aria-expanded={updating?.id === snapshot.id}
                onClick={() => { setIncludePrivateEntries([]); setUpdating(updating?.id === snapshot.id ? null : { id: snapshot.id, password: "", changelog: "" }); }}>更新</Button>
              <Button size="sm" variant="secondary" destructive disabled={busy || (snapshot.status === "revoked" && !sharing)} onClick={() => setWithdrawing(snapshot)}>撤回</Button>
            </>}
            meta={updating?.id === snapshot.id ? (
              <div className="space-y-2 pt-2">
                <div className="max-w-measure">
                  <Input label="更新说明" value={updating.changelog} disabled={busy} maxLength={2000} placeholder="这一版改了什么（不写就由系统数出新增和移除的条数）"
                    onChange={event => setUpdating({ ...updating, changelog: event.target.value })} />
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-48 flex-1">
                    <Input label="文件密码" type="password" autoComplete="new-password" value={updating.password} disabled={busy} maxLength={1024}
                      onChange={event => setUpdating({ ...updating, password: event.target.value })} />
                  </div>
                  <Button disabled={busy || (!updating.password && recipientNames.length === 0)} loading={busy}
                    onClick={() => void createExport(updating.password, snapshot.id, updating.changelog)}>更新并下载</Button>
                </div>
              </div>
            ) : undefined} />)}
        </List>
      )}
      {historyCursor && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void perform(async () => { const page = await listCapsuleExports(capsuleId, historyCursor); if (currentCapsuleId.current === capsuleId) { setHistory(items => [...items, ...page.items]); setHistoryCursor(page.nextCursor); } })}>加载更早的导出</Button>}
    </section>}
  </div>;
}

/**
 * 导入, the second tab: open a file someone gave the researcher, preview what
 * it holds and what will not be taken, and take it whole — then what is waiting
 * to be taken and what was taken.
 *
 * A file made for this account opens with no password. The preview is what comes
 * in; whether the sender could be verified and what the automatic check will
 * leave out are the back office's and are not said (owner ruling 2026-10-10).
 */
export function ImportPanel({ onImported }: { onImported: (capsule: CapsuleRecord) => void }) {
  const [password, setPassword] = useState("");
  const [archive, setArchive] = useState("");
  const [title, setTitle] = useState("收到的研究胶囊");
  const [preview, setPreview] = useState<CapsuleTransferPreview | null>(null);
  const { busy, error, notice, setError, setNotice, perform, mounted } = useAction();

  const upgrading = preview?.upgrades ?? null;
  const taken = preview ? takenEntries(preview.entries, preview.scan) : [];
  const status = preview ? [
    `${taken.length} 条`,
    ...(preview.hostedStatus === "revoked" ? ["已撤回"] : []),
    ...(preview.newerSnapshotId ? ["有更新版本"] : []),
  ].join(" · ") : "";

  return <div className="space-y-8">
    {error && <p role="alert" className="text-ui text-error">{error}</p>}
    {notice && <p role="status" className="text-ui text-text-2">{notice}</p>}

    <section className="space-y-3" aria-label="导入文件">
      <label className="block space-y-2 text-ui text-text">选择胶囊文件<input type="file" accept=".evimedcap" className={inputClasses({ className: "font-normal" })} disabled={busy} onChange={event => {
        const file = event.target.files?.[0]; setArchive(""); setPreview(null);
        if (!file) return;
        if (!file.name.endsWith(".evimedcap") || file.size > 2 * 1024 * 1024) { setError("请选择不超过 2 MiB 的胶囊文件。"); return; }
        void perform(async () => { const content = await file.text(); if (mounted.current) setArchive(content); });
      }} /></label>
      {/* A file made for this account opens without a password. */}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-48 flex-1">
          <Input label="文件密码" type="password" autoComplete="off" disabled={busy} maxLength={1024} value={password} onChange={event => { setPassword(event.target.value); setPreview(null); }} />
        </div>
        <Button variant="secondary" disabled={busy || !archive} onClick={() => void perform(async () => {
          const result = await previewCapsuleImport({ archive, ...(password ? { password } : {}) });
          if (mounted.current) { setPreview(result); if (result?.card?.title) setTitle(result.card.title); }
        })}>预览</Button>
      </div>
      {preview && <div className="space-y-3 pt-2">
        {/* The card its sender signed: what it is, who sent it, what it holds. */}
        {preview.card && <div className="space-y-1">
          {preview.card.title && <p className="text-ui font-semibold text-text">{preview.card.title}</p>}
          {(preview.card.author || preview.card.summary) && <p className="text-ui text-text-2">
            {[preview.card.author ? fromSender(preview.card.author) : null, preview.card.summary ?? null].filter(Boolean).join(" · ")}
          </p>}
        </div>}
        {upgrading && <p className="text-ui text-text">
          会更新你已收下的“{upgrading.title}”：{preview.card?.changelog ?? `新增 ${upgrading.added} 条、移除 ${upgrading.removed} 条`}
        </p>}
        <p className="text-ui text-text">{status}</p>
        <ul className="space-y-1">
          {taken.map((entry, index) => { const shown = capsuleEntryPreview(entry); return <li key={entry.id}>
            <Disclosure summary={shown.summary} defaultOpen={index === 0}>
              <p className="max-w-measure whitespace-pre-wrap text-ui text-text">{shown.text}</p>
            </Disclosure>
          </li>; })}
        </ul>
        {!upgrading && <Input label="收下后的胶囊名称" value={title} disabled={busy} maxLength={150} onChange={event => setTitle(event.target.value)} />}
        <Button disabled={busy || !preview.canImport || (!upgrading && !title.trim())} onClick={() => void perform(async () => {
          const result = await importCapsule({ archive, ...(password ? { password } : {}), expectedDigest: preview.archiveSha256, confirmed: true,
            ...(upgrading ? {} : { title: title.trim() }) });
          if (mounted.current) {
            setPreview(null); setArchive(""); setPassword("");
            setNotice(upgrading ? `已更新“${result.payload.title}”` : `已收下“${result.payload.title}”`); onImported(result);
          }
        })}>{upgrading ? "更新这个胶囊" : "收下这个胶囊"}</Button>
      </div>}
    </section>

    <ReceivedShelf />
  </div>;
}

export type ShareTab = "export" | "import";

/**
 * 「分享与导入」, the drawer from the memory page's 「⋯」: two tabs, 导出 and
 * 导入, each one column (2026-10-07 plan §3.2 item 7) — five to seven sections
 * stacked in one scroll was the page's second page. Every function it had is in
 * one of them.
 *
 * The researcher's own capsule is made when this opens, not when the memory
 * page does: reading the page used to write (2026-10-07 walk, D-P2-8). The
 * import tab does not need it, so a capsule that cannot be made costs the
 * export and nothing else.
 */
export function ShareDrawer({ onClose, onImported, initialTab = "export" }: { onClose: () => void; onImported: () => void; initialTab?: ShareTab }) {
  const [tab, setTab] = useState<ShareTab>(initialTab);
  const [capsule, setCapsule] = useState<CapsuleRecord | null>(null);
  useEffect(() => {
    let active = true;
    void ensureMyCapsule().then((own) => { if (active) setCapsule(own); }, () => { /* export waits; import still works */ });
    return () => { active = false; };
  }, []);
  return (
    <Drawer title="分享与导入" onClose={onClose}>
      <div className="space-y-6">
        <Toolbar label="分享与导入" views={{ label: "分享与导入", items: [{ value: "export", label: "导出" }, { value: "import", label: "导入" }], value: tab, onChange: (next) => setTab(next as ShareTab) }} />
        {tab === "export" ? <ExportPanel capsule={capsule} /> : <ImportPanel onImported={() => { announceMemoryChanged(); onImported(); }} />}
      </div>
    </Drawer>
  );
}
