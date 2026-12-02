import { useEffect, useRef, useState, useId, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ResultModalSurface, useResultModalFocus } from "@/components/workspace/WorkspaceResultActivity";
import { isTopFocusLayer } from "@/lib/focusTrap";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { HaloFluxConsole } from "./haloflux/HaloFluxConsole";
import type { HfScene } from "./haloflux/haloFluxScene";
import { useHaloFluxMusic } from "./haloflux/useHaloFluxMusic";

/**
 * The research console in the page, and 「全屏观测」: the same console filling the screen. The motion switch and the music carry into
 * full screen. There is one picture of a round (2026-12-02): the light ring drawing the real work; the operations one by one, with
 * what went in and came out, are the 过程 tab's. The console's own controls (动效, 音乐, 全屏观测) stand in its corner: no row of
 * controls is stacked over it.
 */
export function ResearchPresentation({ scene, footer }: { scene: HfScene; footer?: ReactNode }) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [motionWanted, setMotion] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const motion = motionWanted && !reduced;
  const music = useHaloFluxMusic();
  const expand = useRef<HTMLButtonElement>(null);
  const close = () => setExpanded(false);
  const toggleMotion = reduced ? undefined : () => setMotion(enabled => !enabled);
  return <>
    {!expanded && <HaloFluxConsole scene={scene} mode="inline" motion={motion} music={music} footer={footer}
      motionWanted={motionWanted} onToggleMotion={toggleMotion} onExpand={() => setExpanded(true)} expandRef={expand} />}
    {expanded && <FullScreen onClose={close} restoreFocus={() => expand.current?.focus({ preventScroll: true })}>
      {(titleId, exitRef) => <HaloFluxConsole scene={scene} mode="full" motion={motion} music={music} onExit={close} exitRef={exitRef} titleId={titleId}
        motionWanted={motionWanted} onToggleMotion={toggleMotion} />}
    </FullScreen>}
  </>;
}

/** The app's modal focus layer handles Escape, Tab and workspace suspension; the console's title names the dialog. */
function FullScreen({ children, onClose, restoreFocus }: {
  children: (titleId: string, exitRef: RefObject<HTMLButtonElement | null>) => ReactNode; onClose: () => void; restoreFocus: () => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const exit = useRef<HTMLButtonElement>(null);
  const restore = useRef(restoreFocus);
  const modal = useResultModalFocus(panel, "dialog", () => exit.current, onClose);
  useEffect(() => { const focus = restore.current; return () => focus(); }, []);
  useEffect(() => {
    const element = panel.current;
    if (!element || modal.suspended) return;
    // A canvas retry can remove the focused control. Keep the shell from taking its next key.
    const observer = new MutationObserver(() => {
      if (document.activeElement === document.body && document.hasFocus() && isTopFocusLayer(element)) exit.current?.focus({ preventScroll: true });
    });
    observer.observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "hidden"] });
    return () => observer.disconnect();
  }, [modal.suspended]);
  return createPortal(<ResultModalSurface scoped={modal.scoped} suspended={modal.suspended}>
    <div ref={panel} tabIndex={-1} onFocus={modal.onFocus} role="dialog" aria-modal="true" aria-labelledby={id} className="hf-focus" data-theme="dark">
      {children(id, exit)}
    </div>
  </ResultModalSurface>, document.body);
}
