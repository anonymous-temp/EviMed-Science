import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { EvimedSearchFilters } from "@/lib/evimedSearchClient";
import { evimedSearchFilterPatch } from "@/lib/evimedSearchFilters";

const LANGUAGES = [{ value: "", label: "不限" }, { value: "zh", label: "中文" }, { value: "en", label: "英文" }] as const;

/**
 * Component: EvimedSearchLanguageFilter; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Quiet language label and three inline radio choices.
 * Variants: Small results-toolbar control or default-size workbench control.
 * States: URL-owned selection with a soft accent ground; selecting the current option is inert.
 * Hit area: Shared SegmentedControl radio targets; no menu-opening step.
 * Keyboard: Native radio semantics with shared arrow/Home/End traversal.
 * Long content: Three bounded labels with equal padding keep every state the same width.
 * Theme: DS04 ui/400 label and choices; accent-soft/text tokens highlight selection with both shape and color.
 * Responsive: One nonwrapping group fits the results toolbar and compact filter sheet.
 * Verification: Language-control tests and route regressions cover synchronization and dependent-filter cleanup.
 */
export function EvimedSearchLanguageFilter({ filters, onChange, label = "语言筛选", size = "md" }: {
  filters: Pick<EvimedSearchFilters, "language" | "sort">;
  onChange(patch: Record<string, string | null>): void;
  label?: string;
  size?: "sm" | "md";
}) {
  const value = filters.language || "";
  return <div className={size === "sm" ? "flex shrink-0 items-center gap-2" : "flex shrink-0 flex-col items-start gap-2"}>
    <span className="text-ui font-normal text-text-2">语言</span>
    <SegmentedControl aria-label={label} value={value} size={size} variant="plain"
      className="shrink-0 max-sm:h-control"
      options={LANGUAGES.map(option => ({ value: option.value, label: option.label }))}
      onChange={next => {
        if (next === value) return;
        onChange({ ...evimedSearchFilterPatch("language", next || null), ...(next !== "en" ? { jcrPartition: null,
          ...(["impact-high", "impact-low"].includes(filters.sort ?? "") ? { sort: null } : {}) } : {}) });
      }} />
  </div>;
}
