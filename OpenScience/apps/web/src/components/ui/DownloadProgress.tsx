import { useId } from "react";
import { CheckCircle2, FileDown, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { humanSize } from "@/lib/format";

export interface DownloadProgressProps {
  filename: string;
  /** An observed phase or browser handoff; never a promise of disk completion. */
  status: string;
  receivedBytes?: number;
  totalBytes?: number;
  /** The caller has handed the validated file to the browser. */
  complete?: boolean;
}

/**
 * Component: DownloadProgress; owner: H; rules: DS09, DS21.1, DESIGN.md component adoption.
 * Anatomy: Full filename, observed status, byte-based progress track and transfer count.
 * Variants: Measured total or unbounded transfer; caller-confirmed browser handoff.
 * States: Caller owns phases; only valid received/total bytes produce a percentage.
 * Hit area: Read-only feedback; the enclosing workflow supplies cancellation and recovery.
 * Keyboard: No added stop; status is announced without streaming byte-count announcements.
 * Long content: Filename wraps in full; status, percentage and count retain their own slots.
 * Theme: Shared type, surface, accent and success roles; reduced motion stops the busy icon and bar travel.
 * Responsive: Fluid width with reserved icon/value columns; no fixed viewport measure.
 * Verification: DownloadProgress.test.tsx covers measured/unknown totals and truthful handoff; dialog geometry and AT require host checks.
 */
export function DownloadProgress({ filename, status, receivedBytes, totalBytes, complete = false }: DownloadProgressProps) {
  const nameId = useId();
  const received = typeof receivedBytes === "number" && Number.isSafeInteger(receivedBytes) && receivedBytes >= 0 ? receivedBytes : undefined;
  const total = typeof totalBytes === "number" && Number.isSafeInteger(totalBytes) && totalBytes > 0 ? totalBytes : undefined;
  const bounded = received !== undefined && total !== undefined && received <= total;
  const percentage = bounded ? Math.floor(received / total * 100) : undefined;
  const bytes = received !== undefined
    ? bounded ? `${humanSize(received)} / ${humanSize(total)}` : `已接收 ${humanSize(received)}`
    : total !== undefined ? `文件大小 ${humanSize(total)}` : "";
  const valueText = [status, percentage !== undefined ? `${percentage}%` : "", bytes].filter(Boolean).join("，");

  return <div className="min-w-0 space-y-4">
    <div className="flex min-w-0 items-start gap-3">
      <FileDown size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-text-2" />
      <div id={nameId} className="min-w-0 break-words text-ui font-semibold text-text">{filename}</div>
    </div>
    <div className="space-y-2">
      <div className="flex min-h-sm items-center gap-3">
        <div role="status" aria-atomic="true" className="flex min-w-0 flex-1 items-center gap-2 text-ui text-text">
          {complete ? <CheckCircle2 size={16} aria-hidden="true" className="shrink-0 text-ok" />
            : <Loader2 size={16} aria-hidden="true" className="shrink-0 animate-spin motion-reduce:animate-none" />}
          <span>{status}</span>
        </div>
        <span aria-hidden={percentage === undefined || undefined} className="w-14 shrink-0 text-right text-ui tabular-nums text-text-2">
          {percentage !== undefined ? `${percentage}%` : ""}
        </span>
      </div>
      <div role="progressbar" aria-label="文件下载进度" aria-describedby={nameId}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage} aria-valuetext={valueText}
        className="h-2 overflow-hidden rounded-full bg-surface-3">
        {percentage !== undefined && <div className={cn("h-full rounded-full transition-[width] duration-fast ease-standard motion-reduce:transition-none", complete ? "bg-ok" : "bg-accent")}
          style={{ width: `${percentage}%` }} />}
      </div>
      <div className="min-h-5 text-caption tabular-nums text-text-2">{bytes}</div>
    </div>
  </div>;
}
