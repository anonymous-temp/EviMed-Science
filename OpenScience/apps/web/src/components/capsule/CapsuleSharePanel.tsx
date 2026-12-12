import type { PrivateMemorySelection } from "@/lib/productClient";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Disclosure } from "@/components/ui/Disclosure";
import { Input } from "@/components/ui/Input";
import { List, ListRow } from "@/components/ui/ListRow";
import {
  createShareLink, deliverCapsule, listSentDeliveries, listShareLinks, revokeShareLink,
  type DeliveryState, type SentDelivery, type ShareLink,
} from "@/lib/capsuleShareClient";
import { recipientsOf } from "@/lib/capsuleText";
import { formatDateTime } from "@/lib/format";
import { productErrorMessage, type CapsuleCard } from "@/lib/productClient";
import { useRead } from "@/lib/useRead";
import { createRequestKey, performWrite } from "@/lib/writeOutcome";
import { ReadView } from "@/components/ui/ReadView";

export const DELIVERY_STATE_LABELS: Record<DeliveryState, string> = {
  delivered: "已送达", opened: "已打开", imported: "已收下", declined: "已拒收", withdrawn: "已撤回", taken_down: "已下架",
};
const LINK_STATE_LABELS: Record<ShareLink["state"], string> = { active: "有效", expired: "已过期", exhausted: "次数已用完", revoked: "已撤回" };

function when(value: string) {
  return formatDateTime(value, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export { recipientsOf };

/**
 * 「分享给平台里的人」, inside 分享与导入 (evidence-flywheel F17, 2026-10-05): hand the capsule to named accounts of this platform in
 * one step, and make a link only signed-in accounts can open. What travels between people is text only. Nothing here lists accounts:
 * a name is typed in full, and the answer to a delivery is how many arrived, the same whatever kept the others from arriving. `card`
 * is what the sender signs these shares with (the 署名, and a title and summary if they wrote them, of the dialog it sits in);
 * without one the shares are signed as the account always was. `excludeEntryIds` are the entries the sender unticked in the preview.
 * The method pack (a folder of methods for other tools) is not a share between accounts and is the export tab's own.
 *
 * Anatomy: recipient input, delivery action, sent list, link action and link list.
 * Variants: delivery to named accounts or an authenticated share link, using the export preview's exact scopes and selections.
 * States: idle, busy, success, recoverable error and revocation confirmation.
 * Hit area: shared Button and Input controls own their targets.
 * Keyboard: standard input, button and confirmation-dialog keyboard behavior.
 * Long content: lists and recipient text wrap within their parent drawer.
 * Theme: semantic text, action and error tokens support both schemes.
 * Responsive: one column with wrapping actions.
 * Verification: CapsuleSharePanel tests cover both channels and the per-share consent reset callback.
 */
export function CapsuleSharePanel({ capsuleId, card, scopes, excludeEntryIds, includePrivateEntries, onShared }: { capsuleId: string | null; card?: CapsuleCard; scopes?: string[]; excludeEntryIds?: string[]; includePrivateEntries?: PrivateMemorySelection[]; onShared?: () => void }) {
  const [names, setNames] = useState("");
  /** The address of the link just made: shown once, because only its hash is kept. */
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ShareLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // The two lists are read on their own, in three states: a failed read says so with its retry — never "you shared nothing" or "no
  // live links", which for a list of links someone could still use is the worst place to draw nothing (UX-share-lists-read-state).
  const sent = useRead<SentDelivery[]>(() => listSentDeliveries(capsuleId!).then((rows) => (Array.isArray(rows) ? rows : [])), [capsuleId, refresh], { enabled: Boolean(capsuleId) });
  const links = useRead<ShareLink[]>(() => listShareLinks(capsuleId!).then((rows) => (Array.isArray(rows) ? rows : [])), [capsuleId, refresh], { enabled: Boolean(capsuleId) });
  // One request id per intent of sending (`WRITE_GRADES["capsule.share.send"]`): the same id until the server answered, so pressing
  // 发送 again after an answer that never came is recognised by the server as the same send — one snapshot, one delivery, one notice
  // (UX-capsule-send-request-id). A different recipient list, card or selection is a new intent.
  const sendKey = useMemo(() => createRequestKey(), []);
  const intent = JSON.stringify([capsuleId, names, card ?? null, scopes ?? null, excludeEntryIds ?? null, includePrivateEntries ?? null]);
  useEffect(() => { sendKey.reset(); }, [sendKey, intent]);

  const perform = useCallback(async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(null); setNotice(null);
    try { await action(); } catch (caught) { if (mounted.current) setError(productErrorMessage(caught)); }
    finally { if (mounted.current) setBusy(false); }
  }, [busy]);

  const recipients = recipientsOf(names);

  return <section className="space-y-4" aria-label="分享给平台里的人">
    <h3 className="text-ui font-semibold text-text">分享给平台里的人</h3>
    {error && <p role="alert" className="text-ui text-error">{error}</p>}
    {notice && <p role="status" className="text-ui text-text-2">{notice}</p>}
    {revoking && <ConfirmDialog
      title="撤回这个链接？"
      body="撤回后没有人能再用它打开这份胶囊；已经收下的人不受影响。"
      confirmLabel="撤回链接"
      onCancel={() => setRevoking(null)}
      onConfirm={() => {
        const link = revoking; setRevoking(null);
        if (!capsuleId) return;
        void perform(async () => { await revokeShareLink(capsuleId, link.id); setRefresh((value) => value + 1); });
      }}
    />}

    <div className="space-y-2">
      <Input label="发给平台内的账号" placeholder="账号名或账号 ID，完全一致；多个用逗号隔开" value={names} disabled={busy || !capsuleId}
        onChange={(event) => setNames(event.target.value)} maxLength={2000} />
      <Button disabled={busy || !capsuleId || recipients.length === 0} onClick={() => void perform(async () => {
        if (!capsuleId) return;
        const requestId = sendKey.current();
        const outcome = await performWrite("capsule.share.send", {
          write: () => deliverCapsule(capsuleId, { recipients, requestId, ...(card ? { card } : {}), ...(excludeEntryIds?.length ? { excludeEntryIds } : {}), ...(scopes ? { scopes } : {}), ...(includePrivateEntries?.length ? { includePrivateEntries } : {}) }),
        });
        sendKey.settle(outcome);
        if (!mounted.current) return;
        if (outcome.kind === "unknown") { setNotice("没有收到发送的结果；再按“发送”只会发出一次。"); setRefresh((value) => value + 1); return; }
        if (outcome.kind === "refused") throw outcome.error;
        const result = outcome.value;
        if (result.delivered > 0) onShared?.();
        setNames(""); setRefresh((value) => value + 1);
        setNotice(result.delivered === 0 ? "没有送达任何人：名字没有对上，或对方现在不能接收。"
          : result.notDelivered > 0 ? `已发给 ${result.delivered} 位；其余 ${result.notDelivered} 位没有送达（名字没有对上，或对方不能接收）。` : `已发给 ${result.delivered} 位。`);
      })}>发送</Button>
    </div>

    {capsuleId && <ReadView state={sent.state} what="发出的分享" onRetry={sent.reload}>
      {(rows) => <Disclosure summary={`发出的分享 ${rows.length} 条`}>
        <List label="发出的分享" divided>
          {rows.map((row) => <ListRow key={row.id} title={row.recipient.name} trailing={`${DELIVERY_STATE_LABELS[row.state] ?? row.state} · ${when(row.createdAt)}`} />)}
        </List>
      </Disclosure>}
    </ReadView>}

    <div className="space-y-2">
      <Button variant="secondary" disabled={busy || !capsuleId} onClick={() => void perform(async () => {
        if (!capsuleId) return;
        const options = { ...(card ? { card } : {}), ...(excludeEntryIds?.length ? { excludeEntryIds } : {}), ...(scopes ? { scopes } : {}), ...(includePrivateEntries?.length ? { includePrivateEntries } : {}) };
        const made = await (Object.keys(options).length ? createShareLink(capsuleId, options) : createShareLink(capsuleId));
        if (mounted.current) { onShared?.(); setCreated(`${window.location.origin}${made.path}`); setRefresh((value) => value + 1); }
      })}>创建分享链接</Button>
      {created && <div className="space-y-1">
        <p className="text-ui text-text">链接只显示这一次，请现在复制：</p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="break-all rounded-sm bg-surface-2 px-2 py-1 text-caption text-text">{created}</code>
          <Button size="sm" variant="secondary" onClick={() => { void navigator.clipboard?.writeText(created).then(() => setNotice("已复制链接")).catch(() => setNotice("没有复制成功，请手动选中复制。")); }}>复制</Button>
        </div>
      </div>}
      {capsuleId && <ReadView state={links.state} what="分享链接" onRetry={links.reload}>
        {(rows) => <Disclosure summary={`分享链接 ${rows.length} 个`}>
          <List label="分享链接" divided>
            {rows.map((link) => <ListRow key={link.id}
              title={`${LINK_STATE_LABELS[link.state]} · 已用 ${link.uses} / ${link.maxUses} 次 · 已收下 ${link.importedCount} 人 · ${when(link.expiresAt)} 到期`}
              actions={link.state === "active" ? <Button size="sm" variant="secondary" destructive disabled={busy} onClick={() => setRevoking(link)}>撤回</Button> : undefined} />)}
          </List>
        </Disclosure>}
      </ReadView>}
    </div>
  </section>;
}
