import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { FileText, ListTree, MessageSquare, ThumbsDown, ThumbsUp, type LucideIcon } from "lucide-react";
import { Link, useLocation } from "react-router";
import { FormDialog } from "@/components/ui/FormDialog";
import { Button, buttonClasses, type ButtonProps } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Radio } from "@/components/ui/Radio";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input, Textarea } from "@/components/ui/Input";
import { Section } from "@/components/ui/Section";
import { List } from "@/components/ui/ListRow";
import { Menu } from "@/components/ui/Menu";
import { Outline, useOutline } from "@/components/ui/Outline";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import { useWide } from "@/lib/useMediaQuery";
import { StateScreen } from "@/components/ui/StateScreen";
import { MarkdownViewer } from "@/components/markdown-viewer/MarkdownViewer";
import { toast } from "@/lib/toast";
import { formatClock, formatDate, formatDateTime } from "@/lib/format";
import { evimedSearchFailure } from "@/lib/evimedSearchClient";
import { evidenceZoneRequest, safeEvidenceUrl, zoneFlag, zoneNumber, zoneRecord, zoneRows, zoneText, type EvidenceZoneCard, type ZoneRecord } from "@/lib/evimedEvidenceZoneClient";
import { evidenceBody, evidenceCharts, evidenceQuestion, evidenceReferences, evidenceReplies } from "./evidenceZoneReaderModel";
import { EvidenceZoneDataChart } from "./EvidenceZoneDataChart";

const scoreFields = [
  ["totalScore", "总分"], ["innovativeness", "创新性"], ["rigor", "严谨性"], ["practicality", "临床实用"], ["academic", "学术价值"],
] as const;
const reviewFields = [
  ["text1", "这项证据的创新性如何？"], ["text2", "核心结论是否被充分、可靠地证明？"], ["text3", "研究的可重复性与结果解读如何？"], ["text4", "其他意见（选填）"],
] as const;
const failedMessage = (error: unknown) => evimedSearchFailure(error).message;
const DEFAULT_READER_MODES: readonly string[] = [];
const countLabel = (value: unknown) => zoneNumber(value)?.toLocaleString("zh-CN") ?? "—";
const safeLink = (href: string | undefined, children: ReactNode) => {
  const url = safeEvidenceUrl(href);
  return url ? <a href={url} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4">{children}</a> : <>{children}</>;
};

export interface EvidenceZoneCardReaderProps {
  card: EvidenceZoneCard;
  onClose(): void;
  busy?: boolean;
  footerActions?: (state: { ready: boolean; busy: boolean; dirty: boolean }) => ReactNode;
  routeModeParams?: readonly string[];
}

/**
 * Component: EvidenceZoneCardReader; owner: H; rules: DS21, DS22.
 * Anatomy: bounded document, highlighted knowledge conclusion, references, discussion/review and compact persistent actions.
 * Variants: structured knowledge card and academic evidence.
 * States: independent detail and interaction reads, local retries, preserved drafts and guarded writes.
 * Hit area: shared control-height buttons and labelled fields.
 * Keyboard: FormDialog focus trap, one responsive outline that focuses its selected heading, native forms and draft-safe exits.
 * Long content: one scrolling reader with a persistent action footer; Markdown tables scroll locally.
 * Theme: document-title identity, 16px prose and section headings, quiet metadata and a neutral conclusion surface.
 * Responsive: wide dialog adds a sticky contents rail; narrow reader keeps one footer Menu and compact fixed action slots.
 * Verification: EvidenceZoneCardReader.test.tsx; live account mutation acceptance remains manual.
 */
export function EvidenceZoneCardReader(props: EvidenceZoneCardReaderProps) {
  return <CardReader key={`${props.card.kind}:${props.card.id}`} {...props} />;
}

function CardReader({ card, onClose, busy: externalBusy = false, footerActions, routeModeParams = DEFAULT_READER_MODES }: EvidenceZoneCardReaderProps) {
  const location = useLocation();
  const wide = useWide();
  const [detail, setDetail] = useState<ZoneRecord | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [detailNeedsLogin, setDetailNeedsLogin] = useState(false), [interactionsNeedLogin, setInteractionsNeedLogin] = useState(false);
  const [metrics, setMetrics] = useState<ZoneRecord>({}), [comments, setComments] = useState<ZoneRecord[]>([]), [review, setReview] = useState<ZoneRecord>({});
  const [interactionError, setInteractionError] = useState(""), [interactionsReady, setInteractionsReady] = useState(false);
  const [metricsReady, setMetricsReady] = useState(false), [reviewReady, setReviewReady] = useState(false);
  const [operation, setBusy] = useState(""), [commentText, setCommentText] = useState("");
  const busy = externalBusy ? "external" : operation;
  const [reply, setReply] = useState<{ comment: ZoneRecord; root: ZoneRecord } | null>(null);
  const [deleting, setDeleting] = useState<ZoneRecord | null>(null), [reviewOpen, setReviewOpen] = useState(false);
  const [expertOpen, setExpertOpen] = useState(false);
  const active = useRef(true), actionPending = useRef(false), readVersion = useRef(0), interactionVersion = useRef(0);
  const confirmedReview = useRef(false);
  const discussion = useRef<HTMLElement>(null), commentInput = useRef<HTMLTextAreaElement>(null);
  const reading = useRef<HTMLElement>(null);
  const routeGuard = useMemo(() => ({
    modeParams: ["cardId", "cardType", ...routeModeParams],
    onRouteDiscard: () => { setCommentText(""); setReply(null); },
  }), [routeModeParams]);
  const outline = useOutline(reading, { enabled: Boolean(detail), idPrefix: `external-evidence-${card.id}`, refresh: [detail], skip: "[data-prose]" });
  const selectSection = (id: string) => {
    outline.select(id);
    const heading = document.getElementById(id);
    if (heading && reading.current?.contains(heading)) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
  };
  const refreshInteractions = useCallback(async () => {
    const version = ++interactionVersion.current;
    const ops = card.kind === "academic" ? ["metrics", "comments", "review"] : ["metrics", "comments"];
    const results = await Promise.allSettled(ops.map(op => evidenceZoneRequest(op, { id: card.id })));
    if (!active.current || version !== interactionVersion.current) return;
    const failures: string[] = []; let needsLogin = false;
    results.forEach((result, index) => {
      if (result.status === "rejected") { failures.push(["互动数据", "讨论", "同行评议"][index]); needsLogin ||= evimedSearchFailure(result.reason).action === "login"; return; }
      if (index === 0) setMetrics(zoneRecord(result.value));
      if (index === 1) setComments(zoneRows(result.value));
      if (index === 2) setReview({ ...zoneRecord(result.value), ...(confirmedReview.current ? { isScore: 1 } : {}) });
    });
    setInteractionError(failures.length ? `${failures.join("、")}未能加载` : "");
    setInteractionsNeedLogin(needsLogin);
    setInteractionsReady(current => current || results[1]?.status === "fulfilled");
    setMetricsReady(results[0]?.status === "fulfilled");
    setReviewReady(results[2]?.status === "fulfilled");
  }, [card.id, card.kind]);
  const load = useCallback(async () => {
    const version = ++readVersion.current;
    setLoading(true); setError(""); setDetailNeedsLogin(false);
    try {
      const value = zoneRecord(await evidenceZoneRequest(`${card.kind}-detail`, { id: card.id }));
      if (!active.current || version !== readVersion.current) return;
      if (!Object.keys(value).length) throw new Error("该证据当前不可查看或已失效");
      setDetail(value); void refreshInteractions();
    } catch (cause) { if (active.current && version === readVersion.current) { setError(failedMessage(cause)); setDetailNeedsLogin(evimedSearchFailure(cause).action === "login"); } }
    finally { if (active.current && version === readVersion.current) setLoading(false); }
  }, [card.id, card.kind, refreshInteractions]);
  useEffect(() => {
    active.current = true; void load();
    return () => { active.current = false; };
  }, [load]);
  async function act(key: string, operation: string, payload: ZoneRecord, success?: (result: ZoneRecord) => void) {
    if (actionPending.current || externalBusy) return false;
    actionPending.current = true; setBusy(key);
    try {
      const result = zoneRecord(await evidenceZoneRequest(operation, payload));
      if (result.isSuccess != null && Number(result.isSuccess) !== 1) throw new Error(zoneText(result.msg) || "提交失败");
      if (!active.current) return false;
      success?.(result); await refreshInteractions(); return true;
    } catch (cause) {
      if (active.current) {
        toast.error(failedMessage(cause));
        if (evimedSearchFailure(cause).action === "login") { setInteractionsNeedLogin(true); setInteractionError("登录已失效"); setMetricsReady(false); setReviewReady(false); }
      }
      return false;
    }
    finally { actionPending.current = false; if (active.current) setBusy(""); }
  }
  const value = { ...card.raw, ...detail };
  const title = zoneText(value.title, value.cardName, value.name) || card.title;
  const reviewer = zoneText(value.reviewBy, value.reviewerName, value.reviewer, value.auditorName);
  const reviewerId = zoneText(value.reviewUserId);
  const date = zoneText(value.reviewTime, value.createTime, card.publishedAt);
  const metric = { ...value, ...metrics };
  function reaction(type: "0" | "2" | "4", row: ZoneRecord = metric, id = card.id) {
    const selected = type === "4" ? zoneFlag(row.isDisLike ?? row.isDislike) : zoneFlag(row.isLike);
    void act(`reaction:${type}:${id}`, selected ? "cancel-reaction" : "reaction", { dataId: id, type });
  }
  async function submitComment() {
    const content = commentText.trim(); if (!content) return;
    await act("comment", "create-comment", {
      evidenceId: card.id, content, type: reply ? 1 : 0,
      ...(reply ? { rootId: reply.root.rootId || reply.root.id, toUserId: reply.comment.userId, toUserName: zoneText(reply.comment.userName, reply.comment.createBy), toCommentId: reply.comment.id } : {}),
    }, () => { setCommentText(""); setReply(null); toast.success("讨论已发表"); });
  }
  const bodySections = card.kind === "knowledge" ? [
    ["coreConclusion", "核心结论"], ["guide", "指南与循证推荐"], ["clinicalPoint", "临床关键点"], ["practicalPoint", "实战要点"], ["dataSupport", "详细数据支持"],
  ] as const : [];
  const summary = zoneText(value.summary, value.abstract, value.aiSummary, value.markdown, value.content);
  const references = evidenceReferences(value);
  const attachments = zoneRows(value.files ?? value.relatedDataList ?? value.relatedData ?? value.attachments);
  const question = evidenceQuestion(value.guideQuestion);
  const loginAction = <Link className={buttonClasses({ variant: "secondary", size: "sm" })} to={`/login?reauth=evimed&next=${encodeURIComponent(`${location.pathname}${location.search}`)}`}>重新登录</Link>;
  const vote = async (selected: 0 | 1) => {
    await act("guide-vote", "guide-vote", { id: card.id, selected }, result => {
      const updated = zoneRecord(result.guideQuestion ?? result), counter = selected ? "support" : "oppose";
      const previousCount = zoneNumber(question[counter]);
      const nextCount = zoneNumber(updated[counter]) ?? (previousCount === null ? null : previousCount + 1);
      setDetail(current => ({ ...current, guideQuestion: { ...question, [counter]: nextCount, ...updated, isParticipate: 1, selected } }));
      toast.success("反馈已提交");
    });
  };
  return <>
    <FormDialog title={card.kind === "knowledge" ? "证据卡片" : "学术证据"} onClose={onClose} dirty={Boolean(commentText.trim())} busy={Boolean(busy)} routeGuard={routeGuard} bodyClassName="flex-1" className={cn("h-full", wide ? "!max-w-page" : "!max-w-read")}
      footer={<div className="space-y-3"><div data-evidence-reader-actions="" className={cn("grid gap-2 sm:flex sm:items-center", card.kind === "academic" ? "grid-cols-2" : "grid-cols-3")}>
        <ReaderMetricButton variant={zoneFlag(metric.isLike) ? "secondary" : "text"} icon={ThumbsUp} label={zoneFlag(metric.isLike) ? "已赞" : "赞同"} count={metric.likeCount} disabled={!detail || !metricsReady || Boolean(busy)} loading={busy === `reaction:0:${card.id}`} aria-pressed={zoneFlag(metric.isLike)} onClick={() => reaction("0")} />
        {card.kind === "academic" && <ReaderMetricButton variant="text" icon={ThumbsDown} label="不赞同" count={metric.dislikeCount} disabled={!detail || !metricsReady || Boolean(busy)} loading={busy === `reaction:4:${card.id}`} aria-pressed={zoneFlag(metric.isDisLike ?? metric.isDislike)} onClick={() => reaction("4")} />}
        <ReaderMetricButton variant="text" icon={MessageSquare} label="讨论" count={metric.commentCount} disabled={!detail} onClick={() => { discussion.current?.scrollIntoView({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); commentInput.current?.focus({ preventScroll: true }); }} />
        {!wide && <div data-outline="" className="min-w-0 sm:ml-auto"><Menu label="证据内容目录" items={outline.entries.map(entry => ({ label: entry.text, checked: outline.active === entry.id, onSelect: () => selectSection(entry.id) }))}><Button size="sm" variant="secondary" className="w-full min-w-0 px-2" disabled={!outline.entries.length}><ListTree size={16} aria-hidden="true" />目录</Button></Menu></div>}
      </div>{footerActions?.({ ready: Boolean(detail) && !loading && !error, busy: Boolean(busy), dirty: Boolean(commentText.trim()) })}</div>}>
      <div data-evidence-reader-layout="" className={cn("mx-auto grid max-w-measure-body grid-cols-[minmax(0,1fr)] gap-6 pb-4", wide && "max-w-none grid-cols-[minmax(0,40rem)_12rem] justify-center gap-8")}>
      <article ref={reading} aria-label="证据正文" className="min-w-0 [&_h2]:scroll-mt-4 [&_h3]:scroll-mt-4">
        <header className="border-b border-border pb-4">
          <h1 className="break-words text-doc-title font-semibold text-text [text-wrap:balance]">{title}</h1>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-text-3">
            {zoneText(value.creator, value.creatorName, value.createBy, card.source) && <span>{zoneText(value.creator, value.creatorName, value.createBy, card.source)}</span>}
            {formatDate(date) && <Tooltip content={formatDateTime(date)}><time dateTime={date}>{zoneText(value.reviewTime) ? "审核于 " : "发布于 "}{formatDate(date)}</time></Tooltip>}
            {reviewer && (reviewerId ? <Button size="sm" variant="text" onClick={() => setExpertOpen(true)}>审核专家 · {reviewer}</Button> : <span>审核专家 · {reviewer}</span>)}
          </div>
        </header>
        {loading && !detail && <ReaderBodySkeleton />}
        {error && <StateScreen icon={FileText} title={error} role="alert" className="min-h-48" action={detailNeedsLogin ? loginAction : <Button variant="secondary" onClick={() => void load()}>重新加载</Button>} />}
        {detail && <>
          {summary && <ReaderSection title={card.kind === "academic" ? "概要" : "摘要"}><ReaderProse>{summary}</ReaderProse></ReaderSection>}
          {bodySections.map(([key, label]) => {
            const content = evidenceBody(value[key]), charts = evidenceCharts(value[key]);
            const pointQuestion: ZoneRecord = key === "clinicalPoint" || key === "practicalPoint" ? evidenceQuestion(value[`${key}Question`]) : {};
            if (!content && !charts.length && !zoneText(pointQuestion.question)) return null;
            return <ReaderSection key={key} title={label} emphasis={key === "coreConclusion"}>
              {content && <ReaderProse>{content}</ReaderProse>}
              {charts.map((chart, index) => <EvidenceZoneDataChart key={index} value={chart} />)}
              {zoneText(pointQuestion.question) && <PointQuestion id={card.id} question={pointQuestion} />}
            </ReaderSection>;
          })}
          {zoneText(question.question) && <ReaderSection title="指南推荐反馈">
            <p className="mb-3 text-ui text-text">{zoneText(question.question)}</p>
            <div className="flex flex-wrap gap-2">{([1, 0] as const).map(selected => <Button key={selected} variant={zoneFlag(question.isParticipate) && Number(question.selected) === selected ? "primary" : "secondary"} disabled={zoneFlag(question.isParticipate) || Boolean(busy)} loading={busy === "guide-vote"} onClick={() => void vote(selected)}>{selected ? "支持" : "反对"} {countLabel(question[selected ? "support" : "oppose"])}</Button>)}</div>
            {evidenceCharts(question).map((chart, index) => <EvidenceZoneDataChart key={index} value={chart} />)}
          </ReaderSection>}
          {references.length > 0 && <ReaderSection title="参考资料" count={references.length}><List divided label="参考资料">{references.map((row, index) => <ReferenceRow key={index} row={row} index={index + 1} />)}</List></ReaderSection>}
          {attachments.length > 0 && <ReaderSection title="相关资料" count={attachments.length}><List divided label="相关资料">{attachments.map((row, index) => <ReferenceRow key={index} row={row} index={index + 1} />)}</List></ReaderSection>}
          <div className="mt-5 flex min-h-control items-center gap-3 text-ui text-error" role={interactionError ? "alert" : undefined}>{interactionError && <>{interactionsNeedLogin ? "登录已失效，请重新登录后继续互动。" : interactionError}{interactionsNeedLogin ? loginAction : <Button size="sm" variant="text" onClick={() => void refreshInteractions()}>重试</Button>}</>}</div>
          {card.kind === "academic" && <ReaderSection title="同行评议" toolbar={<Button size="sm" variant="secondary" disabled={!reviewReady || zoneFlag(review.isScore)} onClick={() => setReviewOpen(true)}>{zoneFlag(review.isScore) ? "已参与评议" : "参与评议"}</Button>}>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">{scoreFields.map(([key, label]) => <div key={key} className="flex items-baseline gap-2 text-ui"><dt className="text-text-2">{label}</dt><dd className="tabular-nums text-text">{countLabel(review[key])} / 5</dd></div>)}</dl>
          </ReaderSection>}
          <section ref={discussion} className="mt-6 scroll-mt-4 border-t border-border pt-6" aria-label="讨论">
            <ReaderSection title="讨论">
              {!interactionsReady ? <div role="status" className="min-h-20 text-ui text-text-2">{interactionError ? "讨论暂时无法加载" : "正在加载讨论"}</div> : comments.length === 0 ? <StateScreen icon={MessageSquare} title="还没有讨论" className="min-h-24" /> : <List divided>{comments.map((comment, index) => <CommentRow key={zoneText(comment.id) || index} comment={comment} root={comment} busy={busy || interactionError} onReply={(row, root) => { setReply({ comment: row, root }); commentInput.current?.focus(); }} onLike={row => reaction("2", row, zoneText(row.id))} onDelete={setDeleting} />)}</List>}
              <form className="mt-5" onSubmit={event => { event.preventDefault(); void submitComment(); }}>
                <div className="mb-2 flex min-h-control items-center justify-between gap-2 text-ui text-text-2"><span>{reply ? `回复 ${zoneText(reply.comment.userName, reply.comment.createBy) || "用户"}` : "发表讨论"}</span>{reply && <Button size="sm" variant="text" onClick={() => setReply(null)}>取消回复</Button>}</div>
                <Textarea ref={commentInput} aria-label="讨论内容" rows={3} maxLength={2000} value={commentText} disabled={Boolean(busy)} onChange={event => setCommentText(event.target.value)} />
                <div className="mt-3 flex items-center justify-between gap-3"><span className="text-caption tabular-nums text-text-3">{commentText.length} / 2000</span><Button type="submit" disabled={!commentText.trim() || Boolean(busy) || interactionsNeedLogin} loading={busy === "comment"}>发表讨论</Button></div>
              </form>
            </ReaderSection>
          </section>
        </>}
      </article>
      {wide && <aside aria-label="阅读导航" className="sticky top-0 min-w-0 self-start border-l border-border pl-5">
        <p className="mb-3 flex items-center gap-2 text-caption text-text-3"><ListTree size={16} aria-hidden="true" />内容目录</p>
        {loading && !detail ? <div aria-hidden="true" className="space-y-3 motion-safe:animate-pulse">{["w-3/4", "w-full", "w-2/3", "w-3/4", "w-1/2"].map((width, index) => <span key={index} className={cn("block h-3 rounded bg-surface-2", width)} />)}</div>
          : <Outline entries={outline.entries} active={outline.active} onSelect={selectSection} layout="inline" label="证据内容目录" />}
      </aside>}
      </div>
    </FormDialog>
    {deleting && <ConfirmDialog title="删除这条讨论？" subject={zoneText(deleting.content)} consequences="删除后无法恢复。" recovery="取消可保留讨论。" confirmLabel="删除" busy={busy === "delete-comment"} onCancel={() => setDeleting(null)} onConfirm={() => void act("delete-comment", "delete-comment", { id: deleting.id }, () => { setDeleting(null); toast.success("讨论已删除"); })} />}
    {reviewOpen && <ReviewDialog id={card.id} onClose={() => setReviewOpen(false)} onSaved={() => { confirmedReview.current = true; setReviewOpen(false); setReview(current => ({ ...current, isScore: 1 })); void refreshInteractions(); }} />}
    {expertOpen && <ExpertProfile id={reviewerId} name={reviewer} onClose={() => setExpertOpen(false)} />}
  </>;
}

/** Count changes stay inside their reserved slot; the complete value remains in the control's name and truncation tooltip. */
function ReaderMetricButton({ label, count, icon: Icon, ...props }: ButtonProps & { label: string; count: unknown; icon: LucideIcon }) {
  const value = countLabel(count);
  return <Tooltip content={`${label} ${value}`} kind="label" whenTruncated><Button size="sm" {...props} className="min-w-0 px-1 sm:px-2" aria-label={`${label} ${value}`}>
    <Icon size={16} className="hidden shrink-0 sm:block" aria-hidden="true" /><span>{label}</span><span className="w-8 shrink-0 truncate text-right tabular-nums">{value}</span>
  </Button></Tooltip>;
}

function ReaderSection({ emphasis = false, className, ...props }: ComponentProps<typeof Section> & { emphasis?: boolean }) {
  return <Section {...props} compact headingClassName="text-body text-text" className={cn(emphasis && "rounded-card bg-surface-2 p-4 sm:p-5", className)} />;
}

function ReaderProse({ children }: { children: string }) {
  return <MarkdownViewer variant="document" renderLink={safeLink}
    className="[&_h1]:font-sans [&_h1]:text-body [&_h2]:text-body [&_h3]:text-ui [&_h4]:text-ui">{children}</MarkdownViewer>;
}

function ReaderBodySkeleton() {
  return <div role="status" aria-label="正在加载证据" className="mt-6">
    <div aria-hidden="true" className="motion-safe:animate-pulse">
      {[0, 1, 2].map(section => <ReaderSection key={section} title="正在加载章节"
        className="[&_h2]:relative [&_h2]:w-24 [&_h2]:text-transparent [&_h2]:before:absolute [&_h2]:before:inset-y-1 [&_h2]:before:left-0 [&_h2]:before:w-full [&_h2]:before:rounded [&_h2]:before:bg-surface-3 [&_h2]:before:content-['']">
        <div className="space-y-3">{["w-full", "w-full", "w-3/4"].map((width, index) => <div key={index} className={cn("h-4 rounded bg-surface-2", width)} />)}</div>
      </ReaderSection>)}
    </div>
  </div>;
}

function ExpertProfile({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const [profile, setProfile] = useState<ZoneRecord | null>(null), [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    evidenceZoneRequest("expert", { id }, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      const value = zoneRecord(result);
      if (!Object.keys(value).length) { setError("暂时没有专家资料"); return; }
      setProfile(value);
    }).catch(cause => { if (!controller.signal.aborted) setError(failedMessage(cause)); });
    return () => controller.abort();
  }, [id, attempt]);
  const picture = safeEvidenceUrl(profile?.picture);
  return <FormDialog title="审核专家" onClose={onClose}>
    {error ? <StateScreen icon={FileText} title={error} role="alert" className="min-h-48" action={<Button variant="secondary" onClick={() => { setError(""); setAttempt(value => value + 1); }}>重新加载</Button>} /> : !profile ? <div role="status" className="min-h-48 text-ui text-text-2">正在加载专家资料</div> : <div>
      <div className="flex items-center gap-4">{picture && <img src={picture} alt="" className="h-16 w-16 rounded-full object-cover" />}<h3 className="text-section font-semibold">{zoneText(profile.name) || name}</h3></div>
      {zoneText(profile.jobTitle) && <Section title="职称" compact><p className="text-ui">{zoneText(profile.jobTitle)}</p></Section>}
      {zoneText(profile.businessScope) && <Section title="专业领域" compact><MarkdownViewer variant="document" renderLink={safeLink}>{zoneText(profile.businessScope)}</MarkdownViewer></Section>}
      {zoneText(profile.description) && <Section title="专家简介" compact><MarkdownViewer variant="document" renderLink={safeLink}>{zoneText(profile.description)}</MarkdownViewer></Section>}
    </div>}
  </FormDialog>;
}

function ReferenceRow({ row, index }: { row: ZoneRecord; index: number }) {
  const title = zoneText(row.title, row.name, row.documentTitle, row.articleTitle, row.literatureTitle, row.genericNames, row.genericName, row.publicTitle, row.scientificTitle, row.pdfName, row.fileName, row.reference) || `资料 ${index}`;
  const category = zoneText(row.searchCategory), detailRef = zoneText(row.detailRef);
  const href = ["literature", "guidelines", "drugs", "trials"].includes(category) && detailRef
    ? `/app/search/${category}?detail=${encodeURIComponent(detailRef)}`
    : safeEvidenceUrl(row.url ?? row.fileUrl ?? row.downloadUrl ?? row.pdfUrl);
  const authors = row.author ?? row.authors;
  const metadata = [...new Set([
    Array.isArray(authors) ? authors.map(author => zoneText(author)).filter(Boolean).join("、") : zoneText(authors),
    zoneText(row.journal), zoneText(row.year, row.fbdate), zoneText(row.zdz, row.zdzType), zoneText(row.enterpriseName), zoneText(row.registerNo, row.register_no),
  ].filter(Boolean))];
  return <li className="flex gap-3 py-3 text-ui first:pt-0 last:pb-0"><span className="w-6 shrink-0 text-caption tabular-nums text-text-3">{index}.</span><div className="min-w-0 break-words">{href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4">{title}</a> : <span>{title}</span>}{metadata.length > 0 && <p className="mt-1 text-caption text-text-2">{metadata.join(" · ")}</p>}</div></li>;
}

function CommentRow({ comment, root, busy, onReply, onLike, onDelete, nested = false }: { comment: ZoneRecord; root: ZoneRecord; busy: string; onReply: (comment: ZoneRecord, root: ZoneRecord) => void; onLike: (comment: ZoneRecord) => void; onDelete: (comment: ZoneRecord) => void; nested?: boolean }) {
  const own = zoneFlag(comment.canDelete) || zoneFlag(comment.isMine) || zoneFlag(comment.isSelf);
  const date = zoneText(comment.createTime, comment.createdAt);
  return <li className="py-4">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption"><span className="text-text">{zoneText(comment.userName, comment.createBy) || "用户"}</span>{formatDate(date) && <time dateTime={date} className="text-text-3">{formatDate(date)}{/[T ]\d{2}:\d{2}/.test(date) ? ` ${formatClock(date)}` : ""}</time>}{zoneText(comment.toUserName) && <span className="text-text-2">回复 {zoneText(comment.toUserName)}</span>}</div>
    <p className="my-2 whitespace-pre-wrap break-words text-ui text-text">{zoneText(comment.content, comment.text)}</p>
    <div className="flex items-center gap-2">{comment.id != null && <><Button size="sm" variant="text" disabled={Boolean(busy)} onClick={() => onReply(comment, root)}>回复</Button><Button size="sm" variant="text" disabled={Boolean(busy)} aria-pressed={zoneFlag(comment.isLike)} onClick={() => onLike(comment)}><ThumbsUp size={16} />{countLabel(comment.likeCount)}</Button>{own && <Button size="sm" variant="text" destructive disabled={Boolean(busy)} onClick={() => onDelete(comment)}>删除</Button>}</>}</div>
    {!nested && evidenceReplies(comment).length > 0 && <ol className="mt-3 border-l border-border pl-4">{evidenceReplies(comment).map((row, index) => <CommentRow key={zoneText(row.id) || index} comment={row} root={comment} busy={busy} onReply={onReply} onLike={onLike} onDelete={onDelete} nested />)}</ol>}
  </li>;
}

function PointQuestion({ id, question }: { id: string; question: ZoneRecord }) {
  const questionId = useId();
  const [selected, setSelected] = useState<number[]>([]), [submitted, setSubmitted] = useState(false), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const pending = useRef(false), options = zoneRows(question.options), participated = submitted || zoneFlag(question.isParticipate);
  const single = zoneText(question.type).toLowerCase() === "single choice";
  const hasCounts = options.some(option => zoneNumber(option.num) !== null);
  const Control = single ? Radio : Checkbox;
  const status = busy ? "正在提交" : participated ? "反馈已记录" : failed ? "提交失败，请重试"
    : selected.length ? `已选择 ${selected.length} 项` : options.length ? single ? "请选择 1 项" : "请选择选项" : "暂无可选项";
  async function submit() {
    if (pending.current || !selected.length || participated) return;
    pending.current = true; setBusy(true); setFailed(false);
    try {
      const result = zoneRecord(await evidenceZoneRequest("point-question", { id, question: zoneText(question.question), answers: selected.map(index => zoneText(options[index]?.option_text, options[index]?.text)) }));
      if (result.isSuccess != null && Number(result.isSuccess) !== 1) throw new Error(zoneText(result.msg) || "提交失败");
      setSubmitted(true); toast.success("反馈已提交");
    } catch (cause) { setFailed(true); toast.error(failedMessage(cause)); }
    finally { pending.current = false; setBusy(false); }
  }
  return <fieldset data-evidence-feedback="" aria-describedby={`${questionId}-mode`} className="mt-5 min-w-0 rounded-card border border-border p-4 sm:p-5">
    <legend className="sr-only">{zoneText(question.question)}</legend>
    <div className="mb-3 flex items-start justify-between gap-3">
      <p aria-hidden="true" className="min-w-0 break-words text-ui font-semibold text-text">{zoneText(question.question)}</p>
      <span id={`${questionId}-mode`} className="shrink-0 text-caption text-text-3">{single ? "单选" : "多选"}</span>
    </div>
    <div className="space-y-2">{options.map((option, index) => {
      const label = zoneText(option.option_text, option.text), checked = selected.includes(index) || (participated && zoneFlag(option.isSelected));
      return <div key={zoneText(option.id) || index} className={cn(
        "rounded px-3 motion-safe:transition-colors motion-safe:duration-fast [&_input]:mt-1 [&_input]:shrink-0 [&_label]:items-start [&_label]:py-2.5",
        checked ? "bg-accent-soft" : "bg-surface-2", participated || busy ? "[&_label]:cursor-default" : "hover:bg-accent-soft",
      )}><Control name={questionId} value={String(index)} label={<span className="flex min-w-0 flex-1 items-start justify-between gap-3">
        <span className="min-w-0 flex-1 break-words">{label}</span>
        {hasCounts && <span className="w-10 shrink-0 text-right text-caption tabular-nums text-text-3">{participated && !submitted && zoneNumber(option.num) !== null ? countLabel(option.num) : ""}</span>}
      </span>} checked={checked} disabled={participated || busy} onChange={event => {
        setFailed(false);
        setSelected(values => event.target.checked ? single ? [index] : [...values, index] : values.filter(value => value !== index));
      }} /></div>;
    })}</div>
    <div className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-t border-border pt-3">
      <p role={failed ? "alert" : "status"} className={cn("flex min-h-10 min-w-0 items-center text-caption", failed ? "text-error" : "text-text-2")}>{status}</p>
      <Button className="w-28" variant={participated ? "secondary" : "primary"} disabled={participated || !selected.length} loading={busy} onClick={() => void submit()}>{participated ? "已参与反馈" : "提交反馈"}</Button>
    </div>
  </fieldset>;
}

function ReviewDialog({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const pending = useRef(false);
  async function submit() {
    if (pending.current) return;
    const scores = scoreFields.map(([key]) => Number(draft[key]));
    if (scores.some(score => !Number.isFinite(score) || score < .5 || score > 5 || !Number.isInteger(score * 2)) || reviewFields.slice(0, 3).some(([key]) => !draft[key]?.trim())) { setError("请完成 0.5–5 分的全部评分，并填写前三项评议内容。"); return; }
    pending.current = true; setBusy(true); setError("");
    try {
      await evidenceZoneRequest("submit-review", { evidenceId: id, ...Object.fromEntries(scoreFields.map(([key]) => [key, Number(draft[key])])), ...Object.fromEntries(reviewFields.map(([key]) => [key, draft[key]?.trim() || ""])) });
      toast.success("同行评议已发表"); onSaved();
    } catch (cause) { setError(failedMessage(cause)); }
    finally { pending.current = false; setBusy(false); }
  }
  return <FormDialog title="参与同行评议" onClose={onClose} dirty={Object.values(draft).some(Boolean)} busy={busy} footer={<div className="flex justify-end"><Button loading={busy} onClick={() => void submit()}>发表评议</Button></div>}>
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">{scoreFields.map(([key, label]) => <Input key={key} label={`${label}（0.5–5 分）`} type="number" min={.5} max={5} step={.5} value={draft[key] || ""} onChange={event => setDraft(current => ({ ...current, [key]: event.target.value }))} />)}</div>
    <div className="mt-5 space-y-4">{reviewFields.map(([key, label], index) => <Textarea key={key} label={label} required={index < 3} rows={3} maxLength={2000} value={draft[key] || ""} onChange={event => setDraft(current => ({ ...current, [key]: event.target.value }))} />)}</div>
    <div role={error ? "alert" : undefined} className="mt-3 min-h-control text-ui text-error">{error}</div>
  </FormDialog>;
}
