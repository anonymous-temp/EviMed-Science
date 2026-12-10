import { useLayoutEffect, useRef } from "react";

/**
 * Component: SelectionCheckbox; owner: H; rules: DS08, DS21, DESIGN.md component adoption.
 * Anatomy: Native checkbox with shared square check/mixed styling and an optional visible label.
 * Variants: Labelled page selection or compact row selection.
 * States: Controlled checked/disabled; mixed state uses the native indeterminate property.
 * Hit area: Label spans the 28px row; coarse-pointer acceptance remains separate.
 * Keyboard: Native Tab and Space; the host owns selection and navigation.
 * Long content: Optional label follows normal inline layout.
 * Theme: Small token-derived corners, accent fill and contrast-theme native fallback; no stacking lift.
 * Responsive: Intrinsic control width and minimum small-control height.
 * Verification: Search result/route selection tests and browser overlap checks; real AT/touch remain separate.
 */
export function SelectionCheckbox({ label, checked, mixed = false, disabled = false, onChange, showLabel = false }: {
  label: string; checked: boolean; mixed?: boolean; disabled?: boolean; onChange(value: boolean): void; showLabel?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (input.current) input.current.indeterminate = mixed; }, [mixed]);
  return <label className="inline-flex min-h-sm cursor-pointer items-center gap-2 text-ui text-text-2 has-[:disabled]:cursor-not-allowed">
    <input ref={input} type="checkbox" aria-label={label} aria-checked={mixed ? "mixed" : checked} checked={checked} disabled={disabled}
      onChange={event => onChange(event.target.checked)} className="h-4 w-4 shrink-0" />
    {showLabel && <span>{label}</span>}
  </label>;
}
