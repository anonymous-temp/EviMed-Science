import { PendingFeedback } from "@/components/ui/PendingFeedback";
import { cn } from "@/lib/cn";

function Bar({ className }: { className?: string }) {
  return <div className={cn("rounded bg-surface-2", className)} />;
}

/**
 * Component: FrontierSkeleton; owner: H; rules: DS12/DS22.
 * Anatomy: Placeholder cover, title and metadata, or three timeline rows.
 * Variants: Discovery grid and the default timeline.
 * States: First read only; PendingFeedback announces loading.
 * Hit area: None.
 * Keyboard: Decorative placeholders are hidden from assistive technology.
 * Long content: Widths are bounded by the parent.
 * Theme: Shared neutral surface roles.
 * Responsive: Discovery columns match the loaded feed; pulse respects reduced motion.
 * Verification: FrontierPage tests and local browser preview.
 *
 * Timeline first paint: three rows shaped like the feed's — the time column,
 * the source line, the title and two lines of summary — so nothing jumps when
 * the list arrives. Quiet `animate-pulse` blocks, hidden from screen readers.
 */
export function FrontierSkeleton({ layout = "list" }: { layout?: "list" | "discovery" }) {
  if (layout === "discovery") return <PendingFeedback stage="正在读取前沿内容">
    <div data-frontier-skeleton="" className="frontier-discovery" aria-hidden="true">
      <Bar className="mb-4 h-6 w-40" />
      <div className="frontier-discovery-grid motion-safe:animate-pulse">
        {Array.from({ length: 8 }, (_, index) => <div key={index} className="frontier-discovery-placeholder">
          <Bar className={cn("w-full rounded-panel", index % 2 ? "aspect-square" : "aspect-[4/5]")} />
          <Bar className="mx-2 mt-3 h-4 w-4/5" />
          <Bar className="mx-2 mt-2 h-4 w-3/5" />
          <Bar className="mx-2 mt-4 h-3 w-1/2" />
        </div>)}
      </div>
    </div>
  </PendingFeedback>;
  return (
    <PendingFeedback stage="正在读取前沿内容"><div data-frontier-skeleton="" className="motion-safe:animate-pulse" aria-hidden="true">
      {["w-4/5", "w-3/5", "w-2/3"].map((width, index) => (
        <div key={index} className="flex">
          <div className="mt-5 w-14 shrink-0"><Bar className="h-3 w-9" /></div>
          <div className="min-w-0 flex-1 border-b border-border pb-5 pt-5">
            <Bar className="h-3 w-32" />
            <Bar className={cn("mt-3 h-4", width)} />
            <Bar className="mt-3 h-3.5 w-full max-w-measure" />
            <Bar className="mt-2 h-3.5 w-11/12 max-w-measure" />
          </div>
        </div>
      ))}
    </div></PendingFeedback>
  );
}
