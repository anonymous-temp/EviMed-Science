import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { Menu } from "@/components/ui/Menu";

/**
 * Filters: one row of quiet chips, and what does not fit goes into a chip of
 * the same kind that opens a menu (2026-09-23 plan §4).
 *
 * A chip is 28 px high, 14 px text (`text-ui`), fully round, with no
 * border (spec §20.3, appendix E #10 — it was 32 / 14, then 28 / 13 until R19.2, when the toolbar's controls went back to the page's
 * own 14 px: a 13 was a size pair of its own on every page that had a toolbar): unselected it is plain
 * text, selected it sits on the grey ground (at the same weight: the toolbar's
 * search pill is the same grey pill). The frontier feed used to wrap
 * into a second row that held nothing but “只看收藏”, beside a native select
 * dressed as a pill (inventory §2.1, §2.5). One dimension, one control: a
 * single-choice dimension is `FilterChips` (six chips at most, the rest in
 * “更多 ▾”), another dimension is a `FilterSelect` at the row's end, and an
 * on/off filter is a `FilterChip` with `pressed`.
 *
 * The chip is drawn 28 high on every device; under a finger (`coarse:`) its hit
 * area is 40 high, which the neighbouring chips 4 px away do not share.
 */

export interface FilterOption<V extends string = string> {
  value: V;
  label: string;
  /** Optional decorative category marker; the text remains the accessible name. */
  marker?: ReactNode;
  /** A count after the label (“未读 2”). */
  count?: number;
}

export function filterChipClasses({ selected = false, tone, className }: { selected?: boolean; tone?: "favorite"; className?: string } = {}): string {
  return cn(
    "inline-flex h-sm shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-ui outline-none transition-colors duration-fast",
    // Under a finger the hit area is 40 high; chips sit 4 px apart, so it grows up and down only.
    "relative coarse:before:absolute coarse:before:-inset-y-1.5 coarse:before:inset-x-0",
    // The selected chip is told by its ground and its colour, not by a weight (as a selected tab is): it is then the look of the toolbar's
    // search pill, and the row's filled controls are one kind.
    selected ? tone === "favorite" ? "bg-favorite-soft text-favorite hover:bg-favorite-soft [&_svg]:fill-favorite-fill" : "bg-surface-2 text-text hover:bg-surface-3" : "text-text-2 hover:bg-surface-2 hover:text-text",
    className,
  );
}

/** One chip that toggles (「☆ 收藏」), or the trigger of a menu. */
/**
 * Component: FilterChip; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Native button with optional leading/end icon or menu chevron.
 * Variants: Pressed toggle or menu trigger; opt-in gold favorite tone; menu suppresses aria-pressed.
 * States: Pressed and native disabled are caller-owned.
 * Hit area: h-sm with vertical coarse-pointer pseudo-element expansion.
 * Keyboard: Native button activation; menu traversal belongs to Menu.
 * Long content: Single-line chip retains intrinsic width.
 * Theme: Selected neutral surface or explicit gold favorite identity; semantic text roles.
 * Responsive: Nonshrinking chip; parent owns wrapping/overflow.
 * Verification: Primitives.test.tsx and Toolbar.test.tsx; /__gallery is visual evidence; real AT/touch and browser reflow require manual checks.
 */
export const FilterChip = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & {
  pressed?: boolean;
  /** A saved-items filter uses gold without changing other selected chips. */
  tone?: "favorite";
  icon?: LucideIcon;
  /** Draws the ▾ of a chip that opens a menu. */
  menu?: boolean;
  /** The icon after the words (「#肝细胞癌 ×」, a mark a press lets go of). */
  iconEnd?: boolean;
}>(function FilterChip({ pressed, tone, icon: Icon, menu = false, iconEnd = false, className, children, type = "button", ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      aria-pressed={menu ? undefined : pressed}
      className={filterChipClasses({ selected: Boolean(pressed), tone, className })}
      {...rest}
    >
      {Icon && !iconEnd && <Icon size={16} aria-hidden="true" />}
      {children}
      {Icon && iconEnd && <Icon size={16} className="text-text-3" aria-hidden="true" />}
      {menu && <ChevronDown size={16} className="text-text-3" aria-hidden="true" />}
    </button>
  );
});

/** A dimension as a chip that opens a single-choice menu (「专科 ▾」). */
/**
 * Component: FilterSelect; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: FilterChip trigger backed by Menu choices.
 * Variants: Optional clearing entry, empty trigger label and decorative category markers.
 * States: Controlled value; chosen entry marked checked.
 * Hit area: Shared FilterChip and Menu item geometry.
 * Keyboard: Menu owns arrows, Escape and focus restoration.
 * Long content: Selected label stays full; menu owns viewport overflow.
 * Theme: Neutral filter surface and semantic selection text.
 * Responsive: Intrinsic trigger; portalled menu fits viewport.
 * Verification: Primitives.test.tsx and Toolbar.test.tsx; /__gallery is visual evidence; real AT/touch and browser reflow require manual checks.
 */
export function FilterSelect<V extends string>({
  label,
  options,
  value,
  onChange,
  allLabel,
  emptyText,
  showLabel = false,
  overlayOwner,
}: {
  /** The chip's text while nothing is chosen, and the menu's name. */
  label: string;
  /** The chip's text while nothing is chosen, where it is not the menu's name (「全部专区」). Default `label`. */
  emptyText?: string;
  /** Keep the dimension visible alongside its current value. */
  showLabel?: boolean;
  /** Sidebar previews include this selector in their hover and dismissal boundary. */
  overlayOwner?: "sidebar";
  options: readonly FilterOption<V>[];
  value: V | null;
  onChange: (value: V | null) => void;
  /** The option that clears the choice; absent means the choice cannot be cleared. */
  allLabel?: string;
}) {
  const chosen = options.find((option) => option.value === value) ?? null;
  return (
    <Menu
      label={label}
      overlayOwner={overlayOwner}
      items={[
        ...(allLabel ? [{ label: allLabel, checked: chosen === null, onSelect: () => onChange(null) }] : []),
        ...options.map((option) => ({ label: option.label, marker: option.marker, checked: option.value === value, onSelect: () => onChange(option.value) })),
      ]}
    >
      <FilterChip menu pressed={chosen !== null} aria-label={chosen ? `${label}：${chosen.label}` : label}>
        {chosen?.marker && <span aria-hidden="true" className="inline-flex shrink-0">{chosen.marker}</span>}
        {showLabel ? `${label}：${chosen?.label ?? emptyText ?? allLabel ?? "不限"}` : chosen?.label ?? emptyText ?? label}
      </FilterChip>
    </Menu>
  );
}

/**
 * Component: FilterChips; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Named group of FilterChip choices, overflow Menu and optional trailing slot.
 * Variants: maxVisible and moreLabel configure overflow; decorative category markers follow each option.
 * States: Controlled single choice; counts are rendered as supplied.
 * Hit area: Shared chips; caller trailing controls own geometry.
 * Keyboard: Native chips plus Menu keyboard behavior.
 * Long content: First choices occupy clipped flex group; remaining choices enter Menu.
 * Theme: Neutral selected chips and secondary counts.
 * Responsive: No independent breakpoint; parent width constrains inline group.
 * Verification: Primitives.test.tsx and Toolbar.test.tsx; /__gallery is visual evidence; real AT/touch and browser reflow require manual checks.
 */
export function FilterChips<V extends string>({
  label,
  options,
  value,
  onChange,
  maxVisible = 6,
  moreLabel = "更多",
  trailing,
  className,
}: {
  /** The dimension's name, for assistive technology (「栏目」). */
  label: string;
  options: readonly FilterOption<V>[];
  value: V;
  onChange: (value: V) => void;
  /** Chips shown inline; the rest go into the 「更多 ▾」 chip. */
  maxVisible?: number;
  moreLabel?: string;
  /** Other dimensions and toggles, at the row's end. */
  trailing?: ReactNode;
  className?: string;
}) {
  const inline = options.length > maxVisible ? options.slice(0, maxVisible) : options;
  const overflow = options.length > maxVisible ? options.slice(maxVisible) : [];
  const overflowChosen = overflow.find((option) => option.value === value) ?? null;
  return (
    <div className={cn("flex min-w-0 items-center gap-1", className)}>
      <div role="group" aria-label={label} className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        {inline.map((option) => (
          <FilterChip key={option.value} pressed={option.value === value} onClick={() => onChange(option.value)}>
            {option.marker && <span aria-hidden="true" className="inline-flex shrink-0">{option.marker}</span>}
            {option.label}
            {option.count !== undefined && <span className="tabular-nums text-text-3">{option.count}</span>}
          </FilterChip>
        ))}
        {overflow.length > 0 && (
          <Menu
            label={`${label}：${moreLabel}`}
            align="start"
            items={overflow.map((option) => ({ label: option.label, marker: option.marker, checked: option.value === value, onSelect: () => onChange(option.value) }))}
          >
            <FilterChip menu pressed={overflowChosen !== null}>
              {overflowChosen?.marker && <span aria-hidden="true" className="inline-flex shrink-0">{overflowChosen.marker}</span>}
              {overflowChosen?.label ?? moreLabel}
            </FilterChip>
          </Menu>
        )}
      </div>
      {trailing && <div className="flex shrink-0 items-center gap-1">{trailing}</div>}
    </div>
  );
}
