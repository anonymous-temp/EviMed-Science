import { useUnsavedGuard } from "@/lib/useUnsavedGuard";
import { ConfirmDialog } from "./ConfirmDialog";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MOTION } from "@evimed/design-tokens";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";
import { ResultModalSurface, useResultModalFocus } from "@/components/workspace/WorkspaceResultActivity";
import { IconButton } from "@/components/ui/IconButton";
import { useMediaQuery } from "@/lib/useMediaQuery";
import "./drawer.css";

/**
 * Component: Drawer; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: heading, scrolling body and optional sticky footer.
 * Variants: right drawer or bottom sheet; bare content option.
 * States: Controlled entry/exit retains content; closing immediately releases focus and guards; dirty exits share unsaved guard; busy blocks dismissal.
 * Hit area: shared close IconButton.
 * Keyboard: top layer traps Tab; Escape requests close and focus returns.
 * Long content: body scrolls while footer stays reachable.
 * Theme: Semantic surface and border; token-based travel and fades, with fade only under reduced motion.
 * Responsive: Right-side entry or bottom-sheet rise; full width below maximum, sheet bounded at 85vh.
 * Verification: Drawer.test.tsx covers retained exit, interruption, focus and guards; focusTrap/FormDialog regressions and browser motion checks remain separate from AT.
 */
export function Drawer({
  title,
  description,
  onClose,
  children,
  actions,
  footer,
  className,
  widthClassName = "max-w-xl",
  bare = false,
  placement = "right",
  dirty = false,
  busy = false,
  open = true,
}: {
  /** Names the dialog; with `bare`, it must be text (it becomes the label). */
  title: ReactNode;
  /** One quiet line under the title. */
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** Controls placed in the header, left of the close button. */
  actions?: ReactNode;
  /** The bar stuck to the bottom of the panel, below the scrolling body. */
  footer?: ReactNode;
  className?: string;
  widthClassName?: string;
  /** The content brings its own header and close control (a file preview, say). */
  bare?: boolean;
  /** `bottom`: a sheet rising from the window's bottom edge. */
  placement?: "right" | "bottom";
  dirty?: boolean;
  busy?: boolean;
  /** Keeps the content mounted while closed, preserving its draft and scroll state. */
  open?: boolean;
}) {
  const sheet = placement === "bottom";
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [present, setPresent] = useState(open);
  const visible = open || present;
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const guard = useUnsavedGuard(open && dirty, onClose, open && busy);
  const close = useRef(guard.requestClose);
  close.current = () => { if (open) guard.requestClose(); };
  const keepEditing = useRef(guard.keepEditing);
  keepEditing.current = guard.keepEditing;

  useEffect(() => {
    if (open) { setPresent(true); return; }
    if (!present) return;
    // Animation events normally settle the exit; the token-length fallback also
    // handles hidden documents or a stylesheet that never dispatches the event.
    const timer = window.setTimeout(() => setPresent(false), Number.parseFloat(reducedMotion ? MOTION.fast : MOTION.base));
    return () => window.clearTimeout(timer);
  }, [open, present, reducedMotion]);

  const modal = useResultModalFocus(panelRef, "drawer", () => panelRef.current, () => close.current(), { open });
  useEffect(() => { if (!open) keepEditing.current(); }, [open]);

  return (<ResultModalSurface scoped={modal.scoped} suspended={modal.suspended}>
    {/* Escape is the keyboard equivalent of clicking the presentation backdrop. */}
    <div
      role="presentation"
      data-state={open ? "open" : "closed"}
      data-placement={placement}
      hidden={!visible}
      aria-hidden={!open || undefined}
      inert={!open}
      // Author display rules (including flex) override the browser's default [hidden] rule.
      style={visible ? undefined : { display: "none" }}
      className={cn("drawer-layer fixed inset-0 z-drawer flex bg-scrim", sheet ? "items-end justify-center" : "justify-end")}
      onAnimationEnd={event => { if (event.target === event.currentTarget && !open) setPresent(false); }}
      onClick={(event) => { if (event.target === event.currentTarget) close.current(); }}
    >
      <div
        ref={panelRef} onFocus={modal.onFocus}
        role="dialog"
        aria-modal={open || undefined}
        tabIndex={-1}
        aria-labelledby={bare ? undefined : titleId}
        aria-label={bare && typeof title === "string" ? title : undefined}
        aria-describedby={description && !bare ? descriptionId : undefined}
        className={cn(
          "drawer-panel flex w-full flex-col border-border bg-surface shadow-e3 focus:outline-none",
          sheet ? "max-h-[85vh] rounded-t-panel border-t" : cn("h-full border-l", widthClassName),
          className,
        )}
      >
        {bare ? (
          <div className="min-h-0 flex-1">{children}</div>
        ) : (
          <>
            <header className={cn("flex items-start gap-3 border-b border-border", sheet ? "px-4 py-3" : "px-6 py-4")}>
              <div className="min-w-0 flex-1">
                <h2 id={titleId} className="text-title font-semibold text-text">{title}</h2>
                {description && <p id={descriptionId} className="mt-1 text-caption text-muted">{description}</p>}
              </div>
              {actions}
              {/* The dialog's corner close: a 36 px icon button (spec §17.2). */}
              {open ? <IconButton ref={closeRef} icon={X} label="关闭" disabled={busy} onClick={() => close.current()} />
                : <span aria-hidden="true" className="inline-grid h-control w-9 shrink-0 place-items-center text-text-3"><X size={16} /></span>}

            </header>
            <div className={cn("min-h-0 flex-1 overflow-y-auto", sheet ? "px-4 py-4" : "px-6 py-6")}>{children}</div>
            {footer && (
              <footer className={cn("shrink-0 border-t border-border bg-surface pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]", sheet ? "px-4" : "px-6")}>{footer}</footer>
            )}
          </>
        )}
      </div>
    </div>
    {open && guard.confirming && <ConfirmDialog title="放弃未保存的修改？" consequences="未保存的修改将丢失。" recovery="返回编辑可继续保留修改。" confirmLabel="放弃修改" onConfirm={guard.discard} onCancel={guard.keepEditing} />}
  </ResultModalSurface>);
}
