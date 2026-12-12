// Lock-order extraction for the control plane (R-INV, INV-33).
//
// Finds every place `apps/server/src` takes a lock and the order a code path takes them in:
//   - `pg_advisory_xact_lock(...)` / `pg_advisory_lock(...)`: class `advisory:<static prefix of the key>`;
//   - `SELECT … FOR UPDATE | FOR NO KEY UPDATE | FOR SHARE`: class `row:<table>` (the last FROM/JOIN table before it);
//   - `withProjectStorageMutation(…)`: class `mutex:project-storage`, or `mutex:ledger-files` for the run ledger's disk lock
//     (`diskLock` in agentRuns.mjs writeNextLedger) — an in-process promise chain (security.mjs), which never times out;
// inside one database transaction callback (`.transaction(async (client) => { … })`) or, for session-level advisory
// locks, inside the enclosing function. A helper of the same file called inside a span contributes its own locks at
// the call site (one level). Every ordered pair of distinct classes in one span is an edge "held A, then waited for B";
// a cycle in that graph is two code paths that can each hold what the other waits for.
//
// It is a static reading, so it states its limits: locks taken through another module's function (one level of
// same-file helpers only), keys built entirely at run time (class `advisory:<dynamic>`), and table-level ordering
// (two rows of one table, taken in an order the code does not fix) are reported separately, never silently dropped.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

/** Masks comments and string/template bodies with spaces (keeping offsets and newlines), so braces count only code.
 *  Template `${…}` expressions stay code. Returns the masked text and the string spans with their raw text.
 *  @param {string} text */
export function maskSource(text) {
  const out = text.split("");
  /** @type {{ start: number, end: number }[]} */
  const strings = [];
  /** @type {string[]} */
  const stack = []; // "`" inside a template, "{" inside a template expression
  let i = 0;
  const blank = (/** @type {number} */ from, /** @type {number} */ to) => { for (let k = from; k < to; k += 1) if (out[k] !== "\n") out[k] = " "; };
  while (i < text.length) {
    const ch = text[i];
    const top = stack.at(-1);
    if (top === "`") {
      const start = i;
      while (i < text.length && text[i] !== "`" && !(text[i] === "$" && text[i + 1] === "{")) i += text[i] === "\\" ? 2 : 1;
      blank(start, i);
      strings.push({ start, end: i });
      if (text[i] === "`") { stack.pop(); i += 1; } else if (text[i] === "$") { stack.push("{"); i += 2; }
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") { const end = text.indexOf("\n", i); blank(i, end < 0 ? text.length : end); i = end < 0 ? text.length : end; continue; }
    if (ch === "/" && text[i + 1] === "*") { const end = text.indexOf("*/", i + 2); blank(i, end < 0 ? text.length : end + 2); i = end < 0 ? text.length : end + 2; continue; }
    if (ch === "'" || ch === '"') {
      const start = i + 1;
      i += 1;
      while (i < text.length && text[i] !== ch && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
      blank(start, i);
      strings.push({ start, end: i });
      i += 1;
      continue;
    }
    if (ch === "`") { stack.push("`"); i += 1; continue; }
    if (ch === "{" && top === "{") { stack.push("{"); i += 1; continue; }
    if (ch === "}" && top === "{") { stack.pop(); i += 1; continue; }
    i += 1;
  }
  return { masked: out.join(""), strings };
}

/** Offset of the brace matching the `{` at `open` in masked text. @param {string} masked @param {number} open */
function matchBrace(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i += 1) {
    if (masked[i] === "{") depth += 1;
    else if (masked[i] === "}") { depth -= 1; if (depth === 0) return i; }
  }
  return masked.length;
}

const LOCK_SQL = /pg_advisory_xact_lock|pg_advisory_lock\b|FOR\s+(?:NO\s+KEY\s+)?UPDATE|FOR\s+SHARE/g;

/** Lock acquisitions in [from, to), in textual order. @param {string} text @param {string} masked @param {number} from @param {number} to */
function locksIn(text, masked, from, to) {
  /** @type {{ at: number, cls: string }[]} */
  const found = [];
  const region = text.slice(from, to);
  for (const match of region.matchAll(LOCK_SQL)) {
    const at = from + match.index;
    if (masked[at] !== " ") continue; // a lock keyword in code, not in SQL text: not a lock
    if (/advisory/.test(match[0])) {
      const tail = text.slice(at, at + 400);
      const literal = tail.match(/hashtext(?:extended)?\('([^']+)'/);
      let key = literal?.[1] ?? null;
      if (!key) {
        const param = tail.match(/\[\s*(`[^`]*`|"[^"]*"|'[^']*'|[A-Za-z_$][\w$.]*)/);
        const raw = param?.[1] ?? "";
        key = /^[`"']/.test(raw) ? raw.slice(1).split("${")[0].replace(/[`"']$/, "") : raw ? `<${raw}>` : "<dynamic>";
      }
      found.push({ at, cls: `advisory:${key || "<dynamic>"}` });
    } else {
      const before = text.slice(Math.max(0, at - 600), at);
      const tables = [...before.matchAll(/\b(?:FROM|JOIN|UPDATE)\s+([a-z_]+\.[a-z_]+|[a-z_]+)/gi)];
      found.push({ at, cls: `row:${tables.at(-1)?.[1] ?? "<unknown>"}` });
    }
  }
  for (const match of region.matchAll(/withProjectStorageMutation\(/g)) {
    const at = from + match.index;
    if (masked[at] === " ") continue;
    const argument = text.slice(at + match[0].length).match(/^\s*([A-Za-z_$][\w$]*)/)?.[1] ?? "<expression>";
    found.push({ at, cls: argument === "diskLock" ? "mutex:ledger-files" : "mutex:project-storage" });
  }
  return found.sort((a, b) => a.at - b.at);
}

/** Named functions and methods of a file with their body span. @param {string} masked */
function functionsOf(masked) {
  /** @type {Map<string, { start: number, end: number }>} */
  const functions = new Map();
  const pattern = /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?(?:function\s+([A-Za-z_$#][\w$]*)|(#?[A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{)/g;
  for (const match of masked.matchAll(pattern)) {
    const name = match[1] ?? match[2];
    if (!name || ["if", "for", "while", "switch", "catch", "return"].includes(name)) continue;
    const open = masked.indexOf("{", match.index + match[0].length - 1);
    if (open < 0) continue;
    functions.set(name, { start: open, end: matchBrace(masked, open) });
  }
  return functions;
}

/** @param {string} text @param {number} at */
const lineOf = (text, at) => text.slice(0, at).split("\n").length;

/**
 * @param {string} srcDir
 * @returns {Promise<{ spans: { file: string, line: number, locks: { cls: string, line: number }[] }[], edges: Map<string, { from: string, to: string, sites: string[] }>, cycles: string[][], sameClass: string[] }>}
 */
export async function lockOrder(srcDir) {
  const files = (await readdir(srcDir)).filter((name) => name.endsWith(".mjs")).sort();
  /** @type {{ file: string, line: number, locks: { cls: string, line: number }[] }[]} */
  const spans = [];
  for (const file of files) {
    const text = await readFile(path.join(srcDir, file), "utf8");
    if (!/pg_advisory|FOR\s+(?:NO\s+KEY\s+)?UPDATE|FOR\s+SHARE|withProjectStorageMutation\(/.test(text)) continue;
    const { masked } = maskSource(text);
    const functions = functionsOf(masked);
    /** Locks a same-file helper takes, by name. */
    const helperLocks = new Map([...functions].map(([name, span]) => [name, locksIn(text, masked, span.start, span.end)]));
    /** @param {number} from @param {number} to */
    const withHelpers = (from, to) => {
      const own = locksIn(text, masked, from, to);
      for (const match of masked.slice(from, to).matchAll(/(?:this\.)?(#?[A-Za-z_$][\w$]*)\s*\(/g)) {
        const name = match[1];
        const helper = helperLocks.get(name);
        const span = functions.get(name);
        const at = from + match.index;
        if (!helper?.length || !span || (at >= span.start && at <= span.end)) continue;
        for (const lock of helper) own.push({ at, cls: lock.cls });
      }
      return own.sort((a, b) => a.at - b.at);
    };
    // Transaction callbacks.
    for (const match of masked.matchAll(/\.transaction\(/g)) {
      const arrow = masked.indexOf("=>", match.index);
      const open = masked.indexOf("{", arrow);
      if (arrow < 0 || open < 0 || open - match.index > 200 || masked.slice(arrow + 2, open).trim() !== "") continue;
      const close = matchBrace(masked, open);
      const locks = withHelpers(open, close);
      if (locks.length) spans.push({ file, line: lineOf(text, match.index), locks: locks.map((lock) => ({ cls: lock.cls, line: lineOf(text, lock.at) })) });
    }
    // Session-level advisory locks and the project storage mutex hold across the enclosing function.
    for (const [name, span] of functions) {
      const body = text.slice(span.start, span.end);
      if (!/pg_advisory_lock\b/.test(body)) continue;
      const locks = withHelpers(span.start, span.end);
      if (locks.length > 1) spans.push({ file: `${file}#${name}`, line: lineOf(text, span.start), locks: locks.map((lock) => ({ cls: lock.cls, line: lineOf(text, lock.at) })) });
    }
    // A project-storage critical section that itself opens a database transaction.
    for (const match of masked.matchAll(/withProjectStorageMutation\(/g)) {
      const arrow = masked.indexOf("=>", match.index);
      const open = masked.indexOf("{", arrow);
      // A block body only: `() => expression` holds the mutex for that one expression, which takes no other lock here.
      if (arrow < 0 || open < 0 || open - match.index > 200 || masked.slice(arrow + 2, open).trim() !== "") continue;
      const close = matchBrace(masked, open);
      const inner = withHelpers(open, close);
      const own = locksIn(text, masked, match.index, open)[0] ?? { cls: "mutex:project-storage" };
      if (inner.length) spans.push({ file, line: lineOf(text, match.index), locks: [{ cls: own.cls, line: lineOf(text, match.index) }, ...inner.map((lock) => ({ cls: lock.cls, line: lineOf(text, lock.at) }))] });
    }
  }
  /** @type {Map<string, { from: string, to: string, sites: string[] }>} */
  const edges = new Map();
  /** @type {string[]} */
  const sameClass = [];
  for (const span of spans) {
    for (let i = 0; i < span.locks.length; i += 1) {
      for (let j = i + 1; j < span.locks.length; j += 1) {
        const a = span.locks[i].cls;
        const b = span.locks[j].cls;
        if (a === b) {
          if (a.startsWith("advisory:") || a.startsWith("mutex:")) sameClass.push(`${span.file}:${span.locks[i].line}→${span.locks[j].line} ${a} twice`);
          continue;
        }
        const key = `${a}\0${b}`;
        const edge = edges.get(key) ?? { from: a, to: b, sites: [] };
        edge.sites.push(`${span.file}:${span.locks[i].line}→${span.locks[j].line}`);
        edges.set(key, edge);
      }
    }
  }
  // Every elementary cycle of length 2, and longer ones by DFS from each node (the graph is small).
  /** @type {Map<string, string[]>} */
  const next = new Map();
  for (const edge of edges.values()) next.set(edge.from, [...(next.get(edge.from) ?? []), edge.to]);
  /** @type {string[][]} */
  const cycles = [];
  const seenCycle = new Set();
  const nodes = [...next.keys()].sort();
  for (const start of nodes) {
    /** @param {string} node @param {string[]} pathSoFar */
    const walk = (node, pathSoFar) => {
      if (pathSoFar.length > 6) return;
      for (const to of next.get(node) ?? []) {
        if (to === start) {
          const cycle = [...pathSoFar];
          const canonical = [...cycle].sort().join("|");
          if (!seenCycle.has(canonical)) { seenCycle.add(canonical); cycles.push(cycle); }
        } else if (!pathSoFar.includes(to) && to > start) walk(to, [...pathSoFar, to]);
      }
    };
    walk(start, [start]);
  }
  return { spans, edges, cycles, sameClass };
}

/** The sites of the edges a cycle is made of. @param {Awaited<ReturnType<typeof lockOrder>>} order @param {string[]} cycle */
export function cycleSites(order, cycle) {
  return cycle.map((from, index) => {
    const to = cycle[(index + 1) % cycle.length];
    return `${from} → ${to}: ${order.edges.get(`${from}\0${to}`)?.sites.slice(0, 3).join(", ")}`;
  });
}
