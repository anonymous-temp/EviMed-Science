import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, ExternalLink, QrCode } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Input";
import { FormDialog } from "@/components/ui/FormDialog";
import { SelectionCheckbox } from "@/components/ui/SelectionCheckbox";
import { webErrorMessage } from "@/lib/apiClient";
import { createMembershipOrder, fetchMembershipOrder, createWechatPayment, createAlipayPayment, formatMembershipAmount, paymentStatus, type MembershipOrder, type AlipayMembershipPayment } from "@/lib/evimedMembershipClient";
import type { MembershipPurchase } from "./MembershipCatalog";

/**
 * Anatomy: order review, terms, payment choice, reserved payment/status area and footer.
 * Variants: new membership/bean purchase, existing pending order and provider return.
 * States: review, creating, unknown, pending, paid, closed; only order service confirms payment.
 * Hit area: shared buttons; synchronous locks prevent duplicate mutation clicks.
 * Keyboard: FormDialog focus trap; native form opens the verified Alipay endpoint.
 * Long content: wrapping order metadata and scrollable dialog body.
 * Theme: semantic surface, text, accent and status tokens.
 * Responsive: bounded modal; fixed payment slot keeps status changes local.
 * Verification: MembershipCheckout.test.tsx; real payments require operator acceptance.
 */
export function MembershipCheckout({ purchase, existingOrderNo, onClose, onPaid, onOrders }: {
  purchase?: MembershipPurchase; existingOrderNo?: string; onClose: () => void; onPaid: () => void; onOrders: () => void;
}) {
  const [orderNo, setOrderNo] = useState(existingOrderNo ?? "");
  const [order, setOrder] = useState<MembershipOrder | null>(null);
  const [preview, setPreview] = useState<{ startDate: string; endDate: string } | null>(null);
  const [terms, setTerms] = useState(false);
  const [method, setMethod] = useState("wechat");
  const [qr, setQr] = useState<string | null>(null);
  const [alipay, setAlipay] = useState<AlipayMembershipPayment | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [checkRevision, setCheckRevision] = useState(0);
  const lock = useRef(false), confirmed = useRef(false);
  const terminal = useRef(false);
  const pollingFailed = useRef(false);
  const life = useRef<AbortController | null>(null);
  const paidCallback = useRef(onPaid); paidCallback.current = onPaid;
  useEffect(() => { const controller = new AbortController(); life.current = controller; return () => controller.abort(); }, []);
  const acceptOrder = useCallback((next: MembershipOrder) => {
    // A late pending response cannot undo the paid/closed state observed in another request.
    if (terminal.current) return;
    setOrder(next);
    const status = paymentStatus(next);
    terminal.current = ["paid", "invoiced", "closed"].includes(status);
    if (status === "paid" || status === "invoiced") {
      setFailed(false); setMessage("支付成功，权益与余额正在刷新。");
      if (!confirmed.current) { confirmed.current = true; paidCallback.current(); }
    } else if (status === "closed") { setFailed(false); setMessage("订单已关闭，无法继续付款。可以返回选择新套餐。"); }
  }, []);

  useEffect(() => {
    if (!orderNo) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false, stopped = false, failures = 0;
    const started = Date.now();
    const read = async () => {
      if (controller.signal.aborted || reading || stopped || terminal.current) return;
      if (document.visibilityState === "hidden") { timer = setTimeout(() => void read(), 4000); return; }
      reading = true; setChecking(true);
      try {
        const next = await fetchMembershipOrder(orderNo, controller.signal);
        if (controller.signal.aborted) return;
        failures = 0; acceptOrder(next);
        const status = paymentStatus(next);
        if (!terminal.current && pollingFailed.current && status === "pending") { setFailed(false); setMessage("已恢复订单查询，正在等待付款到账。"); }
        pollingFailed.current = false;
        stopped = ["paid", "invoiced", "closed"].includes(status);
        if (!stopped && !terminal.current && status === "unknown") { setFailed(true); setMessage("暂未确认订单状态，请查询后再付款。"); }
      } catch (error) {
        if (controller.signal.aborted || terminal.current) return;
        failures++; pollingFailed.current = true; setFailed(true); setMessage(`暂未确认支付结果：${webErrorMessage(error)} 请勿重复付款。`);
      } finally {
        reading = false;
        if (!controller.signal.aborted) {
          setChecking(false);
          if (!stopped && !terminal.current && failures < 3 && Date.now() - started < 15 * 60_000) timer = setTimeout(() => void read(), 4000);
          else if (!stopped && !terminal.current) { stopped = true; setMessage("自动查询已暂停，请点击“查询支付结果”确认到账状态。请勿重复付款。"); }
        }
      }
    };
    void read();
    const visible = () => { if (document.visibilityState === "visible" && !reading && !stopped) { clearTimeout(timer); void read(); } };
    document.addEventListener("visibilitychange", visible);
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange", visible); };
  }, [orderNo, checkRevision, acceptOrder]);

  const mutate = async (action: () => Promise<void>) => {
    if (lock.current || !life.current || life.current.signal.aborted || terminal.current) return;
    lock.current = true; setBusy(true); setFailed(false); setMessage("");
    try { await action(); }
    catch (error) { if (!life.current.signal.aborted && !terminal.current) { setFailed(true); setMessage(webErrorMessage(error)); } }
    finally { lock.current = false; if (!life.current.signal.aborted) setBusy(false); }
  };
  const create = () => {
    if (!terms || !purchase || orderNo) return;
    void mutate(async () => {
      const created = await createMembershipOrder(purchase, life.current!.signal);
      if (life.current!.signal.aborted) return;
      setPreview(created.membershipPreview); setOrderNo(created.orderNo);
      setMessage("订单已创建，正在核对金额。关闭后仍可在“我的订单”继续付款。");
    });
  };
  const pay = () => {
    if (!terms || !order || paymentStatus(order) !== "pending" || order.amount === null || order.amount <= 0) return;
    void mutate(async () => {
      // Re-read immediately before generating a payment request; a different window may have paid it.
      const latest = await fetchMembershipOrder(orderNo, life.current!.signal);
      if (life.current!.signal.aborted) return;
      acceptOrder(latest);
      if (terminal.current || paymentStatus(latest) !== "pending" || latest.amount === null || latest.amount <= 0) return;
      if (method === "wechat") {
        const result = await createWechatPayment(orderNo, life.current!.signal);
        if (!life.current!.signal.aborted && !terminal.current) { setQr(result.qrCode); setMessage("请使用微信扫码付款，到账后会自动更新。"); }
      } else {
        const result = await createAlipayPayment(orderNo, life.current!.signal);
        if (!life.current!.signal.aborted && !terminal.current) { setAlipay(result); setMessage("付款信息已准备好，点击下方按钮打开支付宝。"); }
      }
    });
  };
  const status = order ? paymentStatus(order) : "unknown", success = status === "paid" || status === "invoiced", closed = status === "closed";
  const amount = orderNo ? order?.amount ?? null : purchase?.displayAmount ?? null;
  const isBean = purchase?.kind === "lingdou";
  const title = order?.title || purchase?.title || "订单付款";
  return <FormDialog title={success ? "支付成功" : "确认订单与付款"} onClose={onClose} busy={busy} footer={<div className="flex flex-wrap items-center justify-between gap-3">
    <Button variant="text" onClick={onOrders} disabled={busy}>查看我的订单</Button>
    {success || closed ? <Button onClick={onClose}>完成</Button> : !orderNo ? <Button disabled={!terms || !purchase} loading={busy} onClick={create}>确认并创建订单</Button> : <Button variant="secondary" loading={checking} disabled={busy} onClick={() => { setMessage("正在查询支付结果"); setFailed(false); setCheckRevision(value => value + 1); }}>查询支付结果</Button>}
  </div>}>
    <div className="space-y-4 text-ui text-text">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4"><div className="min-w-0"><h3 className="text-ui font-semibold">{title}</h3><div className="mt-2 break-all text-caption text-text-3">{orderNo ? `订单号：${orderNo}` : "创建订单后确认最终应付金额"}</div></div><div className="shrink-0 text-heading font-semibold tabular-nums">{formatMembershipAmount(amount)} 元</div></div>
      {preview && <div className="text-ui text-text-2">会员有效期：{preview.startDate || "待确认"} 至 {preview.endDate || "待确认"}</div>}
      {!success && !closed && <>
        <Select label="支付方式" value={method} disabled={busy} onChange={event => { setMethod(event.target.value); setMessage(""); setFailed(false); }}><option value="wechat">微信支付</option><option value="alipay">支付宝</option></Select>
        <div className="flex flex-wrap items-center gap-1 text-ui text-text-2"><SelectionCheckbox label="已阅读并同意服务协议" showLabel checked={terms} onChange={setTerms} disabled={busy} />{isBean ? <a className="text-link underline" href="/membership/lingdou-agreement.html" target="_blank" rel="noopener noreferrer">《灵豆服务协议》</a> : <><a className="text-link underline" href="/membership/vip-agreement.html" target="_blank" rel="noopener noreferrer">《会员服务协议》</a>{!purchase && <a className="text-link underline" href="/membership/lingdou-agreement.html" target="_blank" rel="noopener noreferrer">《灵豆服务协议》</a>}</>}</div>
      </>}
      <div className="flex min-h-64 flex-col items-center justify-center gap-3 rounded-card bg-surface-2 p-4">
        {success ? <><CheckCircle2 size={20} className="text-ok" aria-hidden="true" /><span>已确认到账</span></> : closed ? <span>订单已关闭</span> : !orderNo ? <><QrCode size={20} className="text-text-3" aria-hidden="true" /><span className="max-w-sm text-center text-text-2">确认方案和协议后创建订单，再选择付款。</span></> : <>
          {method === "wechat" && qr ? <img src={qr} alt="微信支付二维码" className="h-48 w-48 rounded bg-surface object-contain" /> : method === "alipay" && alipay ? <form method="post" action={alipay.action} target="_blank" rel="noopener noreferrer" onSubmit={() => setMessage("请在支付宝完成付款，返回后可查询支付结果。")}>
            {alipay.fields.map((field, index) => <input key={`${field.name}-${index}`} type="hidden" name={field.name} value={field.value} />)}
            <Button type="submit" disabled={!terms || busy || status !== "pending"} actionKind="external"><ExternalLink size={16} aria-hidden="true" />打开支付宝付款</Button>
          </form> : <QrCode size={20} className="text-text-3" aria-hidden="true" />}
          <Button variant="secondary" loading={busy} disabled={!terms || status !== "pending" || amount === null || amount <= 0} onClick={pay}>{method === "wechat" ? qr ? "刷新支付二维码" : "获取微信支付码" : alipay ? "刷新付款信息" : "准备支付宝付款"}</Button>
        </>}
      </div>
      <div role="status" aria-live="polite" className={`min-h-16 text-ui ${failed ? "text-danger" : "text-text-2"}`}>{message || (orderNo ? amount === 0 && status === "pending" ? "订单金额为 0 元，无需扫码付款。请查询订单确认结果。" : "付款结果以到账状态为准，请勿重复付款。" : "会员与灵豆用于 EviMed 服务，不影响当前 AI 对话额度。")}</div>
    </div>
  </FormDialog>;
}
