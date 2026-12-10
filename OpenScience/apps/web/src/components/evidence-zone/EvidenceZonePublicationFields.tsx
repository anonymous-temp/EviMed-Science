import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Input, Select, Textarea } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { EvidenceZoneError } from "./EvidenceZoneStates";
import { evidenceZoneRequest, zoneRecord, zoneRows, zoneText, type ZoneRecord } from "@/lib/evimedEvidenceZoneClient";
import { webErrorMessage } from "@/lib/apiClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";

const IDENTITIES = [{ value: 3, label: "医务工作者" }, { value: 4, label: "医学生" }, { value: 0, label: "其他角色" }, { value: 2, label: "医药企业" }, { value: 1, label: "专家团队" }];
const ROLE_FIELDS: Record<number, { key: string; label: string; required?: boolean }[]> = {
  0: [{ key: "unit", label: "机构名称", required: true }, { key: "dept", label: "部门" }],
  1: [{ key: "institution", label: "所属医疗机构", required: true }, { key: "jobTitle", label: "职称", required: true }, { key: "teamField", label: "专业擅长", required: true }, { key: "teamHonor", label: "所获荣誉" }],
  2: [],
  3: [{ key: "institution", label: "所属医疗机构", required: true }, { key: "jobTitle", label: "职称", required: true }, { key: "office", label: "科室" }],
  4: [{ key: "school", label: "学校", required: true }, { key: "major", label: "专业", required: true }],
};
const JOB_TITLES = ["未定级（含研究生在读）", "初级职称", "中级职称", "副高级职称", "高级职称"];
type ZoneImage = { name: string; type: "image/png" | "image/jpeg"; base64: string };
type Permission = "pending" | "allowed" | "denied" | "failed";

export interface EvidenceZonePublicationHandle {
  /** Validates the current draft and focuses its first failure. This never creates a zone. */
  getPayload(): ZoneRecord | null;
  isBusy(): boolean;
}
export interface EvidenceZonePublicationFieldsProps {
  title: string;
  scope: string;
  enabled: boolean;
  disabled?: boolean;
  /** In-memory recovery draft; seeded once and discarded at an account boundary. */
  initialPayload?: ZoneRecord;
  onBusyChange?(busy: boolean): void;
}

/**
 * Anatomy: optional publication fields inside the unified zone editor, with one reserved feedback slot.
 * Variants: five creation identities, plus controlled company access and exempt users.
 * States: permission pending/denied/retry, moderated avatar, editable description and field errors.
 * Hit area: shared inputs and Buttons; the avatar trigger labels its hidden file input.
 * Keyboard: parent owns focus trapping; validation focuses the first invalid field.
 * Long content: description and role fields retain upstream limits; parent owns scrolling.
 * Theme: existing semantic form and feedback tokens.
 * Responsive: paired identity fields become one column on narrow hosts.
 * Verification: publication field tests cover validation, role cleanup, account changes and stale work.
 */
export const EvidenceZonePublicationFields = forwardRef<EvidenceZonePublicationHandle, EvidenceZonePublicationFieldsProps>(function EvidenceZonePublicationFields(props, ref) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  const initialGeneration = useRef(generation).current;
  return <PublicationFields key={generation} {...props} initialPayload={generation === initialGeneration ? props.initialPayload : undefined} ref={ref} />;
});

const PublicationFields = forwardRef<EvidenceZonePublicationHandle, EvidenceZonePublicationFieldsProps>(function PublicationFields({ title, scope, enabled, disabled = false, initialPayload, onBusyChange }, ref) {
  const id = useId(), imageInput = useRef<HTMLInputElement>(null), descriptionRef = useRef<HTMLTextAreaElement>(null), feedbackRef = useRef<HTMLDivElement>(null);
  const [initial] = useState(() => publicationSeed(initialPayload));
  const [type, setType] = useState(initial.type), [fields, setFields] = useState<Record<string, string>>(initial.fields);
  const [description, setDescription] = useState<string | null>(initial.description);
  const describe = description ?? scope.slice(0, 500);
  const [isPub, setIsPub] = useState(initial.isPub), [publishAuth, setPublishAuth] = useState(initial.publishAuth), [cardCorrelation, setCardCorrelation] = useState(initial.cardCorrelation);
  const [image, setImage] = useState<ZoneImage | null>(initial.image), [users, setUsers] = useState<ZoneRecord[]>(initial.users);
  const [userDraft, setUserDraft] = useState(""), [userResults, setUserResults] = useState<ZoneRecord[] | null>(null);
  const [permission, setPermission] = useState<Permission>("pending"), [permissionError, setPermissionError] = useState<unknown>(null), [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<string | null>(null), [error, setError] = useState(""), [attempted, setAttempted] = useState(false);
  const operation = useRef<AbortController | null>(null), lock = useRef(false);
  const latest = useRef({ title, describe }); latest.current = { title, describe };
  const actor = useRef(sessionGeneration());
  const active = (signal: AbortSignal) => !signal.aborted && actor.current === sessionGeneration();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setPermission("pending"); setPermissionError(null); setError("");
    void evidenceZoneRequest("create-permission", {}, controller.signal).then(value => {
      if (!controller.signal.aborted && actor.current === sessionGeneration()) setPermission(value === 1 || value === "1" ? "allowed" : "denied");
    }).catch(cause => {
      if (!controller.signal.aborted && actor.current === sessionGeneration()) { setPermission("failed"); setPermissionError(cause); }
    });
    return () => controller.abort();
  }, [enabled, attempt]);
  useEffect(() => {
    if (!enabled) { operation.current?.abort(); lock.current = false; setBusy(null); }
    return () => operation.current?.abort();
  }, [enabled]);
  const working = enabled && (permission === "pending" || busy !== null);
  useEffect(() => { onBusyChange?.(working); }, [working, onBusyChange]);
  const run = async (name: string, action: (signal: AbortSignal) => Promise<void>) => {
    if (lock.current || !enabled || disabled || permission !== "allowed") return;
    const controller = new AbortController(); operation.current = controller;
    lock.current = true; setBusy(name); setError("");
    try { await action(controller.signal); }
    catch (cause) { if (active(controller.signal)) setError(webErrorMessage(cause, { fallback: "操作未完成，请检查后重试。" })); }
    finally { if (operation.current === controller) { lock.current = false; if (active(controller.signal)) setBusy(null); } }
  };
  const errors: Record<string, string> = {};
  if (!/^[\u4e00-\u9fa5a-zA-Z0-9_]{1,32}$/.test(title.trim())) errors.title = "发布到证据专区的名称限 1–32 字，仅支持中文、字母、数字和下划线，请修改上方名称。";
  if (!image) errors.image = "请上传专区头像";
  if (!describe.trim() || describe.length > 500) errors.describe = "请填写 1–500 字的专区简介";
  for (const item of ROLE_FIELDS[type]) if (item.required && !fields[item.key]?.trim()) errors[item.key] = `请填写${item.label}`;
  useImperativeHandle(ref, () => ({
    isBusy: () => working || lock.current,
    getPayload: () => {
      if (!enabled || actor.current !== sessionGeneration()) return null;
      setAttempted(true);
      let message = "";
      if (permission === "pending" || busy !== null || lock.current) message = "请等待当前操作完成后再建立专区。";
      else if (permission !== "allowed") message = permission === "denied" ? "当前账号暂无公开发布专区的权限，可关闭发布选项继续建立主题。" : "请先重新确认创建权限。";
      const first = Object.keys(errors)[0];
      if (message || first) {
        setError(message || errors[first]);
        const field = !message && first !== "title" ? document.getElementById(`${id}-${first}`) : null;
        (field ?? feedbackRef.current)?.focus();
        return null;
      }
      const payload: ZoneRecord = { ...fields, title: title.trim(), describe: describe.trim(), type, image,
        isPub: type === 2 ? isPub : 0, publishAuth, cardCorrelation,
        users: type === 2 && isPub === 1 ? [...new Set(users.map(user => zoneText(user.phonenumber)))].join(";") : "" };
      for (const roleFields of Object.values(ROLE_FIELDS)) for (const item of roleFields) if (!ROLE_FIELDS[type].some(current => current.key === item.key)) payload[item.key] = "";
      return payload;
    },
  }));
  const imageSelected = (file?: File) => {
    if (!file || lock.current || disabled) return;
    if (!["image/png", "image/jpeg"].includes(file.type) || file.size === 0 || file.size > 5 * 1024 * 1024) { setError("请选择不超过 5 MB 的 JPG 或 PNG 图片。"); return; }
    void run("image", async signal => {
      const bytes = new Uint8Array(await file.arrayBuffer()); if (!active(signal)) return;
      let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
      const next: ZoneImage = { name: file.name, type: file.type as ZoneImage["type"], base64: btoa(binary) };
      const moderation = await evidenceZoneRequest("image-moderation", { image: next }, signal);
      if (!active(signal)) return;
      if (zoneRecord(moderation).msg !== "合规") { setError("图片未通过审核，请更换头像。"); return; }
      setImage(next);
    });
  };
  const generate = () => void run("description", async signal => {
    const original = { title, describe };
    const content = await evidenceZoneRequest("generate-description", { input: title.trim() }, signal);
    if (!active(signal)) return;
    const text = zoneText(content, zoneRecord(content).describe, zoneRecord(content).description);
    if (!text) { setError("暂未生成简介，请手动填写或重试。"); return; }
    if (latest.current.title === original.title && latest.current.describe === original.describe) { setDescription(text.slice(0, 500)); descriptionRef.current?.focus(); }
  });
  const field = (key: string, value: string) => setFields(previous => ({ ...previous, [key]: value }));
  const locked = disabled || busy !== null || permission !== "allowed";
  if (!enabled) return null;
  return <div className="space-y-4" aria-label="证据专区发布设置">
    {permission === "pending" && <div role="status" className="text-ui text-text-2">正在确认创建权限</div>}
    {permission === "denied" && <Note tone="warn" action={<Button size="sm" variant="text" disabled={disabled} onClick={() => setAttempt(value => value + 1)}>重新确认</Button>}>当前账号暂无公开发布专区的权限，可关闭发布选项继续建立主题。</Note>}
    {permission === "failed" && <EvidenceZoneError error={permissionError} retry={() => setAttempt(value => value + 1)} retained />}
    <fieldset disabled={locked} className="space-y-4">
      <legend className="sr-only">证据专区发布资料</legend>
      <Select label="创建身份" value={type} onChange={event => setType(Number(event.target.value))}>{IDENTITIES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</Select>
      <div className="flex items-center gap-4">
        {image && <img src={`data:${image.type};base64,${image.base64}`} alt="专区头像预览" className="h-16 w-16 rounded-card object-cover" />}
        <div className="min-w-0 space-y-2"><Button id={`${id}-image`} variant="secondary" loading={busy === "image"} disabled={locked} onClick={() => imageInput.current?.click()}>{image ? "更换头像" : "上传专区头像"}</Button>
          <p className="text-caption text-text-3">JPG、PNG 图片，最大 5 MB</p></div>
        <input ref={imageInput} type="file" accept="image/png,image/jpeg" aria-label="选择专区头像" className="sr-only" tabIndex={-1} onChange={event => { imageSelected(event.target.files?.[0]); event.target.value = ""; }} />
      </div>
      <div className="space-y-2"><Textarea ref={descriptionRef} id={`${id}-describe`} label="专区简介" required rows={3} maxLength={500} value={describe} error={attempted ? errors.describe : undefined} onChange={event => setDescription(event.target.value)} />
        <div className="flex items-center justify-between gap-2"><span className="text-caption text-text-3">{describe.length}/500</span><Button variant="text" size="sm" loading={busy === "description"} disabled={locked || !title.trim()} onClick={generate}>AI 帮我写</Button></div></div>
      <div className="grid gap-4 sm:grid-cols-2">{ROLE_FIELDS[type].map(item => item.key === "jobTitle" ? <Select key={item.key} id={`${id}-${item.key}`} label={item.label} required={item.required} value={fields[item.key] ?? ""} error={attempted ? errors[item.key] : undefined} onChange={event => field(item.key, event.target.value)}><option value="">请选择职称</option>{JOB_TITLES.map(value => <option key={value}>{value}</option>)}</Select>
        : item.key === "teamField" || item.key === "teamHonor" ? <div key={item.key} className="sm:col-span-2"><Textarea id={`${id}-${item.key}`} label={item.label} required={item.required} value={fields[item.key] ?? ""} rows={3} maxLength={500} error={attempted ? errors[item.key] : undefined} onChange={event => field(item.key, event.target.value)} /></div>
          : <Input key={item.key} id={`${id}-${item.key}`} label={item.label} required={item.required} value={fields[item.key] ?? ""} maxLength={500} error={attempted ? errors[item.key] : undefined} onChange={event => field(item.key, event.target.value)} />)}</div>
      {type === 2 && <Select label="访问权限" value={isPub} onChange={event => setIsPub(Number(event.target.value))}><option value={0}>公开</option><option value={1}>需审核</option></Select>}
      {type === 2 && isPub === 1 && <section className="space-y-3" aria-label="免认证用户">
        <div className="flex items-end gap-2"><div className="min-w-0 flex-1"><Input label="免认证用户" placeholder="输入手机号或昵称" value={userDraft} onChange={event => { setUserDraft(event.target.value); setUserResults(null); }} /></div><Button variant="secondary" loading={busy === "users"} disabled={locked || !userDraft.trim()} onClick={() => void run("users", async signal => { const rows = zoneRows(await evidenceZoneRequest("users", { param: userDraft.trim() }, signal)); if (active(signal)) setUserResults(rows); })}>查询</Button></div>
        {userResults?.length === 0 && <div role="status" className="text-ui text-text-2">未找到用户，请尝试其他昵称或手机号。</div>}
        {userResults?.map(user => <div className="flex items-center justify-between gap-2" key={zoneText(user.phonenumber)}><span className="min-w-0 break-words text-ui">{userLabel(user)}</span><Button variant="text" size="sm" disabled={locked || users.some(item => item.phonenumber === user.phonenumber)} onClick={() => setUsers(previous => [...previous, user])}>添加</Button></div>)}
        {users.map(user => <div className="flex items-center justify-between gap-2" key={zoneText(user.phonenumber)}><span className="min-w-0 break-words text-ui">{userLabel(user)}</span><IconButton disabled={locked} label={`移除${userLabel(user)}`} icon={X} onClick={() => setUsers(previous => previous.filter(item => item.phonenumber !== user.phonenumber))} /></div>)}
      </section>}
      <Select label="其他用户发布证据" value={publishAuth} onChange={event => setPublishAuth(Number(event.target.value))}><option value={0}>允许发布</option><option value={1}>不允许发布</option></Select>
      <Select label="平台关联相关科普文章" value={cardCorrelation} onChange={event => setCardCorrelation(Number(event.target.value))}><option value={0}>允许关联</option><option value={1}>不允许关联</option></Select>
    </fieldset>
    <div ref={feedbackRef} role="alert" tabIndex={-1} className="min-h-5 text-ui text-error">{error}</div>
  </div>;
});

function userLabel(user: ZoneRecord) { const phone = zoneText(user.phonenumber); return zoneText(user.userName, user.nickName, user.name) || (phone ? phone.replace(/^(\d{3})\d+(\d{4})$/, "$1****$2") : "用户"); }

/** Recover only editable publication data; no provider credentials or request state belong to the form. */
function publicationSeed(payload: ZoneRecord = {}) {
  const candidate = Number(payload.type), type = IDENTITIES.some(item => item.value === candidate) ? candidate : 3;
  const fields: Record<string, string> = {};
  for (const item of ROLE_FIELDS[type]) if (typeof payload[item.key] === "string") fields[item.key] = payload[item.key] as string;
  const rawImage = zoneRecord(payload.image);
  const image: ZoneImage | null = typeof rawImage.name === "string" && typeof rawImage.base64 === "string" && (rawImage.type === "image/png" || rawImage.type === "image/jpeg")
    ? { name: rawImage.name, type: rawImage.type, base64: rawImage.base64 } : null;
  const flag = (value: unknown) => value === 1 || value === "1" ? 1 : 0;
  const isPub = type === 2 ? flag(payload.isPub) : 0;
  const phones = type === 2 && isPub === 1 && typeof payload.users === "string" ? payload.users.split(";").map(value => value.trim()).filter(Boolean) : [];
  return { type, fields, image, description: typeof payload.describe === "string" ? payload.describe : null,
    isPub, publishAuth: flag(payload.publishAuth), cardCorrelation: flag(payload.cardCorrelation), users: [...new Set(phones)].map(phonenumber => ({ phonenumber })) };
}
