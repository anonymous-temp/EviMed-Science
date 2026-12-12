import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation } from "react-router";
import { loginEvimedWeb, WebApiError } from "@/lib/apiClient";
import { EmptyState } from "@/components/cards/EmptyState";
import { Button } from "@/components/ui/Button";
import { FrameSkeleton } from "./RuntimeUiFrame";

/**
 * Anatomy: the PC beta entry exchanges the platform cookie before mounting the workbench.
 * Variants: ordinary root links go directly home.
 * States: exchanging, confirmed, or awaiting retry.
 * Hit area: a shared Button retries the exchange.
 * Keyboard: retry uses native button activation.
 * Long content: the error description wraps within EmptyState.
 * Theme: the shared feedback components use semantic colors.
 * Responsive: a single centered action fits a narrow screen.
 * Verification: router tests exercise the exact fragment, retry and Strict Mode.
 */
export function RootEntry() {
  const { hash } = useLocation();
  const [attempt, setAttempt] = useState(0);
  if (hash !== "#evimed-beta") return <Navigate to="/app/home" replace />;
  return <EvimedBetaEntry key={attempt} retry={() => setAttempt(current => current + 1)} />;
}

function exchangeFailureMessage(error: unknown): string {
  if (error instanceof WebApiError) {
    if (error.code === "evimed_credential_missing") return "未收到 EviMed 登录凭据。请在同一浏览器登录 EviMed，再点击“体验新版（内测）”。";
    if (error.code === "evimed_credential_rejected") return "当前 EviMed 登录凭据已失效。请回到 EviMed 重新登录，再点击“体验新版（内测）”。";
  }
  return "请稍后重试。";
}

function EvimedBetaEntry({ retry }: { retry: () => void }) {
  const exchange = useRef<Promise<void> | null>(null);
  const [status, setStatus] = useState<"pending" | "confirmed" | { message: string }>("pending");

  useEffect(() => {
    let active = true;
    // Strict Mode can resubscribe while the same session exchange is in flight.
    exchange.current ??= loginEvimedWeb();
    void exchange.current.then(
      () => { if (active) setStatus("confirmed"); },
      (error: unknown) => { if (active) setStatus({ message: exchangeFailureMessage(error) }); },
    );
    return () => { active = false; };
  }, []);

  if (status === "confirmed") return <Navigate to="/app/home" replace />;
  if (status === "pending") return <FrameSkeleton line="正在验证 EviMed 账号" />;
  return <main className="grid min-h-dvh place-items-center bg-bg">
    <EmptyState titleAs="h1" title="暂时无法验证 EviMed 账号" description={status.message}
      action={<Button onClick={retry}>重试</Button>} />
  </main>;
}
