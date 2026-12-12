import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { X } from "lucide-react";
import { FormDialog } from "@/components/ui/FormDialog";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { IconButton } from "@/components/ui/IconButton";
import { Input, Select, Textarea } from "@/components/ui/Input";
import { EmptyState } from "@/components/cards/EmptyState";
import { EvidenceZoneError, EvidenceZoneSkeleton } from "./EvidenceZoneStates";
import { useEvidenceZoneData } from "./useEvidenceZoneData";
import { evidenceZoneRequest, normalizePublishedEvidence, normalizeEvidenceZones, zoneRecord, zoneRows, zoneText, type EvidenceZoneCard, type ZoneRecord } from "@/lib/evimedEvidenceZoneClient";
import { webErrorMessage } from "@/lib/apiClient";
import { sessionGeneration } from "@/lib/sessionLifecycle";
import { toast } from "@/lib/toast";

const IDENTITIES = [{ value: 3, label: "医务工作者" }, { value: 4, label: "医学生" }, { value: 0, label: "其他角色" }, { value: 2, label: "医药企业" }, { value: 1, label: "专家团队" }];
const ROLE_FIELDS: Record<number, { key: string; label: string; required?: boolean }[]> = {
  0: [{ key: "unit", label: "机构名称", required: true }, { key: "dept", label: "部门" }],
  1: [{ key: "institution", label: "所属医疗机构", required: true }, { key: "jobTitle", label: "职称", required: true }, { key: "teamField", label: "专业擅长", required: true }, { key: "teamHonor", label: "所获荣誉" }],
  2: [], 3: [{ key: "institution", label: "所属医疗机构", required: true }, { key: "jobTitle", label: "职称", required: true }, { key: "office", label: "科室" }],
  4: [{ key: "school", label: "学校", required: true }, { key: "major", label: "专业", required: true }],
};
const JOB_TITLES = ["未定级（含研究生在读）", "初级职称", "中级职称", "副高级职称", "高级职称"];
type ZoneImage = { name: string; type: "image/png" | "image/jpeg"; base64: string };

/**
 * Anatomy: shared bounded dialog with stable identity selector, scrollable fields and footer action.
 * Variants: five upstream identities; controlled-access companies add exempt users.
 * States: permission admitted by opener; validation, moderation, generation and guarded creation.
 * Hit area: shared form inputs and Buttons; hidden file input has a labelled trigger.
 * Keyboard: native form submission and focus-trapped dialog; invalid first field receives focus.
 * Long content: descriptions capped at 500 characters; only dialog body scrolls.
 * Theme: existing input, surface and error tokens.
 * Responsive: two field columns become one; dialog remains within viewport.
 * Verification: form validation and request contracts covered by tests; no live account creation performed.
 */
export function EvidenceZoneCreateDialog({ onClose, onCreated }: { onClose(): void; onCreated(id: string): void }) {
  const formId = useId(), imageInput = useRef<HTMLInputElement>(null), descriptionRef = useRef<HTMLTextAreaElement>(null);
  const [type, setType] = useState(3), [fields, setFields] = useState<Record<string, string>>({ title: "", describe: "" });
  const [isPub, setIsPub] = useState(0), [publishAuth, setPublishAuth] = useState(0), [cardCorrelation, setCardCorrelation] = useState(0);
  const [image, setImage] = useState<ZoneImage | null>(null), [users, setUsers] = useState<ZoneRecord[]>([]);
  const [userDraft, setUserDraft] = useState(""), [userResults, setUserResults] = useState<ZoneRecord[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null), [error, setError] = useState(""), [attempted, setAttempted] = useState(false);
  const lock = useRef(false), controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const run = async (name: string, action: (signal: AbortSignal) => Promise<void>) => {
    if (lock.current) return;
    const generation = sessionGeneration();
    lock.current = true; setBusy(name); setError(""); controller.current = new AbortController();
    try { await action(controller.current.signal); }
    catch (cause) { if (!controller.current.signal.aborted && generation === sessionGeneration()) setError(webErrorMessage(cause, { fallback: "操作未完成，请检查后重试。" })); }
    finally { lock.current = false; if (!controller.current.signal.aborted && generation === sessionGeneration()) setBusy(null); }
  };
  const field = (key: string, value: string) => setFields(previous => ({ ...previous, [key]: value }));
  const errors: Record<string, string> = {};
  if (!image) errors.image = "请上传专区头像";
  if (!/^[\u4e00-\u9fa5a-zA-Z0-9_]{1,32}$/.test((fields.title ?? "").trim())) errors.title = "名称限 1–32 字，仅支持中文、字母、数字和下划线";
  if (!(fields.describe ?? "").trim() || (fields.describe?.length ?? 0) > 500) errors.describe = "请填写 1–500 字的专区描述";
  for (const item of ROLE_FIELDS[type]) if (item.required && !fields[item.key]?.trim()) errors[item.key] = `请填写${item.label}`;
  const imageSelected = (file?: File) => {
    if (!file || lock.current) return;
    if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 5 * 1024 * 1024 || file.size === 0) { setError("请选择不超过 5 MB 的 JPG 或 PNG 图片。"); return; }
    void run("image", async signal => {
      const bytes = new Uint8Array(await file.arrayBuffer()); signal.throwIfAborted();
      let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
      const next: ZoneImage = { name: file.name, type: file.type as ZoneImage["type"], base64: btoa(binary) };
      const moderation = await evidenceZoneRequest("image-moderation", { image: next }, signal);
      if (zoneRecord(moderation).msg !== "合规") throw new Error("图片未通过审核，请更换头像。");
      setImage(next);
    });
  };
  const submit = () => {
    if (lock.current) return;
    setAttempted(true);
    const firstError = Object.keys(errors)[0];
    if (firstError) { document.getElementById(`${formId}-${firstError}`)?.focus(); setError(errors[firstError]); return; }
    void run("create", async signal => {
      const body: ZoneRecord = { ...fields, type, image, isPub: type === 2 ? isPub : 0, publishAuth, cardCorrelation,
        users: type === 2 && isPub === 1 ? [...new Set(users.map(user => zoneText(user.phonenumber)))].join(";") : "" };
      for (const roleFields of Object.values(ROLE_FIELDS)) for (const item of roleFields) if (!ROLE_FIELDS[type].some(active => active.key === item.key)) body[item.key] = "";
      const created = await evidenceZoneRequest("create", body, signal);
      toast.success("专区创建成功"); onCreated(zoneText(zoneRecord(created).id, typeof created === "string" || typeof created === "number" ? created : ""));
    });
  };
  const generate = () => void run("description", async signal => {
    const original = fields.describe, title = fields.title;
    const content = await evidenceZoneRequest("generate-description", { input: title }, signal);
    const text = zoneText(content, zoneRecord(content).describe, zoneRecord(content).description);
    if (!text) throw new Error("暂未生成描述，请手动填写或重试。");
    setFields(previous => previous.title === title && previous.describe === original ? { ...previous, describe: text.slice(0, 500) } : previous);
    descriptionRef.current?.focus();
  });
  return <FormDialog title="创建专区" onClose={onClose} busy={busy !== null} dirty={Boolean(fields.title || fields.describe || image)} className="h-full max-w-page"
    footer={<div className="flex justify-end"><Button type="submit" form={formId} loading={busy === "create"} disabled={busy !== null && busy !== "create"}>创建专区</Button></div>}>
    <form id={formId} noValidate onSubmit={event => { event.preventDefault(); submit(); }} className="space-y-5">
      <Select label="创建身份" value={type} onChange={event => setType(Number(event.target.value))} disabled={busy !== null}>{IDENTITIES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</Select>
      <div className="flex items-center gap-4">
        {image && <img src={`data:${image.type};base64,${image.base64}`} alt="专区头像预览" className="h-16 w-16 rounded-card object-cover" />}
        <div className="space-y-2"><Button id={`${formId}-image`} variant="secondary" loading={busy === "image"} disabled={busy !== null} onClick={() => imageInput.current?.click()}>{image ? "更换头像" : "上传专区头像"}</Button>
          <p className="text-caption text-text-3">JPG、PNG 图片，最大 5 MB</p></div>
        <input ref={imageInput} type="file" accept="image/png,image/jpeg" aria-label="选择专区头像" className="sr-only" tabIndex={-1} onChange={event => { imageSelected(event.target.files?.[0]); event.target.value = ""; }} />
      </div>
      <Input id={`${formId}-title`} label="专区名称" required value={fields.title} maxLength={32} error={attempted ? errors.title : undefined} disabled={busy !== null} onChange={event => field("title", event.target.value)} />
      <div className="space-y-2"><Textarea ref={descriptionRef} id={`${formId}-describe`} label="专区描述" required rows={3} maxLength={500} value={fields.describe} disabled={busy === "create"} error={attempted ? errors.describe : undefined} onChange={event => field("describe", event.target.value)} />
        <div className="flex items-center justify-between"><span className="text-caption text-text-3">{fields.describe?.length ?? 0}/500</span><Button variant="text" size="sm" loading={busy === "description"} disabled={!fields.title?.trim() || busy !== null} onClick={generate}>AI 帮我写</Button></div></div>
      <div className="grid gap-4 sm:grid-cols-2">{ROLE_FIELDS[type].map(item => item.key === "jobTitle" ? <Select key={item.key} id={`${formId}-${item.key}`} label={item.label} required={item.required} value={fields[item.key] ?? ""} disabled={busy !== null} error={attempted ? errors[item.key] : undefined} onChange={event => field(item.key, event.target.value)}><option value="">请选择职称</option>{JOB_TITLES.map(title => <option key={title}>{title}</option>)}</Select>
        : item.key === "teamField" || item.key === "teamHonor" ? <div key={item.key} className="sm:col-span-2"><Textarea id={`${formId}-${item.key}`} label={item.label} required={item.required} value={fields[item.key] ?? ""} rows={3} maxLength={500} disabled={busy !== null} error={attempted ? errors[item.key] : undefined} onChange={event => field(item.key, event.target.value)} /></div> : <Input key={item.key} id={`${formId}-${item.key}`} label={item.label} required={item.required} value={fields[item.key] ?? ""} maxLength={500} disabled={busy !== null} error={attempted ? errors[item.key] : undefined} onChange={event => field(item.key, event.target.value)} />)}</div>
      {type === 2 && <Select label="访问权限" value={isPub} disabled={busy !== null} onChange={event => setIsPub(Number(event.target.value))}><option value={0}>公开</option><option value={1}>需审核</option></Select>}
      {type === 2 && isPub === 1 && <section className="space-y-3" aria-label="免认证用户">
        <div className="flex items-end gap-2"><div className="min-w-0 flex-1"><Input label="免认证用户" placeholder="输入手机号或昵称" value={userDraft} onChange={event => { setUserDraft(event.target.value); setUserResults(null); }} /></div><Button variant="secondary" loading={busy === "users"} disabled={!userDraft.trim() || busy !== null} onClick={() => void run("users", async signal => setUserResults(zoneRows(await evidenceZoneRequest("users", { param: userDraft.trim() }, signal))))}>查询</Button></div>
        {userResults?.length === 0 && <p role="status" className="text-ui text-text-2">未找到用户，请尝试其他昵称或手机号。</p>}
        {userResults?.map(user => <div className="flex items-center justify-between gap-2" key={zoneText(user.phonenumber)}><span className="text-ui">{userLabel(user)}</span><Button variant="text" size="sm" disabled={users.some(item => item.phonenumber === user.phonenumber)} onClick={() => setUsers(previous => [...previous, user])}>添加</Button></div>)}
        {users.map(user => <div className="flex items-center justify-between gap-2" key={zoneText(user.phonenumber)}><span className="text-ui">{userLabel(user)}</span><IconButton label={`移除${userLabel(user)}`} icon={X} onClick={() => setUsers(previous => previous.filter(item => item.phonenumber !== user.phonenumber))} /></div>)}
      </section>}
      <Select label="其他用户发布证据" value={publishAuth} disabled={busy !== null} onChange={event => setPublishAuth(Number(event.target.value))}><option value={0}>允许发布</option><option value={1}>不允许发布</option></Select>
      <Select label="平台关联相关科普文章" value={cardCorrelation} disabled={busy !== null} onChange={event => setCardCorrelation(Number(event.target.value))}><option value={0}>允许关联</option><option value={1}>不允许关联</option></Select>
      <div className="min-h-5 text-ui text-error" role="alert">{error}</div>
    </form>
  </FormDialog>;
}
function userLabel(user: ZoneRecord) { const phone = zoneText(user.phonenumber); return zoneText(user.userName, user.nickName, user.name) || (phone ? phone.replace(/^(\d{3})\d+(\d{4})$/, "$1****$2") : "用户"); }

/**
 * Anatomy: feedback textarea with fixed footer and reserved result slot.
 * Variants: one zone at a time.
 * States: edit, submitting and retryable failure with preserved draft.
 * Hit area: shared textarea and submit Button.
 * Keyboard: shared dialog focus trap and native form.
 * Long content: bounded textarea and scrollable dialog body.
 * Theme: semantic form/error roles.
 * Responsive: dialog is viewport bounded.
 * Verification: API contract and dialog interaction tests; no real feedback sent.
 */
export function EvidenceZoneFeedbackDialog({ id, onClose }: { id: string; onClose(): void }) {
  const formId = useId(), [draft, setDraft] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), lock = useRef(false);
  const controller = useRef<AbortController | null>(null); useEffect(() => () => controller.current?.abort(), []);
  const submit = async () => {
    if (lock.current) return;
    if (!draft.trim()) { setError("请填写需要反馈的问题。"); return; }
    const generation = sessionGeneration(); lock.current = true; setBusy(true); setError(""); controller.current = new AbortController();
    try { await evidenceZoneRequest("feedback", { topicId: id, feedbackInfo: draft.trim() }, controller.current.signal); toast.success("反馈已提交", { sessionGeneration: generation }); onClose(); }
    catch (cause) { if (!controller.current.signal.aborted && generation === sessionGeneration()) setError(webErrorMessage(cause, { fallback: "反馈未能提交，请重试。" })); }
    finally { lock.current = false; if (!controller.current.signal.aborted && generation === sessionGeneration()) setBusy(false); }
  };
  return <FormDialog title="专区反馈" onClose={onClose} busy={busy} dirty={Boolean(draft)} footer={<div className="flex justify-end"><Button form={formId} type="submit" loading={busy}>提交反馈</Button></div>}>
    <form id={formId} onSubmit={event => { event.preventDefault(); void submit(); }} className="space-y-3"><Textarea label="反馈内容" value={draft} onChange={event => setDraft(event.target.value)} rows={5} maxLength={200} hint="最多 200 字" disabled={busy} /><div role="alert" className="min-h-5 text-ui text-error">{error}</div></form>
  </FormDialog>;
}

/**
 * Anatomy: follower search and person drill-in in one focus-trapped dialog.
 * Variants: follower list, person's published evidence and common followed zones.
 * States: people-row or title-row loading, empty, retained-content refresh error, populated list.
 * Hit area: shared Buttons and native zone links.
 * Keyboard: search Enter, native controls, focus restored by dialog.
 * Long content: names and zone titles wrap; body scrolls independently.
 * Theme: semantic surfaces and text.
 * Responsive: single column at every width.
 * Verification: read-only endpoint contracts; browser verification owned by integration.
 */
export function EvidenceZoneFollowersDialog({ id, onClose, onCard }: { id: string; onClose(): void; onCard(card: EvidenceZoneCard): void }) {
  const [draft, setDraft] = useState(""), [query, setQuery] = useState(""), [person, setPerson] = useState<ZoneRecord | null>(null);
  const followers = useEvidenceZoneData(`${id}:${query}`, signal => evidenceZoneRequest("followers", { id, input: query }, signal).then(value => zoneRows(value).filter(row => row.userId != null || row.id != null)));
  return <FormDialog title={person ? userLabel(person) : "专区关注者"} onClose={onClose} className="max-w-page">
    {person ? <PersonContent person={person} onBack={() => setPerson(null)} onCard={onCard} onClose={onClose} /> : <>
      <form className="mb-4 flex items-center gap-2" onSubmit={event => { event.preventDefault(); setQuery(draft.trim()); }}><Input aria-label="搜索关注者" placeholder="搜索关注者" value={draft} onChange={event => setDraft(event.target.value)} /><Button variant="secondary" type="submit">搜索</Button></form>
      {Boolean(followers.error) && <EvidenceZoneError error={followers.error} retry={followers.reload} retained={!!followers.data} />}
      {followers.loading && !followers.data ? <EvidenceZoneSkeleton variant="people" /> : followers.data?.length === 0 ? <EmptyState title="没有找到关注者" reason={query ? "尝试其他姓名或清除搜索条件。" : "暂时没有可查看的关注者。"} /> : <div className="divide-y divide-border">{followers.data?.map((person, index) => <div key={zoneText(person.userId, person.id) || index} className="flex items-center justify-between gap-3 py-3"><div className="min-w-0"><span className="text-ui font-semibold">{userLabel(person)}</span>{zoneText(person.institution, person.hospital) && <p className="text-caption text-text-3">{zoneText(person.institution, person.hospital)}</p>}</div><Button variant="text" size="sm" onClick={() => setPerson(person)}>查看主页</Button></div>)}</div>}
    </>}
  </FormDialog>;
}
function PersonContent({ person, onBack, onCard, onClose }: { person: ZoneRecord; onBack(): void; onCard(card: EvidenceZoneCard): void; onClose(): void }) {
  const userId = zoneText(person.userId, person.id);
  const [view, setView] = useState("published");
  const published = useEvidenceZoneData(`published:${userId}`, signal => evidenceZoneRequest("published", { userId }, signal).then(normalizePublishedEvidence));
  const common = useEvidenceZoneData(`common:${userId}`, signal => evidenceZoneRequest("common-following", { userId }, signal).then(normalizeEvidenceZones));
  return <div className="space-y-5"><Button variant="text" onClick={onBack}>关注者列表</Button><Tabs label="用户主页" items={[{ value: "published", label: "发布的证据" }, { value: "common", label: "共同关注" }]} value={view} onChange={setView} />
    <section hidden={view !== "published"} aria-label="发布的证据">{Boolean(published.error) && <EvidenceZoneError error={published.error} retry={published.reload} retained={!!published.data} />}{published.loading && !published.data ? <EvidenceZoneSkeleton variant="rows" /> : published.data?.length === 0 ? <EmptyState title="暂无发布的证据" reason="此用户没有可查看的公开证据。" /> : <div className="divide-y divide-border">{published.data?.map(card => <div key={card.id} className="py-3"><Button variant="text" className="h-auto whitespace-normal text-left" onClick={() => onCard(card)}>{card.title}</Button></div>)}</div>}</section>
    <section hidden={view !== "common"} aria-label="共同关注">{Boolean(common.error) && <EvidenceZoneError error={common.error} retry={common.reload} retained={!!common.data} />}{common.loading && !common.data ? <EvidenceZoneSkeleton variant="rows" /> : common.data?.length === 0 ? <EmptyState title="暂无共同关注" reason="你们暂时没有共同关注的专区。" /> : <div className="divide-y divide-border">{common.data?.map(zone => <div key={zone.id} className="py-3"><Link className="text-ui text-link hover:underline" to={`/app/evidence-zone?zone=${encodeURIComponent(zone.id)}`} onClick={onClose}>{zone.title}</Link></div>)}</div>}</section>
  </div>;
}
