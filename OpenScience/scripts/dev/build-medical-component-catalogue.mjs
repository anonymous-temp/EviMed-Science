#!/usr/bin/env node
/**
 * Build the data of the `medical-component-catalogue` core skill from a checkout of 书生·青囊's catalogue
 * (uni-medical/Sage-Med-Harness, CC0-1.0), keeping only the entries that passed its own screening.
 *
 * The catalogue describes 10 425 medical agent components (skills, MCP tools, CLIs, DSH plugins), each pinned to a
 * repository commit, and publishes a risk verdict, quality scores and an install check for every one. An entry is kept
 * when all of these hold — the same rule the community packs were taken under:
 *   - the risk verdict (market-user-cards.json) is 暂未发现风险;
 *   - the entry is `formal` (entry-index.json), not a `candidate`;
 *   - its install check (entry-qa-policy.json) found it eligible;
 *   - every quality score is at least 2 and their mean at least 3.0.
 *
 * Output: runtime/skills/core/medical-component-catalogue/data/catalogue.jsonl.gz (one JSON object a line, sorted by
 * id, gzip without a timestamp so the bytes are a function of the input) and data/catalogue.meta.json (the source commit,
 * the rule, the counts and the data file's sha256, which a test holds equal to the file).
 *
 * Usage: node scripts/dev/build-medical-component-catalogue.mjs <path to a Sage-Med-Harness checkout>
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.join(root, "runtime/skills/core/medical-component-catalogue/data");
const source = process.argv[2];
if (!source || !fs.existsSync(path.join(source, "data/entry-index.json"))) {
  process.stderr.write("usage: build-medical-component-catalogue.mjs <Sage-Med-Harness checkout>\n");
  process.exit(2);
}

const commit = spawnSync("git", ["-C", source, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("the checkout has no readable commit");
const read = (/** @type {string} */ file) => JSON.parse(fs.readFileSync(path.join(source, file), "utf8"));

const index = read("data/entry-index.json").entries;
const cards = new Map(read("integrations/shusheng-qingnang/data/market-user-cards.json").entries.map((/** @type {any} */ card) => [card.entryId, card]));
const qa = new Map(Object.values(read("data/entry-qa-policy.json").records).map((/** @type {any} */ row) => [String(row.stableId).toLowerCase(), row]));
/** @type {Map<string, any>} */
const standard = new Map();
for (const line of fs.readFileSync(path.join(source, "data/standardization/entries.jsonl"), "utf8").split("\n")) {
  if (!line.trim()) continue;
  const row = JSON.parse(line);
  standard.set(`${row.provider}\u0000${row.source_name}\u0000${row.type}`, row);
}

/** The install-check record of an entry: keyed by component, or component plus tool for an MCP tool. @param {any} entry */
function installCheck(entry) {
  const base = `entry:${String(entry.component_id).toLowerCase()}`;
  for (const key of [base, `${base}:${String(entry.selection ?? "").toLowerCase()}`, `${base}:${String(entry.name).toLowerCase()}`]) {
    if (qa.has(key)) return qa.get(key);
  }
  return null;
}

/** @param {string} text @param {number} max */
const clip = (text, max) => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

/** @type {Record<string, number>} */
const refused = {};
const refuse = (/** @type {string} */ reason) => { refused[reason] = (refused[reason] ?? 0) + 1; };
/** @type {any[]} */
const kept = [];
for (const entry of index) {
  const card = cards.get(entry.id);
  if (!card) { refuse("no audit card"); continue; }
  if (card.risk?.verdict !== "暂未发现风险") { refuse(`verdict ${card.risk?.verdict}`); continue; }
  if (entry.trust !== "formal") { refuse(`trust ${entry.trust}`); continue; }
  if (!installCheck(entry)?.eligible) { refuse("install check missing or not eligible"); continue; }
  const scores = (card.quality ?? []).map((/** @type {any} */ row) => row.score).filter((/** @type {unknown} */ score) => typeof score === "number");
  const mean = scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : 0;
  if (!scores.length || Math.min(...scores) < 2 || mean < 3) { refuse("quality below the floor"); continue; }

  const repository = String(entry.source?.repository ?? "").replace(/^https:\/\/github\.com\//, "");
  const [, kind, ...rest] = String(entry.component_id).split(":");
  const std = standard.get(`${entry.provider}\u0000${entry.source_name}\u0000${entry.type}`);
  const capability = std?.capabilities?.[0];
  kept.push({
    id: entry.id,
    type: entry.type,
    name: entry.name,
    repository,
    commit: entry.source?.revision ?? null,
    ...(kind === "skill" ? { path: rest.join(":") } : {}),
    ...(entry.type === "mcp" ? { server: rest.join(":"), tool: entry.name } : {}),
    description: clip(std?.description || entry.description, 320),
    function: [card.function?.primary, ...(card.function?.sub_labels ?? [])].filter(Boolean),
    domain: capability ? [capability.domain, capability.subdomain, capability.task].filter(Boolean).join("/") : null,
    tags: (std?.tags ?? []).slice(0, 8),
    license: std?.license ?? null,
    quality: Math.round(mean * 10) / 10,
    stars: entry.popularity?.kind === "stars" ? entry.popularity.value : null,
  });
}
kept.sort((left, right) => left.id.localeCompare(right.id, "en"));

const bytes = zlib.gzipSync(Buffer.from(`${kept.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8"), { level: 9 });
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "catalogue.jsonl.gz"), bytes);
/** @type {Record<string, number>} */
const byType = {};
for (const row of kept) byType[row.type] = (byType[row.type] ?? 0) + 1;
const meta = {
  source: { repository: "uni-medical/Sage-Med-Harness", commit, license: "CC0-1.0", files: ["data/entry-index.json", "data/entry-qa-policy.json", "data/standardization/entries.jsonl", "integrations/shusheng-qingnang/data/market-user-cards.json"] },
  rule: "risk verdict 暂未发现风险; trust formal; install check eligible; every quality score >= 2 and mean >= 3.0",
  entries: { total: index.length, kept: kept.length, byType, repositories: new Set(kept.map((row) => row.repository)).size },
  refused: Object.fromEntries(Object.entries(refused).sort(([left], [right]) => left.localeCompare(right, "en"))),
  data: { file: "catalogue.jsonl.gz", sha256: createHash("sha256").update(bytes).digest("hex") },
};
fs.writeFileSync(path.join(outDir, "catalogue.meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
process.stdout.write(`kept ${kept.length} of ${index.length} entries (${JSON.stringify(byType)}), ${bytes.length} bytes\n`);
