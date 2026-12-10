import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Keep source/keyboard order while each card occupies only its measured height.
 * Observe content instead of grid rows so a row-span write cannot resize its own measurement.
 * Appending a page leaves existing placements stable, unlike balanced CSS columns.
 */
export function useMasonryGrid<T extends HTMLElement>(children: ReactNode, enabled = true) {
  const grid = useRef<T>(null);
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    if (!enabled) {
      delete element.dataset.measured;
      for (const child of element.children) if (child instanceof HTMLElement) child.style.gridRowEnd = "";
      return;
    }
    if (typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const measure = () => {
      const cards = Array.from(element.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
      const gap = parseFloat(getComputedStyle(element).columnGap) || 0;
      const spans = cards.map(card => Math.ceil((card.firstElementChild?.getBoundingClientRect().height ?? 0) + gap));
      element.dataset.measured = "true";
      cards.forEach((card, index) => { card.style.gridRowEnd = `span ${Math.max(1, spans[index]!)}`; });
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(element);
    for (const card of element.children) if (card.firstElementChild) observer.observe(card.firstElementChild);
    measure();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [children, enabled]);
  return grid;
}
