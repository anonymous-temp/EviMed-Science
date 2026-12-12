import { useEffect, useRef } from "react";
import { useColorScheme } from "@/lib/colorScheme";
import { canPaintChart } from "./echartsBase";
import { TopicNebulaScene } from "./map/TopicNebulaScene";
import type { CloudTopic } from "./wordCloudOption";

/**
 * Interactive cosmic orbital constellation for memory topics (`[data-chart="topic-cloud"]`).
 *
 * Replaces the legacy flat tilted word cloud with a Retina Canvas2D celestial orbital system matching
 * the Star Ring and Relation Constellation. Keeps the exact `<figure data-chart="topic-cloud">` and
 * `role="img"` accessibility contract; non-canvas environments render the fallback caption while the
 * ranked list beside it carries every topic action natively.
 */
export function WordCloud({
  topics,
  selected,
  onChoose,
  label,
  height,
  hoveredId = null,
  onHover,
  onDismiss,
  moving = true,
  hasOverlay = false,
}: {
  topics: readonly CloudTopic[];
  selected: string | null;
  onChoose: (id: string) => void;
  label: string;
  height?: number;
  hoveredId?: string | null;
  onHover?: (id: string | null) => void;
  onDismiss?: () => void;
  moving?: boolean;
  hasOverlay?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<TopicNebulaScene | null>(null);
  const callbacks = useRef({ onChoose, onHover, onDismiss });
  useEffect(() => { callbacks.current = { onChoose, onHover, onDismiss }; }, [onChoose, onHover, onDismiss]);
  const held = useRef({ topics, selected, hoveredId, moving, hasOverlay });
  useEffect(() => { held.current = { topics, selected, hoveredId, moving, hasOverlay }; }, [topics, selected, hoveredId, moving, hasOverlay]);
  const scheme = useColorScheme();
  const paintable = canPaintChart();

  useEffect(() => {
    if (!paintable || !host.current) return undefined;
    let made: TopicNebulaScene;
    try {
      made = new TopicNebulaScene(host.current, {
        onHover: (id) => callbacks.current.onHover?.(id),
        onChoose: (id) => callbacks.current.onChoose(id),
        onDismiss: () => callbacks.current.onDismiss?.(),
      });
    } catch {
      return undefined;
    }
    scene.current = made;
    const now = held.current;
    made.setMoving(now.moving);
    made.setTopics(now.topics, now.selected, now.hoveredId, now.hasOverlay);
    return () => { scene.current = null; made.dispose(); };
  }, [scheme, paintable]);

  useEffect(() => {
    scene.current?.setTopics(topics, selected, hoveredId, hasOverlay);
  }, [topics, selected, hoveredId, hasOverlay]);

  useEffect(() => {
    scene.current?.setMoving(moving);
  }, [moving]);

  return (
    <figure data-chart="topic-cloud" data-chart-words={topics.length} className="relative m-0 h-full w-full min-w-0">
      <div
        ref={host}
        role="img"
        aria-label={label}
        style={height ? { height } : undefined}
        className={height ? "relative w-full" : "absolute inset-0"}
      />
      {!paintable && <figcaption className="text-caption text-text-3">{topics.length} 个主题。</figcaption>}
    </figure>
  );
}
