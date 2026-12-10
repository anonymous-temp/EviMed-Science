import { useEffect, useRef, useState } from "react";
import { Camera, Check, Search } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { FormDialog } from "@/components/ui/FormDialog";
import { WebApiError, webErrorMessage } from "@/lib/apiClient";
import { MembershipReadError } from "./MembershipReadError";
import {
  fetchMembershipProfile, updateMembershipProfile, MEMBERSHIP_PROFILE_TITLES, validMembershipInstitution,
  searchMembershipInstitutions, fetchMembershipProvinces, fetchMembershipCities, uploadMembershipAvatar, membershipAvatarUrl,
  type MembershipProfile, type MembershipInstitution, type MembershipPage,
} from "@/lib/evimedMembershipClient";

const profileFields = ["userName", "accountName", "office", "career", "title", "birthday", "weichatId"] as const;
const profileDraft = (value: MembershipProfile) => JSON.stringify([value.hospital, ...profileFields.map(key => value[key].trim())]);
const errorText = (error: unknown) => webErrorMessage(error, { fallback: "暂时无法完成操作，请重试。" });

/**
 * Anatomy: identity, bound contact fields, research profile and a persistent save summary.
 * Variants: profile editor, institution selection and cropped avatar editor.
 * States: loading, retained draft, saving, saved-but-refresh-pending and failed.
 * Keyboard: shared modal focus layers, labelled fields and native controls.
 * Responsive: two form columns collapse to one; large content scrolls inside the dialog.
 * Theme: existing surface, text and action roles; no new visual tokens.
 * Verification: profile client and dialog tests; actual profile writes require user action.
 */
export function MembershipProfileDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [profile, setProfile] = useState<MembershipProfile | null>(null);
  const [baseline, setBaseline] = useState("");
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [saved, setSaved] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [failure, setFailure] = useState<unknown>(null);
  const [revision, setRevision] = useState(0);
  const [institutionOpen, setInstitutionOpen] = useState(false), [avatarOpen, setAvatarOpen] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const lifecycle = useRef<AbortController | null>(null), lock = useRef(false), requestClose = useRef(onClose);
  const savedCallback = useRef(onSaved); savedCallback.current = onSaved;
  useEffect(() => setAvatarFailed(false), [profile?.avatar]);
  useEffect(() => {
    const controller = new AbortController(); lifecycle.current = controller;
    setLoading(true); setError(""); setFailure(null);
    void fetchMembershipProfile(controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setProfile(value); setBaseline(profileDraft(value)); setLoading(false);
    }, cause => { if (!controller.signal.aborted) { setError(errorText(cause)); setFailure(cause); setLoading(false); } });
    return () => controller.abort();
  }, [revision]);
  const change = (key: typeof profileFields[number], value: string) => { setProfile(previous => previous ? { ...previous, [key]: value } : null); setError(""); setFailure(null); };
  const save = async () => {
    if (!profile || lock.current || loading || !lifecycle.current || lifecycle.current.signal.aborted) return;
    if (!saved && !uncertain) {
      const name = profile.accountName.trim();
      const validation = !name ? "请填写姓名。" : !/^[\u4e00-\u9fa5a-zA-Z·]+$/.test(name) ? "姓名请使用中文、英文字母或间隔号。"
        : !validMembershipInstitution(profile.hospital) ? "请选择所在机构或学校；手动填写时补全所在地。"
          : !profile.office.trim() ? "请填写科室或专业。" : !MEMBERSHIP_PROFILE_TITLES.includes(profile.title as typeof MEMBERSHIP_PROFILE_TITLES[number]) ? "请选择职称。" : "";
      if (validation) { setError(validation); return; }
    }
    lock.current = true; setSaving(true); setError(""); setFailure(null);
    let accepted = saved;
    const signal = lifecycle.current.signal;
    try {
      if (!accepted && !uncertain) { await updateMembershipProfile(profile, signal); if (signal.aborted) return; accepted = true; setSaved(true); setBaseline(profileDraft(profile)); }
      const refreshed = await fetchMembershipProfile(signal);
      if (signal.aborted) return;
      if (uncertain && profileDraft(refreshed) !== profileDraft(profile)) {
        setUncertain(false); setBaseline(profileDraft(refreshed)); setNotice("已核对最新资料，改动尚未全部保存。已保留当前填写内容，请确认后重新保存。"); return;
      }
      setUncertain(false);
      setProfile(refreshed); setBaseline(profileDraft(refreshed)); savedCallback.current(); onClose();
    } catch (cause) {
      if (!signal.aborted) {
        const unknownWrite = cause instanceof WebApiError && cause.code === "evimed_membership_profile_update_unknown";
        if (unknownWrite) setUncertain(true);
        setFailure(cause); setError(accepted ? "资料已保存，但最新状态暂未读取成功。请点击“刷新已保存资料”，无需重复保存。"
          : unknownWrite ? "保存结果暂未确认，请先点击“核对保存结果”，避免重复提交。" : errorText(cause));
      }
    } finally { lock.current = false; if (!signal.aborted) setSaving(false); }
  };
  const busy = loading || saving;
  return <>
    <FormDialog title="完善个人资料" onClose={onClose} busy={saving} dirty={Boolean(profile && !saved && profileDraft(profile) !== baseline)} errors={error && !failure ? [{ message: error }] : []}
      footer={<div className="flex items-center justify-end gap-3"><Button variant="secondary" disabled={saving} onClick={() => requestClose.current()}>取消</Button><Button loading={saving} disabled={loading || !profile} onClick={() => void save()}>{uncertain ? "核对保存结果" : saved ? "刷新已保存资料" : "保存资料"}</Button></div>}>
      {close => { requestClose.current = close; return !profile ? loading ? <div role="status" aria-label="正在读取个人资料" className="grid grid-cols-1 gap-4 sm:grid-cols-2">{Array.from({ length: 10 }, (_, index) => <div key={index} className="space-y-2"><div className="h-5 w-20 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" /><div className="h-control animate-pulse rounded bg-surface-2 motion-reduce:animate-none" /></div>)}</div>
        : <MembershipReadError failure={failure} message={error} onRetry={() => setRevision(value => value + 1)} /> : <div className="space-y-5">
        <div className="flex items-center gap-4 border-b border-border pb-4">
          {profile.avatar && !avatarFailed ? <img src={profile.avatar} alt="当前头像" onError={() => setAvatarFailed(true)} className="h-16 w-16 shrink-0 rounded-full object-cover" /> : <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-surface-2 text-heading text-text">{profile.userName.slice(0, 1) || "E"}</span>}
          <div className="min-w-0"><p className="text-ui font-semibold text-text">{profile.userName || "EviMed 用户"}</p><Button variant="text" size="sm" disabled={busy || saved || uncertain} onClick={() => setAvatarOpen(true)}><Camera size={16} aria-hidden="true" />更换头像</Button></div>
        </div>
        <fieldset disabled={busy || saved || uncertain} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
          <Input label="昵称" value={profile.userName} maxLength={60} onChange={event => change("userName", event.target.value)} autoComplete="nickname" />
          <Input label="手机号" value={profile.phone || "未绑定手机号"} disabled />
          <Input label="姓名" value={profile.accountName} maxLength={60} onChange={event => change("accountName", event.target.value)} autoComplete="name" required />
          <Select label="职称" value={profile.title} onChange={event => change("title", event.target.value)} required><option value="">请选择职称</option>{MEMBERSHIP_PROFILE_TITLES.map(title => <option key={title} value={title}>{title}</option>)}</Select>
          <div className="min-w-0 sm:col-span-2"><div className="mb-2 text-ui text-text">机构 / 学校</div><Button variant="secondary" className="w-full justify-between text-left" onClick={() => setInstitutionOpen(true)} aria-label="选择机构或学校"><span className="min-w-0 truncate">{profile.hospital.name || "请选择所在机构或学校"}</span><Search size={16} className="shrink-0" aria-hidden="true" /></Button></div>
          <Input label="科室 / 专业" value={profile.office} maxLength={100} onChange={event => change("office", event.target.value)} required />
          <Input label="职业" value={profile.career} maxLength={60} onChange={event => change("career", event.target.value)} />
          <Input label="生日" type="date" value={profile.birthday} max={new Date().toISOString().slice(0, 10)} onChange={event => change("birthday", event.target.value)} autoComplete="bday" />
          <Input label="微信号" value={profile.weichatId} maxLength={60} onChange={event => change("weichatId", event.target.value)} />
          <div className="sm:col-span-2"><Input label="邮箱" value={profile.email || "未绑定邮箱"} disabled hint="手机号与邮箱的修改需要单独验证，此处仅展示。" /></div>
        </fieldset>
        {failure ? <MembershipReadError failure={failure} message={error} /> : <p role="status" className="min-h-6 text-caption text-text-3">{notice || "填写真实姓名、机构、科室或专业及职称，完善科研身份资料。"}</p>}
      </div>; }}
    </FormDialog>
    {institutionOpen && profile && <MembershipInstitutionDialog value={profile.hospital} onClose={() => setInstitutionOpen(false)} onSelect={hospital => { setProfile({ ...profile, hospital }); setInstitutionOpen(false); setError(""); }} />}
    {avatarOpen && <MembershipAvatarDialog onClose={() => setAvatarOpen(false)} onSaved={avatar => { setAvatarOpen(false); setProfile(previous => previous ? { ...previous, avatar } : null); setNotice("头像已更新。"); savedCallback.current(); }} />}
  </>;
}

function MembershipInstitutionDialog({ value, onClose, onSelect }: { value: MembershipInstitution; onClose(): void; onSelect(value: MembershipInstitution): void }) {
  const [type, setType] = useState<1 | 2>(value.type), [keyword, setKeyword] = useState(value.name);
  const [manual, setManual] = useState(false), [name, setName] = useState(value.name), [province, setProvince] = useState(""), [city, setCity] = useState("");
  const [provinces, setProvinces] = useState<string[]>([]), [cities, setCities] = useState<string[]>([]);
  const [result, setResult] = useState<MembershipPage<MembershipInstitution> | null>(null), [selected, setSelected] = useState<MembershipInstitution | null>(null);
  const [busy, setBusy] = useState(false), [locationsBusy, setLocationsBusy] = useState(false), [error, setError] = useState(""), [locationRevision, setLocationRevision] = useState(0);
  const searchController = useRef<AbortController | null>(null);
  const resetSearch = () => { searchController.current?.abort(); setResult(null); setSelected(null); setBusy(false); setError(""); };
  useEffect(() => () => searchController.current?.abort(), []);
  useEffect(() => {
    if (!manual) { setLocationsBusy(false); return; }
    const controller = new AbortController(); setLocationsBusy(true); setError(""); setProvinces([]); setProvince(""); setCity("");
    void fetchMembershipProvinces(type, controller.signal).then(rows => { if (!controller.signal.aborted) setProvinces(rows); }, failure => { if (!controller.signal.aborted) setError(errorText(failure)); }).finally(() => { if (!controller.signal.aborted) setLocationsBusy(false); });
    return () => controller.abort();
  }, [manual, type, locationRevision]);
  useEffect(() => {
    setCity(""); setCities([]);
    if (!manual || type !== 1 || !province) return;
    const controller = new AbortController(); setLocationsBusy(true); setError("");
    void fetchMembershipCities(province, controller.signal).then(rows => { if (!controller.signal.aborted) setCities(rows); }, failure => { if (!controller.signal.aborted) setError(errorText(failure)); }).finally(() => { if (!controller.signal.aborted) setLocationsBusy(false); });
    return () => controller.abort();
  }, [manual, type, province]);
  const search = async (pageNum = 1) => {
    if (!keyword.trim() || busy) return;
    searchController.current?.abort(); const controller = new AbortController(); searchController.current = controller;
    setBusy(true); setError("");
    if (pageNum === 1) { setResult(null); setSelected(null); }
    try {
      const page = await searchMembershipInstitutions({ type, keyword, pageNum }, controller.signal);
      if (!controller.signal.aborted) setResult(previous => ({ ...page, items: pageNum > 1 ? [...(previous?.items ?? []), ...page.items] : page.items }));
    } catch (failure) { if (!controller.signal.aborted) setError(errorText(failure)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  };
  const candidate = manual ? { id: "", type, name: name.trim(), province, city } : selected;
  // Both picker modes occupy one standard spacing slot; flex shrink preserves the modal's viewport bound.
  return <FormDialog title="选择机构或学校" bodyClassName="h-96 flex-initial" onClose={onClose} errors={error ? [{ message: error }] : []} footer={<div className="flex justify-end gap-3"><Button variant="secondary" onClick={onClose}>取消</Button><Button disabled={busy || locationsBusy || !candidate || !validMembershipInstitution(candidate)} onClick={() => { if (candidate) onSelect(candidate); }}>确认选择</Button></div>}>
    <div className="space-y-4">
      <Select label="机构类型" value={type} onChange={event => { const next = Number(event.target.value) === 2 ? 2 : 1; resetSearch(); setType(next); setProvince(""); setCity(""); }}><option value={1}>医疗机构</option><option value={2}>学校</option></Select>
      {manual ? <div className="space-y-4"><Button variant="text" size="sm" onClick={() => { setManual(false); setError(""); }}>返回机构搜索</Button>
        <Input label="机构全称" value={name} maxLength={200} onChange={event => setName(event.target.value)} />
        <Select label="省份" value={province} disabled={locationsBusy} onChange={event => setProvince(event.target.value)}><option value="">请选择省份</option>{provinces.map(item => <option key={item}>{item}</option>)}</Select>
        {type === 1 && <Select label="城市" value={city} disabled={locationsBusy || !province} onChange={event => setCity(event.target.value)}><option value="">请选择城市</option>{cities.map(item => <option key={item}>{item}</option>)}</Select>}
        {error && <Button variant="text" size="sm" onClick={() => setLocationRevision(value => value + 1)}>重新加载所在地</Button>}
      </div> : <>
        <form className="flex items-end gap-3" onSubmit={event => { event.preventDefault(); void search(); }}><div className="min-w-0 flex-1"><Input label="机构名称" value={keyword} maxLength={100} onChange={event => { setKeyword(event.target.value); resetSearch(); }} /></div><Button type="submit" loading={busy} disabled={!keyword.trim()}>搜索</Button></form>
        <div className="max-h-64 min-h-40 space-y-2 overflow-y-auto rounded border border-border p-3" aria-busy={busy} aria-label="机构搜索结果">
          {result?.items.map((item, index) => <Button key={`${item.id}-${index}`} variant={selected === item ? "secondary" : "text"} className="h-auto min-w-0 w-full justify-start whitespace-normal py-2 text-left" aria-pressed={selected === item} onClick={() => setSelected(item)}><span className="min-w-0 flex-1 break-words"><span className="block">{item.name}</span><span className="block text-caption text-text-3">{[item.province, item.city].filter(Boolean).join(" / ")}</span></span>{selected === item && <Check size={16} className="shrink-0" aria-hidden="true" />}</Button>)}
          {!result?.items.length && <p role="status" className="text-ui text-text-3">{busy ? "正在查找机构" : result ? "没有找到匹配机构，可以手动填写。" : "输入名称查找所在医疗机构或学校。"}</p>}
          {result?.hasMore && <Button variant="text" size="sm" loading={busy} onClick={() => void search(result.page + 1)}>加载更多机构</Button>}
        </div>
        <Button variant="text" size="sm" onClick={() => { resetSearch(); setName(keyword); setManual(true); }}>未找到机构？手动填写</Button>
      </>}
    </div>
  </FormDialog>;
}

export function membershipAvatarCrop(width: number, height: number, zoom: number, x: number, y: number) {
  const size = Math.min(width, height) / Math.max(1, Math.min(3, zoom));
  return { size, left: Math.max(0, width - size) * Math.max(0, Math.min(100, x)) / 100, top: Math.max(0, height - size) * Math.max(0, Math.min(100, y)) / 100 };
}
function MembershipAvatarDialog({ onClose, onSaved }: { onClose(): void; onSaved(avatar: string): void }) {
  const [image, setImage] = useState<HTMLImageElement | null>(null), [preview, setPreview] = useState("");
  const [zoom, setZoom] = useState(1), [x, setX] = useState(50), [y, setY] = useState(50);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement | null>(null), fileInput = useRef<HTMLInputElement | null>(null), version = useRef(0), lock = useRef(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => { const active = new AbortController(); controller.current = active; return () => active.abort(); }, []);
  useEffect(() => {
    if (!image || !canvas.current) return;
    const context = canvas.current.getContext("2d");
    if (!context) { setError("当前浏览器暂时无法处理头像图片，请换一个浏览器重试。"); return; }
    const crop = membershipAvatarCrop(image.naturalWidth, image.naturalHeight, zoom, x, y);
    try { context.clearRect(0, 0, 200, 200); context.drawImage(image, crop.left, crop.top, crop.size, crop.size, 0, 0, 200, 200); setPreview(canvas.current.toDataURL("image/png")); }
    catch { setError("头像图片无法处理，请选择其他图片。"); setPreview(""); }
  }, [image, zoom, x, y]);
  const choose = (file: File | undefined) => {
    if (!file) return;
    const next = ++version.current, signal = controller.current?.signal; setError(""); setPreview(""); setImage(null);
    if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 5 * 1024 * 1024 || !file.size) { setError("请选择不超过 5 MB 的 JPG、JPEG 或 PNG 图片。"); return; }
    const url = URL.createObjectURL(file), loaded = new Image();
    loaded.onload = () => { URL.revokeObjectURL(url); if (signal?.aborted || next !== version.current) return; if (!loaded.naturalWidth || !loaded.naturalHeight || loaded.naturalWidth * loaded.naturalHeight > 40_000_000) { setError("图片尺寸过大或无法读取，请更换图片。"); return; } setImage(loaded); setZoom(1); setX(50); setY(50); };
    loaded.onerror = () => { URL.revokeObjectURL(url); if (!signal?.aborted && next === version.current) setError("图片无法读取，请更换图片。"); };
    loaded.src = url;
  };
  const save = async () => {
    if (!preview || lock.current || !controller.current || controller.current.signal.aborted) return;
    lock.current = true; setBusy(true); setError("");
    const signal = controller.current.signal;
    try {
      const result = await uploadMembershipAvatar({ type: "image/png", base64: preview.split(",")[1] }, signal);
      if (signal.aborted) return;
      if (result?.saved !== true) { setError("头像保存结果暂未确认，请重新打开个人资料查看后再操作。"); return; }
      onSaved(membershipAvatarUrl(result.avatarRef));
    }
    catch (failure) { if (!signal.aborted) setError(errorText(failure)); }
    finally { lock.current = false; if (!signal.aborted) setBusy(false); }
  };
  return <FormDialog title="更换头像" onClose={onClose} busy={busy} errors={error ? [{ message: error }] : []} footer={<div className="flex justify-end gap-3"><Button variant="secondary" disabled={busy} onClick={onClose}>取消</Button><Button disabled={!preview} loading={busy} onClick={() => void save()}>保存头像</Button></div>}>
    <div className="space-y-4">
      <div className="flex min-h-56 flex-wrap items-center justify-center gap-6 rounded-card bg-surface-2 p-4">{image ? <><canvas ref={canvas} width={200} height={200} className="h-48 w-48 rounded bg-surface" aria-label="头像裁剪预览" />{preview && <img src={preview} className="h-16 w-16 rounded-full" alt="圆形头像预览" />}</> : <span className="text-ui text-text-3">选择图片后调整头像范围</span>}</div>
      <input ref={fileInput} type="file" className="sr-only" aria-label="头像图片文件" accept="image/png,image/jpeg" disabled={busy} onChange={event => { choose(event.target.files?.[0]); event.target.value = ""; }} />
      <Button variant="secondary" disabled={busy} onClick={() => fileInput.current?.click()}>选择头像图片</Button><p className="text-caption text-text-3">JPG、JPEG 或 PNG，不超过 5 MB。</p>
      {image && <fieldset disabled={busy} className="grid gap-3"><Input label="缩放" type="range" min={1} max={3} step={0.05} value={zoom} onChange={event => setZoom(Number(event.target.value))} /><Input label="左右位置" type="range" min={0} max={100} value={x} onChange={event => setX(Number(event.target.value))} /><Input label="上下位置" type="range" min={0} max={100} value={y} onChange={event => setY(Number(event.target.value))} /></fieldset>}
    </div>
  </FormDialog>;
}
