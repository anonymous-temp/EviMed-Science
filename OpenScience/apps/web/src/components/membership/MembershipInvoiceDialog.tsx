import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { FormDialog } from "@/components/ui/FormDialog";
import { InlineAlert } from "@/components/ui/InlineAlert";
import { Input, Select } from "@/components/ui/Input";
import { WebApiError, webErrorMessage } from "@/lib/apiClient";
import { fetchInvoiceCompanies, formatMembershipAmount, membershipRecord, submitMembershipInvoice, type InvoiceCompany, type MembershipInvoiceInput, type MembershipOrder } from "@/lib/evimedMembershipClient";
import { sessionGeneration } from "@/lib/sessionLifecycle";

type Draft = Omit<MembershipInvoiceInput, "ids">;
const INITIAL_DRAFT: Draft = { invoiceHeaderType: "企业抬头", invoiceHeader: "", taxpayerIdentificationNumber: "", mailAddress: "", nameOfBank: "", accountOpeningBankAccount: "", companyAddress: "", phoneNumber: "" };
function draftErrors(draft: Draft) {
  return {
    invoiceHeader: draft.invoiceHeader.trim() ? "" : "请填写发票抬头。",
    taxpayerIdentificationNumber: draft.invoiceHeaderType === "企业抬头" && !draft.taxpayerIdentificationNumber.trim() ? "请填写企业纳税人识别号。" : "",
    mailAddress: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.mailAddress.trim()) ? "" : "请填写有效的接收邮箱。",
  };
}

/**
 * Component: MembershipInvoiceDialog; owner: H; rules: DS07/09/21 and membership invoice migration.
 * Anatomy: order/amount summary, invoice fields, optional company suggestions, persistent outcome and footer.
 * Variants: enterprise and personal headers share the same field geometry; personal tax number is optional.
 * States: pristine, dirty, validation, company lookup, submitting, explicit failure and unknown mutation outcome.
 * Hit area: shared form controls and Button targets; selected orders cannot be edited in this dialog.
 * Keyboard: FormDialog traps/restores focus; Arrow/Enter/Escape operate the company suggestion list.
 * Long content: full company names wrap; form content scrolls while the footer remains reachable.
 * Theme: semantic shared controls, surfaces, focus and error colors.
 * Responsive: two form columns become one; a bounded dialog retains all fields and footer on short screens.
 * Verification: MembershipHistory.test.tsx checks validation, duplicate submission and failure; browser/real invoice acceptance is separate.
 */
export function MembershipInvoiceDialog({ orders, onClose, onSubmitted }: {
  orders: MembershipOrder[]; onClose(): void; onSubmitted(): void;
}) {
  const formId = useId(), suggestionId = useId();
  const [draft, setDraft] = useState<Draft>(INITIAL_DRAFT), [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [unknown, setUnknown] = useState(false);
  const [companies, setCompanies] = useState<InvoiceCompany[]>([]), [lookup, setLookup] = useState(false), [lookupBusy, setLookupBusy] = useState(false), [lookupError, setLookupError] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false), [activeCompany, setActiveCompany] = useState(-1);
  const submitting = useRef(false), mounted = useRef(true), generation = useRef(sessionGeneration());
  const close = useRef(onClose), markSaved = useRef(() => {}), titleInput = useRef<HTMLInputElement>(null), companyBox = useRef<HTMLDivElement>(null);
  const errors = attempted ? draftErrors(draft) : { invoiceHeader: "", taxpayerIdentificationNumber: "", mailAddress: "" };
  const dirty = Object.keys(INITIAL_DRAFT).some(key => draft[key as keyof Draft] !== INITIAL_DRAFT[key as keyof Draft]);
  const total = orders.every(order => order.amount !== null) ? orders.reduce((sum, order) => sum + Math.round(order.amount! * 100), 0) / 100 : null;
  const companyMode = draft.invoiceHeaderType === "企业抬头";
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    setCompanies([]); setActiveCompany(-1); setLookupError(false);
    if (!lookup || !companyMode || draft.invoiceHeader.trim().length < 2) { setLookupBusy(false); return; }
    const controller = new AbortController();
    let disposed = false;
    setLookupBusy(true);
    const timer = window.setTimeout(() => {
      void fetchInvoiceCompanies(draft.invoiceHeader.trim(), controller.signal).then(items => {
        if (disposed || generation.current !== sessionGeneration()) return;
        setCompanies(items); setLookupBusy(false);
      }).catch(() => { if (!disposed) { setLookupBusy(false); setLookupError(true); } });
    }, 300);
    return () => { disposed = true; window.clearTimeout(timer); controller.abort(); };
  }, [lookup, companyMode, draft.invoiceHeader]);
  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(old => ({ ...old, [key]: value }));
  const chooseCompany = (company: InvoiceCompany) => {
    setDraft(old => ({ ...old, invoiceHeader: company.name, taxpayerIdentificationNumber: company.taxNumber || old.taxpayerIdentificationNumber }));
    setLookup(false); setSuggestionsOpen(false); setCompanies([]); setActiveCompany(-1); titleInput.current?.focus();
  };
  const submit = async () => {
    if (submitting.current || unknown || generation.current !== sessionGeneration()) return;
    setAttempted(true);
    const invalid = Object.entries(draftErrors(draft)).find(([, message]) => message);
    if (invalid) { document.getElementById(`${formId}-${invalid[0]}`)?.focus(); return; }
    if (!orders.length || orders.some(order => !order.id || order.status !== 1)) { setError("订单状态已变化，请关闭弹窗并刷新订单后重新选择。"); return; }
    submitting.current = true; setBusy(true); setError(null); setSuggestionsOpen(false);
    try {
      const result = await submitMembershipInvoice({ ...draft, invoiceHeader: draft.invoiceHeader.trim(), taxpayerIdentificationNumber: draft.taxpayerIdentificationNumber.trim(), mailAddress: draft.mailAddress.trim(), ids: orders.map(order => order.id) });
      if (!mounted.current || generation.current !== sessionGeneration()) return;
      if (membershipRecord(result).submitted !== true) {
        setUnknown(true); setError("申请结果尚未确认，请关闭弹窗并刷新订单记录确认，避免重复提交。"); return;
      }
      markSaved.current(); onSubmitted();
    } catch (cause) {
      if (!mounted.current || generation.current !== sessionGeneration()) return;
      const uncertain = !(cause instanceof WebApiError) || cause.code === "evimed_membership_mutation_unknown" || cause.status >= 500;
      setUnknown(uncertain);
      setError(uncertain ? "申请结果尚未确认，请关闭弹窗并刷新订单记录确认，避免重复提交。" : webErrorMessage(cause, { fallback: "开票申请未提交成功，请核对内容后重试。" }));
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const visibleSuggestions = suggestionsOpen && companyMode && companies.length > 0 && !busy;
  return <FormDialog title="申请开票" onClose={onClose} busy={busy} dirty={dirty} bodyClassName="[scrollbar-gutter:stable]"
    footer={<div className="flex items-center justify-end gap-2"><Button variant="secondary" disabled={busy} onClick={() => close.current()}>取消</Button><Button type="submit" form={formId} loading={busy} disabled={unknown}>提交申请</Button></div>}>
    {(requestClose, saved) => {
      close.current = requestClose; markSaved.current = saved;
      return <form id={formId} noValidate onSubmit={event => { event.preventDefault(); void submit(); }}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-4 text-ui">
          <span className="text-text-2">已选 {orders.length} 笔已支付订单</span><span className="tabular-nums text-text">开票金额 <strong className="font-semibold">{total === null ? "待核实" : `${formatMembershipAmount(total)} 元`}</strong></span>
        </div>
        <fieldset disabled={busy || unknown} className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Select label="抬头类型" value={draft.invoiceHeaderType} onChange={event => { update("invoiceHeaderType", event.target.value as Draft["invoiceHeaderType"]); setSuggestionsOpen(false); }}><option value="企业抬头">企业抬头</option><option value="个人/非企业">个人 / 非企业</option></Select></div>
          <div ref={companyBox} className="relative sm:col-span-2" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSuggestionsOpen(false); }}>
            <Input ref={titleInput} id={`${formId}-invoiceHeader`} label="发票抬头" required maxLength={200} value={draft.invoiceHeader}
              role={companyMode ? "combobox" : undefined} aria-autocomplete={companyMode ? "list" : undefined} aria-expanded={companyMode ? visibleSuggestions : undefined} aria-controls={visibleSuggestions ? suggestionId : undefined} aria-activedescendant={visibleSuggestions && activeCompany >= 0 ? `${suggestionId}-${activeCompany}` : undefined}
              autoComplete="organization" error={errors.invoiceHeader || undefined} hint={lookupBusy ? "正在查询企业抬头" : lookupError ? "企业抬头查询暂不可用，可继续手动填写。" : companyMode ? "输入企业名称可查询抬头和税号，也可手动填写。" : "填写个人姓名或非企业组织名称。"}
              onChange={event => { update("invoiceHeader", event.target.value); setLookup(true); setSuggestionsOpen(true); }} onFocus={() => setSuggestionsOpen(true)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || !visibleSuggestions) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setActiveCompany(index => (index + (event.key === "ArrowDown" ? 1 : -1) + companies.length) % companies.length); }
                else if (event.key === "Enter" && activeCompany >= 0) { event.preventDefault(); chooseCompany(companies[activeCompany]); }
                else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setSuggestionsOpen(false); }
              }} />
            {visibleSuggestions && <ul id={suggestionId} role="listbox" aria-label="企业抬头建议" className="absolute inset-x-0 top-full z-popover mt-1 max-h-44 overflow-y-auto rounded border border-border bg-surface p-1 shadow-e2">
              {companies.map((company, index) => <li key={`${company.name}:${company.taxNumber}:${index}`} id={`${suggestionId}-${index}`} role="option" aria-selected={index === activeCompany}>
                <Button variant="text" className={`h-auto min-h-control w-full justify-start whitespace-normal px-3 py-2 text-left ${index === activeCompany ? "bg-surface-2" : ""}`} tabIndex={-1} onMouseDown={event => event.preventDefault()} onClick={() => chooseCompany(company)}><span className="block break-words">{company.name}</span></Button>
              </li>)}
            </ul>}
          </div>
          <Input id={`${formId}-taxpayerIdentificationNumber`} label={companyMode ? "纳税人识别号" : "纳税人识别号（选填）"} required={companyMode} maxLength={40} value={draft.taxpayerIdentificationNumber} error={errors.taxpayerIdentificationNumber || undefined} hint="请核对抬头对应的税号。" onChange={event => update("taxpayerIdentificationNumber", event.target.value)} />
          <Input id={`${formId}-mailAddress`} label="接收邮箱" type="email" autoComplete="email" required maxLength={254} value={draft.mailAddress} error={errors.mailAddress || undefined} hint="电子发票将发送至此邮箱。" onChange={event => update("mailAddress", event.target.value)} />
          <Input label="开户行（选填）" maxLength={200} value={draft.nameOfBank} onChange={event => update("nameOfBank", event.target.value)} />
          <Input label="银行账号（选填）" inputMode="numeric" maxLength={80} value={draft.accountOpeningBankAccount} onChange={event => update("accountOpeningBankAccount", event.target.value)} />
          <div className="sm:col-span-2"><Input label="地址（选填）" autoComplete="street-address" maxLength={300} value={draft.companyAddress} onChange={event => update("companyAddress", event.target.value)} /></div>
        </fieldset>
        <div className="mt-4 flex min-h-14 items-center" data-invoice-feedback="">{error ? <InlineAlert className="w-full">{error}</InlineAlert> : <p className="text-caption text-text-3">请确认抬头、税号和邮箱无误后提交。实际开票金额以订单核对结果为准。</p>}</div>
      </form>;
    }}
  </FormDialog>;
}
