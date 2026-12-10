import { useEffect } from "react";
import { Link, useInRouterContext, useLocation } from "react-router";
import { buttonClasses } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/InlineAlert";
import { announce } from "@/lib/announce";
import { WebApiError, webErrorMessage } from "@/lib/apiClient";
import { formatDateTime } from "@/lib/format";

type ReadErrorProps = { failure: unknown; message?: string | null; retainedAt?: string | null; onRetry?(): void; className?: string };
const AUTH_CODES = new Set(["evimed_membership_login_required", "evimed_membership_credential_expired", "evimed_search_login_required", "evimed_search_credential_expired"]);

/**
 * Component: MembershipReadError; owner: H; rules: DS09/21, membership error recovery.
 * Anatomy: a persistent scoped explanation with reauthentication or retry and optional retained-read timestamp.
 * Variants: known authorization failures route to login; ordinary failures retry the current read.
 * States: first-read failure and retained refresh failure; neither fabricates empty data.
 * Hit area: shared Button link geometry and InlineAlert retry target.
 * Keyboard: native link/button activation without automatic navigation or focus movement.
 * Long content: explanation and recovery wrap within their existing error slot.
 * Theme: shared InlineAlert and semantic action roles.
 * Responsive: recovery stays inside the alert at narrow widths; no separate toolbar is added.
 * Verification: MembershipHistory.test.tsx covers new/legacy auth codes, 401, retained rows and exact return addresses.
 */
export function MembershipReadError(props: ReadErrorProps) {
  const inRouter = useInRouterContext();
  return inRouter ? <RoutedReadError {...props} /> : <ReadError {...props} returnTo={typeof window === "undefined" ? "/app/membership" : `${window.location.pathname}${window.location.search}${window.location.hash}`} />;
}

function RoutedReadError(props: ReadErrorProps) {
  const location = useLocation();
  return <ReadError {...props} returnTo={`${location.pathname}${location.search}${location.hash}`} routed />;
}

function ReadError({ failure, message, retainedAt, onRetry, className, returnTo, routed = false }: ReadErrorProps & { returnTo: string; routed?: boolean }) {
  const loginNeeded = failure instanceof WebApiError && (failure.status === 401 || AUTH_CODES.has(failure.code ?? ""));
  const detail = `${loginNeeded ? "EviMed 会员授权已过期，请重新登录后继续。" : message || webErrorMessage(failure)}${retainedAt ? ` 已保留 ${formatDateTime(retainedAt)} 读取的记录。` : ""}`;
  useEffect(() => { if (loginNeeded) announce(detail, { eventId: "membership-reauth", entityId: returnTo }); }, [detail, loginNeeded, returnTo]);
  if (!loginNeeded) return <InlineAlert className={className} onRetry={onRetry}>{detail}</InlineAlert>;
  const safeReturn = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/app/membership";
  const href = `/login?reauth=evimed&next=${encodeURIComponent(safeReturn)}`;
  const linkClassName = buttonClasses({ variant: "secondary", size: "sm" });
  return <InlineAlert className={className}><span className="flex flex-wrap items-center gap-3"><span className="min-w-0 flex-1">{detail}</span>{routed ? <Link to={href} className={linkClassName}>重新登录</Link> : <a href={href} className={linkClassName}>重新登录</a>}</span></InlineAlert>;
}
