import type { EvimedSearchDetail } from "@/lib/evimedSearchClient";

/** Typography only: upstream plain text has no bibliography targets or retained sup markup. */
export function readerCitationParts(text: string): { text: string; citation: boolean }[] {
  const parts: { text: string; citation: boolean }[] = [];
  let cursor = 0, scanned = 0, bracketDepth = 0;
  for (const match of text.matchAll(/\[[1-9]\d{0,2}\]/g)) {
    const start = match.index!, end = start + match[0].length;
    for (let index = scanned; index < start; index++) {
      if (text[index] === "\\") { index++; continue; }
      if (text[index] === "[") bracketDepth++;
      if (text[index] === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    }
    scanned = end;
    const before = text.slice(0, start), after = text.slice(end);
    const line = before.slice(before.lastIndexOf("\n") + 1);
    // Keep bibliography labels, nested brackets, links, URLs and numeric expressions literal.
    // Lists/ranges such as [1, 2] or [1–3] are intentionally not inferred as references.
    if (bracketDepth || before.endsWith("\\") || !line.replace(/\[[1-9]\d{0,2}\]/g, "").trim()
      || /[\d=+*/]$/.test(before) || /^[\](]/.test(after)
      || /^\[(?![1-9]\d{0,2}\])/.test(after) || /(?:https?:\/\/|www\.)\S*$/i.test(line)) continue;
    const previousLabel = before.match(/\[([^\]]*)\]$/)?.[1];
    if (previousLabel !== undefined && !/^[1-9]\d{0,2}$/.test(previousLabel)) continue;
    if (start > cursor) parts.push({ text: text.slice(cursor, start), citation: false });
    parts.push({ text: match[0], citation: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), citation: false });
  return parts;
}

export function normalizedSearchFact(value: string): string {
  const text = value.replace(/\s+/g, " ").trim();
  return /^(unknown|null|undefined|n\/?a|--|暂无(?:数据|信息|内容)?)$/i.test(text) ? "" : text;
}

export function searchDetailFacts(detail: EvimedSearchDetail) {
  const seen = new Set([normalizedSearchFact(detail.title)]);
  return [
    { label: "来源", value: detail.source },
    // Prefer the upstream field's label over the fallback subtitle label.
    ...detail.metadata,
    { label: "DOI", value: detail.doi ?? "" },
    { label: "补充信息", value: detail.subtitle },
  ].filter((fact) => {
    const key = normalizedSearchFact(fact.value);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Only expose explicit structured-abstract labels; never infer or rewrite clinical prose. */
export function structuredAbstract(text: string): { title: string; text: string }[] | null {
  const headings = /(?:^|(?<=[.!?。；;])\s+)(Background|Introduction|Objectives?|Purpose|Aims?|Methods?|Materials and Methods|Results?|Discussion|Conclusions?|背景|目的|方法|结果|结论)(?:[ \t]*[:：][ \t]*|[ \t]*\r?\n)/gim;
  const matches = [...text.matchAll(headings)];
  if (matches.length < 2 || text.slice(0, matches[0].index).trim()) return null;
  if (new Set(matches.map(match => match[1].toLowerCase())).size !== matches.length) return null;
  const parts = matches.map((match, index) => ({
    title: match[1],
    text: text.slice(match.index! + match[0].length, matches[index + 1]?.index ?? text.length).trim(),
  }));
  return parts.every(part => part.text) ? parts : null;
}
