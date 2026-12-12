// What DeepSeek's OCR answer becomes as a document's text: deterministic code over a closed token grammar and simple HTML
// table markup, never over the language of the page.
//
// - `rich_layout_recognition` prefixes every block with `<｜ref｜>kind<｜/ref｜><｜box｜>[[x1,y1,x2,y2]]<｜/box｜>` and one
//   space (fullwidth bars, 0–1000 coordinates; recorded 2026-12-12, test/fixtures/deepseek-ocr). The prefix is where a block
//   sits on the page, not what the page says, so it is taken out and nothing else is touched.
// - Both purposes write a table as HTML (`<table><tr><td>…`). The knowledge base locates tables in Markdown pipe syntax and
//   states an HTML table as `unextracted` (`html_table`, `@evimed/domain` sourceMaterials.mjs) rather than guess its spans. A
//   table that pipe syntax can say exactly — rows of plain cells, the same count in every row, no `rowspan` or `colspan`, no
//   markup, line break or backslash inside a cell — is rewritten as a pipe table, set off by blank lines, whose cells are the
//   same text less the whitespace at their ends (a `|` in a cell escaped as `\|`, which the reader takes back); its first row
//   is the header, as a pipe table must have one. Any other table is left exactly as DeepSeek wrote it.
// - Pages are joined with a blank line, each page's span recorded as it is written (the page map quotations take their page
//   from). A page DeepSeek stopped at its output limit (`finish_reason: "length"`) keeps its text and is marked `truncated`.

/** A layout prefix: the block's kind and/or its boxes, and the one space DeepSeek writes after it. */
const LAYOUT_TOKEN = /(?:<｜ref｜>[^<｜\n]*<｜\/ref｜>(?:<｜box｜>\[[[\]\d,.\s]*\]<｜\/box｜>)?|<｜box｜>\[[[\]\d,.\s]*\]<｜\/box｜>) ?/gu;
const TABLE = /<table\b[^>]*>([\s\S]*?)<\/table\s*>/giu;
const ROW = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/giu;
const CELL = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/giu;
const SPAN_ATTRIBUTE = /\b(?:rowspan|colspan)\s*=/iu;

/**
 * The text with every layout prefix taken out. Text outside the prefixes is returned unchanged, character for character.
 * @param {string} text @returns {string}
 */
export function stripLayoutTokens(text) {
  return String(text ?? "").replace(LAYOUT_TOKEN, "");
}

/**
 * The rows of one table's inner HTML when pipe syntax can say it exactly, else null. Between the rows and between the cells
 * there may be nothing but whitespace: anything else is structure a pipe table would lose.
 * @param {string} inner @returns {string[][] | null}
 */
export function simpleTableRows(inner) {
  /** @type {string[][]} */
  const rows = [];
  let cursor = 0;
  for (const row of inner.matchAll(ROW)) {
    if (inner.slice(cursor, row.index).trim()) return null;
    cursor = (row.index ?? 0) + row[0].length;
    /** @type {string[]} */
    const cells = [];
    let cellCursor = 0;
    const body = row[1];
    for (const cell of body.matchAll(CELL)) {
      if (body.slice(cellCursor, cell.index).trim()) return null;
      cellCursor = (cell.index ?? 0) + cell[0].length;
      if (SPAN_ATTRIBUTE.test(cell[2])) return null;
      const content = cell[3].trim();
      if (/[<>\\\r\n]/u.test(content)) return null;
      cells.push(content);
    }
    if (body.slice(cellCursor).trim() || !cells.length) return null;
    rows.push(cells);
  }
  if (inner.slice(cursor).trim() || !rows.length) return null;
  if (rows.some((cells) => cells.length !== rows[0].length)) return null;
  return rows;
}

/** @param {string[]} cells */
const pipeRow = (cells) => `| ${cells.map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`;

/**
 * Every simple HTML table rewritten as a pipe table on lines of its own; every other table, and all other text, unchanged.
 * @param {string} text @returns {string}
 */
export function htmlTablesToPipeTables(text) {
  const value = String(text ?? "");
  return value.replace(TABLE, (match, inner, offset) => {
    const rows = simpleTableRows(inner);
    if (!rows) return match;
    const lines = [pipeRow(rows[0]), `| ${rows[0].map(() => "---").join(" | ")} |`, ...rows.slice(1).map(pipeRow)].join("\n");
    // A blank line on each side: a pipe table runs on while the next line holds a `|`, so a neighbouring block must not
    // touch it.
    const end = offset + match.length;
    const before = offset === 0 || value.slice(offset - 2, offset) === "\n\n" ? "" : value[offset - 1] === "\n" ? "\n" : "\n\n";
    const after = end === value.length || value.slice(end, end + 2) === "\n\n" ? "" : value[end] === "\n" ? "\n" : "\n\n";
    return `${before}${lines}${after}`;
  });
}

/**
 * One document's text and page map from DeepSeek's pages, in order.
 * @param {readonly { index: number, text: string, finishReason?: string }[]} pages
 * @param {{ layout?: boolean }} [options] `layout`: the answer of `rich_layout_recognition`, whose prefixes are taken out
 * @returns {{ text: string, pageMap: { page: number, start: number, end: number, status: "ok" | "empty" | "truncated" }[] }}
 */
export function ocrPagesToText(pages, { layout = false } = {}) {
  let text = "";
  /** @type {{ page: number, start: number, end: number, status: "ok" | "empty" | "truncated" }[]} */
  const pageMap = [];
  pages.forEach((page, position) => {
    const raw = String(page.text ?? "");
    const body = htmlTablesToPipeTables(layout ? stripLayoutTokens(raw) : raw);
    if (position) text += "\n\n";
    const start = text.length;
    text += body;
    const status = page.finishReason === "length" ? "truncated" : body.trim() ? "ok" : "empty";
    pageMap.push({ page: position + 1, start, end: text.length, status });
  });
  return { text, pageMap };
}
