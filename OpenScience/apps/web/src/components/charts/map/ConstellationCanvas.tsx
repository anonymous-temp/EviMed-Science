import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { markKindWord, REASON_TEXT } from "@/components/memory/map/mapModel";
import { useColorScheme } from "@/lib/colorScheme";
import { formatDay } from "@/lib/format";
import type { MapEdge, MapNode, MapReason } from "@/lib/memoryMapClient";
import { edgeWords } from "./graphOption";
import { ConstellationScene, type ConstellationData } from "./ConstellationScene";

export interface ConstellationHandle {
  zoomBy: (factor: number) => void;
  resetView: () => void;
}

/**
 * Retina Canvas2D cosmic constellation host for the 「关系」 observatory view.
 * Mirrors `RingCanvas`'s visual grammar: seamless page ground, live token palette rebuilt on scheme change,
 * clamped glass hover tooltip, smooth focus camera push-in, and empty-space dismiss.
 */
export function ConstellationCanvas({
  handle,
  data,
  byId,
  moving = true,
  label,
  onOpenNode,
  onFocusNode,
  onPickEdge,
  onDismiss,
  describeNode,
  describeEdge,
}: {
  handle: Ref<ConstellationHandle>;
  data: ConstellationData;
  byId: ReadonlyMap<string, MapNode>;
  moving?: boolean;
  label: string;
  onOpenNode: (node: MapNode) => void;
  onFocusNode: (node: MapNode) => void;
  onPickEdge: (edge: MapEdge | null) => void;
  onDismiss?: () => void;
  describeNode?: (node: MapNode) => { title: string; facts: string[] } | null;
  describeEdge?: (edge: MapEdge) => { title: string; facts: string[] } | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const scene = useRef<ConstellationScene | null>(null);
  const [hoveredNode, setHoveredNode] = useState<MapNode | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<MapEdge | null>(null);
  const callbacks = useRef({ onOpenNode, onFocusNode, onPickEdge, onDismiss });
  useEffect(() => { callbacks.current = { onOpenNode, onFocusNode, onPickEdge, onDismiss }; }, [onOpenNode, onFocusNode, onPickEdge, onDismiss]);
  const held = useRef({ data, moving });
  useEffect(() => { held.current = { data, moving }; }, [data, moving]);
  const scheme = useColorScheme();

  useEffect(() => {
    if (!host.current) return undefined;
    const place = (x: number, y: number) => {
      const box = host.current;
      const el = tip.current;
      if (!box || !el) return;
      const pad = 12;
      const tipW = el.offsetWidth || 240;
      const tipH = el.offsetHeight || 56;
      const left = x + 16 + tipW > box.clientWidth - pad ? Math.max(pad, x - tipW - 14) : Math.max(pad, x + 16);
      const top = y + 14 + tipH > box.clientHeight - pad ? Math.max(pad, y - tipH - 12) : Math.max(pad, y + 14);
      el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    };
    const made = new ConstellationScene(host.current, {
      onHoverNode: (node, x, y) => { setHoveredNode(node); if (node) place(x, y); },
      onHoverEdge: (edge, x, y) => { setHoveredEdge(edge); if (edge) place(x, y); },
      onMove: place,
      onOpenNode: (node) => callbacks.current.onOpenNode(node),
      onFocusNode: (node) => callbacks.current.onFocusNode(node),
      onPickEdge: (edge) => callbacks.current.onPickEdge(edge),
      onDismiss: () => callbacks.current.onDismiss?.(),
    });
    scene.current = made;
    made.setData(held.current.data);
    made.setMoving(held.current.moving);
    return () => { scene.current = null; setHoveredNode(null); setHoveredEdge(null); made.dispose(); };
  }, [scheme]);

  useEffect(() => { scene.current?.setData(data); }, [data]);
  useEffect(() => { scene.current?.setMoving(moving); }, [moving]);
  useImperativeHandle(handle, () => ({
    zoomBy: (factor) => scene.current?.zoomBy(factor),
    resetView: () => scene.current?.resetView(),
  }), []);

  const tipContent = (() => {
    if (hoveredNode && hoveredNode.id !== data.selected) {
      if (describeNode) return describeNode(hoveredNode);
      const day = hoveredNode.at ? formatDay(hoveredNode.at) : "";
      const why = hoveredNode.state === "check"
        ? REASON_TEXT[hoveredNode.reason as MapReason] ?? "需要看一眼"
        : hoveredNode.state === "replaced" ? "已被后来的说法替代" : "";
      return {
        title: hoveredNode.label,
        facts: [markKindWord(hoveredNode) || (hoveredNode.type === "project" ? "项目" : ""), day, why].filter(Boolean),
      };
    }
    if (hoveredEdge) {
      if (describeEdge) return describeEdge(hoveredEdge);
      const from = byId.get(hoveredEdge.from)?.label ?? "";
      const to = byId.get(hoveredEdge.to)?.label ?? "";
      return { title: edgeWords(hoveredEdge, from, to), facts: ["点击可标记关联是否有误"] };
    }
    return null;
  })();

  return (
    <figure data-chart="relations" className="m-0 h-full w-full min-w-0">
      <div ref={host} role="img" aria-label={label} className="absolute inset-0" />
      <div ref={tip} className="pointer-events-none absolute left-0 top-0 z-popover max-w-xs" aria-hidden="true">
        {tipContent && (
          <div className="rounded border border-faint bg-star-panel px-3 py-2 shadow-e2 backdrop-blur-md">
            <div className="text-ui text-text">{tipContent.title}</div>
            {tipContent.facts.length > 0 && <div className="mt-0.5 text-caption text-text-3">{tipContent.facts.join(" · ")}</div>}
          </div>
        )}
      </div>
    </figure>
  );
}
