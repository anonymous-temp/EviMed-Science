import { useMemo, useState } from "react";
import { Compass, Search, X } from "lucide-react";
import { Drawer } from "@/components/ui/Drawer";
import { EmptyState } from "@/components/cards/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { Tag } from "@/components/ui/Tag";
import type { EvidenceCardEvent } from "@/lib/evimedEvidenceCardsClient";

export interface EvidenceCardClueDrawerProps {
  open: boolean;
  onClose: () => void;
  events: readonly EvidenceCardEvent[];
  statusText: string;
  active: boolean;
}

function formatEventClock(raw: string): string {
  if (!raw) return "";
  const match = raw.match(/\b(\d{2}:\d{2}:\d{2})\b/);
  if (match) return match[1];
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleTimeString("zh-CN", { hour12: false });
}

/**
 * Slide-over timeline drawer listing live and completed evidence-clue discovery events.
 */
export function EvidenceCardClueDrawer({
  open,
  onClose,
  events,
  statusText,
  active,
}: EvidenceCardClueDrawerProps) {
  const [query, setQuery] = useState("");

  const filteredEvents = useMemo(() => {
    const clean = query.trim().toLowerCase();
    const list = [...events].reverse();
    if (!clean) return list;
    return list.filter((item) =>
      `${item.system} ${item.message} ${item.status} ${item.time}`.toLowerCase().includes(clean),
    );
  }, [events, query]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="线索发现过程"
      description={`共记录 ${events.length} 条检索与分析轨迹`}
      widthClassName="max-w-2xl"
    >
      <div className="space-y-4">
        <div className="evidence-cards-clue-banner flex flex-wrap items-center justify-between gap-2 rounded-panel border border-border px-4 py-3">
          <div className="flex items-center gap-2 text-ui text-text">
            {active && <span className="evidence-cards-live-dot" aria-hidden="true" />}
            <span className="font-semibold">{statusText || (active ? "正在持续检索证据线索" : "检索轨迹已同步")}</span>
          </div>
          <span className="text-caption text-text-3">最新轨迹排在顶部</span>
        </div>

        <div className="relative flex items-center">
          <Search size={16} className="pointer-events-none absolute left-3 text-text-3" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !query || event.nativeEvent.isComposing) return;
              event.preventDefault(); event.stopPropagation(); setQuery("");
            }}
            placeholder="搜索线索内容、检索阶段或系统名称"
            aria-label="搜索线索内容"
            className="evidence-cards-search-input h-control w-full bg-surface pl-9 pr-9 text-ui text-text placeholder:text-text-3 focus:outline-none"
          />
          {query && (
            <div className="absolute right-1">
              <IconButton icon={X} label="清除搜索" size="sm" onClick={() => setQuery("")} />
            </div>
          )}
        </div>

        {filteredEvents.length === 0 ? (
          <EmptyState
            icon={Compass}
            title={query ? "没有匹配的线索记录" : "暂无线索发现轨迹"}
            reason={query ? "可以尝试更换关键词或清空搜索条件。" : "任务启动后，检索方向、文献筛选和证据提炼过程会实时显示在这里。"}
          />
        ) : (
          <ol className="space-y-3">
            {filteredEvents.map((event, index) => (
              <li
                key={`${event.time}-${event.system}-${index}`}
                className="rounded-panel border border-border bg-surface px-4 py-3 shadow-e1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag tone={event.status === "failed" ? "safety" : event.status === "running" ? "accent" : "neutral"}>
                      {event.system || "线索检索"}
                    </Tag>
                    {event.status && (
                      <span className="text-caption text-text-3">{event.status}</span>
                    )}
                  </div>
                  {event.time && (
                    <time className="font-mono text-caption text-text-3" dateTime={event.time}>
                      {formatEventClock(event.time)}
                    </time>
                  )}
                </div>
                <p className="mt-2 whitespace-pre-wrap break-words text-ui leading-relaxed text-text">
                  {event.message || "正在处理当前检索步骤"}
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Drawer>
  );
}
