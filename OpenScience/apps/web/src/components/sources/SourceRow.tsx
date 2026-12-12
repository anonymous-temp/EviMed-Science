import { Link } from "react-router";
import { Square, SquareCheck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { ListRow } from "@/components/ui/ListRow";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import { formatDay } from "@/lib/format";
import { sourceFailureMessage, type SourcePassage, type SourceRecord } from "@/lib/sourceClient";
import { useOperator } from "@/lib/useOperator";
import { AppliesTo } from "./AppliesTo";
import { KIND_LABEL, RETRYABLE, highlightParts, isReading, isUsable, kindIcon, metaLine, stateLabel } from "./sourceView";

/**
 * What one can do to a document, in the order a menu offers it: read it again (a saved page, or one that did not read), settle a suspected
 * duplicate, delete. Where it takes effect is its own control (`AppliesTo`), not an entry of the menu. The row's 「⋯」 and the reader
 * page's carry the same entries, so they cannot disagree.
 */
export function sourceMenuItems(source: SourceRecord, {
  duplicate, busy, onRetry, onDuplicates, onDelete,
}: {
  duplicate: boolean; busy: boolean;
  onRetry: () => void; onDuplicates?: () => void; onDelete: () => void;
}): MenuEntry[] {
  const link = source.display.origin === "link";
  const items: MenuEntry[] = [
    ...(link || RETRYABLE.includes(source.payload.status) ? [{ label: "重新读取", onSelect: onRetry }] : []),
    ...(duplicate && onDuplicates ? [{ label: "处理疑似重复", onSelect: onDuplicates }] : []),
    "separator",
    { label: "删除", onSelect: onDelete, destructive: true },
  ];
  return items.map((item) => item === "separator" || "heading" in item ? item : { ...item, disabled: busy });
}

/**
 * One document, as a list row: what it is called, one line of what it says, and under it what it is, how long, where it came from and
 * where it takes effect (「生效于 所有项目」, which is the press that changes it); the day it arrived at the end. The whole row is a link to
 * the document's own address (`to`), so it opens in a new tab and keeps its address; `onOpen` runs as it is followed, which is where the
 * list keeps its place. A state is said only while the document cannot be used yet (「正在读取」, a few seconds) or could not be read
 * (「没能读取 · 重试」), in the line where what it says would be.
 *
 * When the list's search matched inside the document's own text, the matches are under the row, grouped under their
 * document: each is the page it is on and one line around the match, with what was typed marked, and is a link that opens
 * the document at that page (`passageTo`).
 */
export function SourceRow({ source, busy, labels, to, onOpen, current = false, variant = "row", passages = [], query = "", passageTo, selected, onSelect, onRetry, onApplies, onDelete }: {
  source: SourceRecord;
  busy: boolean;
  /** The names the account's projects are read by, for saying where the document takes effect. */
  labels: ReadonlyMap<string, string>;
  /** The document's address. */
  to: string;
  onOpen?: () => void;
  /** The document open in the pane beside the list. */
  current?: boolean;
  /** Row layout for split rails, or standalone optical glass card for the full-width gallery wall. */
  variant?: "row" | "card";
  selected?: boolean;
  onSelect?: () => void;
  /** Where the search matched inside the document's text, when it did. */
  passages?: readonly SourcePassage[];
  /** What was typed, for marking the match in each line. */
  query?: string;
  /** The address of the document opened at a passage. */
  passageTo?: (passage: SourcePassage) => string;
  onRetry: () => void;
  onApplies: () => void;
  onDelete: () => void;
}) {
  const { display } = source;
  const Icon = kindIcon(display.kind);
  const menu = sourceMenuItems(source, { duplicate: false, busy, onRetry, onDelete });
  if (variant === "card") {
    return (
      <li
        data-kb-card=""
        data-selected={selected ? "true" : undefined}
        className={cn("kb-doc-card relative isolate flex min-w-0 flex-col rounded-panel p-5", (selected || current) && "bg-accent-soft")}
      >
        <div className="relative z-sticky mb-3 flex items-center justify-between gap-2">
          <span data-kb-kind-pill={display.kind} className="inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-caption">
            <Icon size={16} aria-hidden="true" />
            <span>{KIND_LABEL[display.kind] ?? "资料"}</span>
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <span className="mr-1 text-caption tabular-nums text-text-3">{formatDay(source.createdAt)}</span>
            {onSelect && (
              <IconButton
                icon={selected ? SquareCheck : Square}
                size="sm"
                label={`选择“${display.title}”`}
                role="checkbox"
                aria-checked={selected === true}
                disabled={!isUsable(source)}
                onClick={onSelect}
                className={cn("z-sticky", selected && "text-accent")}
              />
            )}
            <Menu label={`“${display.title}”的操作`} items={menu} />
          </div>
        </div>
        <Link
          to={to}
          onClick={onOpen}
          data-row-title=""
          className="min-w-0 rounded text-left text-body font-semibold leading-snug text-text after:absolute after:inset-0 after:rounded-panel after:content-['']"
        >
          <Tooltip content={display.title} kind="label" whenTruncated>
            <span className="line-clamp-2 break-words">{display.title}</span>
          </Tooltip>
        </Link>
        <div className="pointer-events-none relative z-page mt-2 flex-1 text-ui leading-relaxed text-text-2 [&_:is(a,button)]:pointer-events-auto">
          <SourceLine source={source} busy={busy} onRetry={onRetry} multiline />
          {passages.length > 0 && (
            <ul aria-label="正文里的匹配" className="mt-2.5 space-y-1.5 border-t border-border pt-2">
              {passages.map((passage) => (
                <li key={`${passage.start}:${passage.end}`} className="relative z-sticky flex min-w-0 gap-2 text-caption">
                  {passageTo ? (
                    <Link to={passageTo(passage)} onClick={onOpen} className="flex min-w-0 gap-2 rounded text-text-2 hover:text-text">
                      <PassageLine passage={passage} query={query} />
                    </Link>
                  ) : <PassageLine passage={passage} query={query} />}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="pointer-events-none relative z-sticky mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-caption text-text-3 [&_:is(a,button)]:pointer-events-auto">
          <span className="min-w-0 truncate">{metaLine(source)}</span>
          <AppliesTo source={source} labels={labels} disabled={busy} onOpen={onApplies} />
        </div>
      </li>
    );
  }
  return (
    <ListRow
      className="kb-source-row"
      leading={onSelect ? <IconButton icon={selected ? SquareCheck : Square} size="sm" label={`选择“${display.title}”`}
        role="checkbox" aria-checked={selected === true} disabled={!isUsable(source)} onClick={onSelect} className="z-sticky" />
        : <span data-kb-kind-icon={display.kind} className="grid h-8 w-8 place-items-center rounded-lg bg-surface-2 text-text-3"><Icon size={16} aria-hidden="true" /></span>}
      selected={selected || current}
      title={
        <span className="flex min-w-0 items-center gap-2">
          {onSelect && (
            <span aria-hidden="true" data-kb-kind-icon={display.kind} className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg">
              <Icon size={16} />
            </span>
          )}
          <Tooltip content={display.title} kind="label" whenTruncated><span className="block min-w-0 truncate">{display.title}</span></Tooltip>
        </span>
      }
      to={to}
      onOpen={onOpen}
      meta={<>
        <SourceLine source={source} busy={busy} onRetry={onRetry} />
        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span className="min-w-0 truncate">{metaLine(source)}</span>
          <AppliesTo source={source} labels={labels} disabled={busy} onOpen={onApplies} />
        </span>
        {passages.length > 0 && (
          <ul aria-label="正文里的匹配" className="mt-1 space-y-0.5">
            {passages.map((passage) => (
              <li key={`${passage.start}:${passage.end}`} className="relative z-sticky flex min-w-0 gap-2">
                {passageTo ? (
                  <Link to={passageTo(passage)} onClick={onOpen} className="flex min-w-0 gap-2 rounded text-text-2 hover:text-text">
                    <PassageLine passage={passage} query={query} />
                  </Link>
                ) : <PassageLine passage={passage} query={query} />}
              </li>
            ))}
          </ul>
        )}
      </>}
      trailing={<span className="tabular-nums">{formatDay(source.createdAt)}</span>}
      menu={<Menu label={`“${display.title}”的操作`} items={menu} />}
    />
  );
}

/**
 * The row's second line: where a state is said, or one line of what the document says once it has been understood.
 * Nothing at all for a usable document that has no understanding (an image, a document still being understood).
 */
function SourceLine({ source, busy, onRetry, multiline = false }: { source: SourceRecord; busy: boolean; onRetry: () => void; multiline?: boolean }) {
  // `/api/me` is read once and shared, so a row asking costs nothing more.
  const operator = useOperator();
  const label = stateLabel(source);
  if (isReading(source)) return <span className="block text-text-3">正在读取</span>;
  if (label === "没能读取" || label === "部分无法读取") {
    const failed = label === "没能读取";
    const failure = source.payload.error;
    // The code is the handle support searches on: an operator gets it after the sentence, a researcher only the sentence.
    const reason = failed ? sourceFailureMessage(failure) : null;
    const tooltip = reason && operator && failure ? `${reason}（${failure.code}）` : reason ?? undefined;
    return (
      <span className={cn("flex items-center gap-1", failed ? "text-danger" : "text-warn")}>
        {tooltip ? <Tooltip content={tooltip}><span>{label}</span></Tooltip> : <span>{label}</span>}
        <span aria-hidden="true">·</span>
        <Button variant="text" size="sm" destructive={failed} disabled={busy} aria-label={`重新读取“${source.display.title}”`} onClick={onRetry} className="px-1">重试</Button>
      </span>
    );
  }
  if (label === "只保存原件") {
    const why = sourceFailureMessage(source.payload.original);
    return why ? <Tooltip content={why}><span className="block">{label}</span></Tooltip> : <span className="block">{label}</span>;
  }
  if (label) return <span className="block">{label}</span>;
  if (source.display.gist) return <span className={cn("block text-text-2", multiline ? "line-clamp-2" : "truncate")}>{source.display.gist}</span>;
  return null;
}

/** One match inside a document's text: the page, then the line around it with what was typed marked. */
function PassageLine({ passage, query }: { passage: SourcePassage; query: string }) {
  return (
    <>
      <span className="w-14 shrink-0 text-text-3 tabular-nums">{passage.page ? `第 ${passage.page} 页` : "正文"}</span>
      <span className="min-w-0 truncate">
        {highlightParts(passage.snippet, query).map((part, index) => (
          part.match ? <span key={index} className="bg-highlight text-text">{part.text}</span> : <span key={index}>{part.text}</span>
        ))}
      </span>
    </>
  );
}
