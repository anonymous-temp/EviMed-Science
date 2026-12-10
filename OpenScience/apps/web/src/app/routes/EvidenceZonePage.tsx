import { useRef, useSyncExternalStore, type ReactNode } from "react";
import { BREAKPOINTS, CONTAINERS } from "@evimed/design-tokens";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { ChevronLeft } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/cards/EmptyState";
import { EvidenceZoneSkeleton, EvidenceZoneError } from "@/components/evidence-zone/EvidenceZoneStates";
import { EvidenceZoneCardReader } from "@/components/evidence-zone/EvidenceZoneCardReader";
import { ExternalEvidenceZoneContent, type ExternalEvidenceZoneContentSlots } from "@/components/evidence-zone/ExternalEvidenceZoneContent";
import { ExternalEvidenceZoneHub } from "@/components/evidence-zone/ExternalEvidenceZoneHub";
import { useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { SOURCE_ZONE_CACHE } from "@/components/evidence-zone/evidenceZoneCacheKeys";
import { EvidenceZoneScrollPosition } from "@/components/evidence-zone/evidenceZoneHistory";
import { evidenceFromState } from "@/components/frontier/FrontierBack";
import type { EvidenceZoneCard } from "@/lib/evimedEvidenceZoneClient";
import { fetchWebMe } from "@/lib/apiClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { useContainerNarrow } from "@/lib/useContainerNarrow";
import { cn } from "@/lib/cn";
import { sanitizeRuntimeUiHistoryState } from "@/lib/runtimeUiNavigation";

/**
 * Anatomy: one PageShell, zone introduction before evidence controls, addressed reader and contextual dialogs.
 * Variants: discovery/followed/owned lists; selected zone with background and paginated evidence.
 * States: first-read skeleton, empty, retryable failure and retained results during refresh.
 * Hit area: shared Buttons; full readable title links open zones or evidence.
 * Keyboard: native links, Tabs and Toolbar, focus-trapped dialogs; no clickable row containers.
 * Long content: titles wrap, excerpts are clamped, full evidence opens a reader.
 * Theme: existing paper, accent and ink tokens; no page-specific palette.
 * Responsive: shared page width and adaptive Toolbar, one evidence column.
 * Verification: EvidenceZonePage.test.tsx and client normalization tests; live browser acceptance owned by integration.
 */
export function EvidenceZonePage() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  const access = useEvidenceZoneData("access", async () => (await fetchWebMe())?.features?.evimedSearch === true, { sharedScope: SOURCE_ZONE_CACHE });
  const zoneId = (params.get("zone") ?? params.get("topicId") ?? params.get("id"))?.trim() ?? "";
  const cardId = params.get("cardId")?.trim() ?? "";
  const cardType = params.get("cardType") ?? "";
  const card: EvidenceZoneCard | null = cardId && cardType ? { id: cardId, title: "证据详情", summary: "", kind: ["knowledge", "证据卡片"].includes(cardType.toLowerCase()) ? "knowledge" : "academic", source: "", publishedAt: "", score: null, commentCount: null, raw: { id: cardId } } : null;
  const historyState = sanitizeRuntimeUiHistoryState(location.state);
  const entry = historyState as { evidenceReaderOpened?: boolean; evidenceReturnExplicit?: boolean } | null;
  const closeCard = () => {
    if (entry?.evidenceReaderOpened === true) { navigate(-1); return; }
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete("cardId");
      next.delete("cardType");
      return next;
    }, { replace: true, state: historyState });
  };
  const openCard = (selected: EvidenceZoneCard) => setParams(previous => {
    const next = new URLSearchParams(previous);
    next.set("cardId", selected.id);
    next.set("cardType", selected.kind);
    return next;
  }, { state: { ...(typeof historyState === "object" && historyState !== null ? historyState : {}), evidenceReaderOpened: true } });
  const backToDirectory = () => {
    if (evidenceFromState(location.state) && entry?.evidenceReturnExplicit !== true) {
      navigate(-1);
      return;
    }
    setParams(previous => {
      const next = new URLSearchParams(previous);
      for (const name of ["zone", "topicId", "id"]) next.delete(name);
      return next;
    });
  };
  if (access.error) return <PageShell title="证据专区"><EvidenceZoneError error={access.error} retry={access.reload} /></PageShell>;
  if (access.data === undefined) return <EvidenceZonePageSkeleton />;
  if (!access.data) return <PageShell title="证据专区"><EmptyState title="需要 EviMed 检索授权" description="使用 EviMed 账号重新登录后，即可查看证据专区。" action={<Link to={`/login?reauth=evimed&next=${encodeURIComponent(`/app/evidence-zone?${params.toString()}`)}`} className="text-ui text-link underline">前往登录</Link>} /></PageShell>;
  return <>{zoneId ? <ExternalEvidenceZoneContent id={zoneId} onCard={openCard} render={slots => <EvidenceZoneReadingPage {...slots} back={<Button variant="secondary" onClick={backToDirectory}><ChevronLeft size={16} aria-hidden="true" />返回专区</Button>} />} />
    : <ExternalEvidenceZoneHub />}{card && <EvidenceZoneCardReader key={`${generation}:${card.id}:${card.kind}`} card={card} onClose={closeCard} />}</>;
}

/**
 * Anatomy: the same reading shell, return action, introduction, controls and reference companion as the zone page.
 * Variants: a selected-zone reading surface or a directory grid for an unresolved directory entry.
 * States: access and association gates reserve slots without starting provider reads.
 * Hit area: the return action and local sorting/search remain usable; decorative placeholders are inert.
 * Keyboard: native navigation and controls, no placeholder focus stops.
 * Long content: final titles and prose retain natural height after loading.
 * Theme: shared reading and directory frames.
 * Responsive: the reading page owns the same wide/narrow companion behavior in both states.
 * Verification: entry and page tests plus staged browser reads.
 */
export function EvidenceZonePageSkeleton() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const id = (params.get("zone") ?? params.get("topicId") ?? params.get("id"))?.trim() ?? "";
  if (!id) return <PageShell title="证据专区"><EvidenceZoneSkeleton variant="directory" /></PageShell>;
  const back = () => {
    const entry = location.state as { evidenceReturnExplicit?: boolean } | null;
    if (evidenceFromState(location.state) && entry?.evidenceReturnExplicit !== true) {
      navigate(-1);
      return;
    }
    setParams(previous => {
      const next = new URLSearchParams(previous);
      for (const name of ["zone", "topicId", "id"]) next.delete(name);
      return next;
    });
  };
  return <ExternalEvidenceZoneContent id={id} enabled={false} onCard={() => {}} render={slots => <EvidenceZoneReadingPage {...slots}
    back={<Button variant="secondary" onClick={back}><ChevronLeft size={16} aria-hidden="true" />返回专区</Button>} />} />;
}

/**
 * Anatomy: page header, introduction and evidence in one column, with independent references.
 * Variants: a stable full-page main column with optional references, or references after the evidence on a narrow host.
 * States: independent info and evidence reads retain their own local loading and recovery.
 * Hit area: the existing page actions, toolbar, evidence and reference controls.
 * Keyboard: native disclosure and citation focus order remain available.
 * Long content: full titles wrap; references use a 288px reading companion without reserving main-column height.
 * Theme: existing page, border and text roles.
 * Responsive: host width alone selects the layout; missing references never resize or recenter the main column.
 * Verification: EvidenceZonePage tests and wide/narrow browser geometry checks.
 */
function EvidenceZoneReadingPage({ title, introduction, references, toolbar, actions, children, back }: ExternalEvidenceZoneContentSlots & { back: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const narrow = useContainerNarrow(host, CONTAINERS.page);
  const compactHeader = useContainerNarrow(host, BREAKPOINTS.sm);
  const companion = !narrow;
  return <div ref={host} className="h-full min-w-0">
    <PageShell title={title} width={companion ? "page" : "read"} introduction={introduction} toolbar={toolbar} actions={actions} back={back}
      className={cn("[&_[data-page-header]_h1]:line-clamp-none [&_[data-page-header]_h1]:break-words [&_[data-page-header]_h1]:text-balance [&_[data-page-header]_h1]:text-heading", compactHeader && "[&_[data-page-header]>div:first-of-type]:basis-full")}
      aside={companion && references ? <div className="min-w-0 lg:border-l lg:border-border lg:pl-4">{references}</div> : undefined}
      asideWidth="reading"
      reserveAside={companion}
      asideLabel="专区参考资料">
      <EvidenceZoneScrollPosition />
      {children}
      {!companion && references && <aside aria-label="专区参考资料" className="mt-6 border-t border-border pt-5">{references}</aside>}
    </PageShell>
  </div>;
}
