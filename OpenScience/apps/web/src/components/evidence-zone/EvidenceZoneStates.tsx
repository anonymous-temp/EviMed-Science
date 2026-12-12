import { BookOpen } from "lucide-react";
import { EmptyState } from "@/components/cards/EmptyState";
import { Link, useLocation } from "react-router";
import { evimedSearchFailure } from "@/lib/evimedSearchClient";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Note } from "@/components/ui/Note";
import { List } from "@/components/ui/ListRow";
import { EvidenceCardFrame } from "./ExternalEvidenceZoneCards";
import { webErrorMessage } from "@/lib/apiClient";
import { EvidenceZoneDirectoryCardFrame, EvidenceZoneDirectoryGrid } from "./EvidenceZoneDirectoryCard";

/**
 * Anatomy: placeholders for the directory grid or evidence-reading rows.
 * Variants: directory and evidence cards share their settled frames; people, choices, review and plain rows use their own list anatomy.
 * States: loading and recoverable failure; no placeholder records.
 * Hit area: placeholders are inert; errors use the shared retry Button.
 * Keyboard: retry uses native button activation.
 * Long content: errors wrap inside their local slot.
 * Theme: semantic surfaces and text only.
 * Responsive: directory placeholders share the actual-content grid; evidence rows remain full width.
 * Verification: EvidenceZonePage tests exercise initial and retry states.
 */
export function EvidenceZoneSkeleton({ variant = "cards", count = 4, directoryColumns }: {
  variant?: "cards" | "directory" | "rows" | "people" | "choices" | "review"; count?: number; directoryColumns?: "two" | "auto";
}) {
  const rows = Array.from({ length: count }, (_, index) => index);
  const status = variant === "directory" || variant === "choices" ? "正在加载证据专区" : variant === "people" ? "正在加载关注者" : "正在加载证据";
  return <div role="status" aria-label={status}><div aria-hidden="true">
    {variant === "directory" ? <EvidenceZoneDirectoryGrid columns={directoryColumns}>
      {rows.map(index => <li key={index} className="min-w-0 motion-safe:animate-pulse">
        <EvidenceZoneDirectoryCardFrame
          image={<div className="h-16 w-16 shrink-0 rounded bg-surface-2" />}
          meta={<div className="flex flex-wrap gap-x-3 gap-y-1"><span className="flex h-5 w-16 items-center"><Bar /></span><span className="flex h-5 w-16 items-center"><Bar /></span></div>}
          actions={<div className="h-sm w-16 rounded bg-surface-2" />}>
          <div className="text-body"><span className="flex h-7 items-center"><Bar /></span><span className="flex h-7 w-3/4 items-center"><Bar /></span></div>
        </EvidenceZoneDirectoryCardFrame>
      </li>)}
    </EvidenceZoneDirectoryGrid> : variant === "cards" ? <List className="space-y-3">
      {rows.map(index => <li key={index} className="motion-safe:animate-pulse">
        <EvidenceCardFrame
          metadata={<><span className="flex h-5 w-20 items-center gap-1.5"><span className="h-4 w-4 shrink-0 rounded bg-surface-2" /><Bar /></span><span className="flex h-5 w-16 items-center"><Bar /></span><span className="flex h-5 w-20 items-center"><Bar /></span></>}
          title={<span className="flex min-h-sm items-start justify-between gap-3"><span className="flex h-7 w-4/5 items-center"><Bar /></span><span className="mt-1 h-4 w-4 shrink-0 rounded bg-surface-2" /></span>}
          excerpt={<><span className="inline-block h-3.5 w-full rounded bg-surface-2" /><br /><span className="inline-block h-3.5 w-4/5 rounded bg-surface-2" /></>} />
      </li>)}
    </List> : <List className="divide-y divide-border">
      {rows.map(index => <li key={index} className={`motion-safe:animate-pulse ${variant === "review" ? "space-y-3 py-5" : "flex items-center gap-3 py-3"}`}>
        {variant === "review" ? <>
          <div className="flex h-5 w-1/3 items-center"><Bar /></div>
          <div className="flex h-7 w-4/5 items-center"><Bar /></div>
          <div className="max-w-measure space-y-2"><Bar /><Bar /></div>
          <div className="flex h-5 w-1/3 items-center"><Bar /></div>
        </> : <>
          {variant === "choices" && <span className="h-4 w-4 shrink-0 rounded-full bg-surface-2" />}
          <div className="min-w-0 flex-1">
            <div className="flex h-sm w-2/3 items-center"><Bar /></div>
            {(variant === "people" || variant === "choices") && <div className="flex h-5 w-1/3 items-center"><Bar /></div>}
          </div>
          {variant === "people" && <span className="h-sm w-20 rounded bg-surface-2" />}
        </>}
      </li>)}
    </List>}
  </div></div>;
}
function Bar() { return <span className="block h-3 w-full rounded bg-surface-2" />; }
export function EvidenceZoneError({ error, retry, retained = false }: { error: unknown; retry(): void; retained?: boolean }) {
  const location = useLocation();
  const message = webErrorMessage(error, { fallback: "证据专区暂时无法加载，请重试。" });
  const login = evimedSearchFailure(error).action === "login";
  const action = login ? <Link to={`/login?reauth=evimed&next=${encodeURIComponent(location.pathname + location.search)}`} className={buttonClasses({ variant: retained ? "text" : "primary", size: retained ? "sm" : "md" })}>重新登录</Link> : <Button variant={retained ? "text" : "secondary"} size={retained ? "sm" : "md"} onClick={retry}>重新加载</Button>;
  return retained ? <Note tone="warn" action={action}>{message}</Note>
    : <EmptyState icon={BookOpen} title="暂时无法加载" description={message} action={action} />;
}
