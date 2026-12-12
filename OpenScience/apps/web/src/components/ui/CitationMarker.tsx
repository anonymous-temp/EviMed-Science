import { Button } from "./Button";
import { cn } from "@/lib/cn";

/**
 * Anatomy: a small rounded number above the baseline, with source punctuation retained for copying.
 * Variants: neutral text marker or an accent source-reading button when a real target exists.
 * States: static, marker-scoped hover and keyboard focus; all share a fixed inline footprint.
 * Hit area: interactive markers provide at least 24px; the visible number face is 20px tall.
 * Keyboard: source buttons use native Enter/Space and the host dialog restores focus.
 * Long content: tabular numbers widen by digit count; a marker never wraps within its number.
 * Theme: shared meta typography, neutral surfaces and accent interaction tokens.
 * Responsive: zero-height inline anchor keeps the prose line box stable in narrow and wide readers.
 * Verification: reader/background regressions and browser line-height, focus and theme checks.
 */
export function CitationMarker({ number, onClick }: { number: string; onClick?: () => void }) {
  // One in-flow source string owns copying; positioned text would add clipboard line breaks.
  // The generated face and the button's contents-only wrapper add no second text run.
  const face = <span data-citation-number={number} aria-hidden="true" className={cn(
    "inline-flex h-5 w-full items-center justify-center rounded-full px-1 text-meta font-normal tabular-nums leading-none transition-colors duration-fast before:content-[attr(data-citation-number)]",
    onClick ? "bg-accent-soft text-accent group-hover/citation:bg-accent group-hover/citation:text-accent-fg group-focus-visible/citation:bg-accent group-focus-visible/citation:text-accent-fg" : "bg-surface-2 text-text-2",
  )} />;
  return <sup data-citation-marker="" data-reader-citation="" className="relative top-0 mx-0.5 inline-block h-0 min-w-6 align-baseline text-meta font-normal"
    style={{ lineHeight: 0, width: `${number.length + 1.5}ch` }}>
    <span className="opacity-0" aria-hidden={onClick ? true : undefined}>{`[${number}]`}</span>
    {onClick ? <Button variant="text" size="sm" aria-label={`查看参考资料 ${number}`} onClick={onClick}
      className="group/citation absolute inset-x-0 -bottom-2 h-6 min-w-6 select-none rounded-full bg-transparent px-0.5 py-0 text-meta hover:bg-transparent active:bg-transparent [&_[data-button-content]]:contents">{face}</Button>
      : <span className="absolute inset-x-0.5 -bottom-1.5">{face}</span>}
  </sup>;
}
