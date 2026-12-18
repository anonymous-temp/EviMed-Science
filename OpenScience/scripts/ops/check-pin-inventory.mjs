#!/usr/bin/env node
/**
 * Every occurrence of the pinned kernel version, classified — and nothing
 * unclassified.
 *
 * Why a classifier and not a rewriter. A rewriter was built for this job and
 * refuted: it swept the tree for the literal old version and reported "rewrote
 * 15 copies" while a whole staging stack, and every pin written as an escaped
 * regex (`0\.1\.2-alpha\.3`, ten of them today), stayed behind. The deeper
 * problem was not coverage, it was the premise — these occurrences are not one
 * kind of thing, and a tool that treats them uniformly corrupts the ones that
 * must never move.
 *
 * Three kinds, and only the first moves in an upgrade:
 *
 *   pin        A version this deployment installs, builds, or asserts equal to
 *              the pin. Moving the pin means moving all of these together, or
 *              the tree installs a mixture of two releases — which has
 *              happened here and cost a debugging round.
 *   provenance A record of what a live kernel actually produced: golden wire
 *              frames, the recorded --dump-config, "confirmed against a
 *              running 0.1.2-alpha.3". Rewriting one claims evidence was
 *              gathered from a binary it never touched. That is the most
 *              damaging edit available in this repository, and a batch replace
 *              has already attempted it once.
 *   history    STATUS lines, progress entries, decision records. The past does
 *              not get re-dated.
 *
 * The guard: every occurrence must match a rule, and one that matches none
 * fails the run. A new file carrying the version is classified by a person
 * before an upgrade, rather than discovered afterwards by whichever category
 * it silently fell into.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "..", "..");
const workspaceRoot = path.resolve(repoRoot, "..");

/**
 * Ordered; first match wins, so a narrower rule precedes a broader one.
 * `where` matches the path from the workspace root; `line` narrows it when one
 * file holds more than one kind.
 * @type {{ kind: "pin"|"provenance"|"history"|"prose", where: RegExp, line?: RegExp, notCurrentPin?: boolean, why: string }[]}
 */
export const RULES = [
  {
    kind: "provenance",
    where: /^OpenScience\/evals\/capsule-proving\/results\/ledger-\d{8}\.jsonl$/,
    why: "the dated capsule evaluation ledger retains the exact kernel each measured run used; an upgrade cannot change those observations",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/evals\/capsule-proving\/c2\/run_c2\.mjs$/,
    line: /text: \[\x60C2 .* arm on the product path \(real control plane, DSH /,
    why: "the C2 ledger annotation names the kernel used for this recorded comparison, not the version installed by the runner",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/evals\/acceptance\/(?:local-integration-\d{8}\/)?[^/]+\.json$/,
    why: "a live acceptance record names the release and the image tags it was measured on; re-dating it claims the acceptance ran on a kernel it never saw",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/evals\/acceptance\/local-integration-\d{8}\/skills-native\/.*\.json$/,
    why: "retained hosted task transcripts and receipts record the exact runtime observations, including upstream versions; they cannot be rewritten on an upgrade",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/evals\/judge-sites\/release-readiness\.json$/,
    why: "the runtime proof records the exact kernel used for isolated acceptance; upgrading must not re-date that measurement",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/evals\/(method-quality|vcr-matching|statistical-analysis(?:\/api)?)\/(reports|results)\//,
    why: "an evaluation report records the kernel a measurement was taken on; re-dating it claims the number came from a version that never produced it",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/packages\/contracts\/healthflux\/validation\.json$/,
    line: /"executable"\s*:/,
    why: "the longitudinal VCR validation records the kernel its native DeepSeek + DSH sessions ran on; an upgrade cannot change that observation",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/evals\/vcr-matching\/openmed-scorecard\.json$/,
    line: /"kernel"\s*:/,
    why: "the scorecard records the kernel used by its live evaluation; an upgrade cannot change that observation",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/apps\/server\/test\/fixtures\/dsh\/golden-frames\.json$/,
    why: "the frames were recorded off this exact binary; re-dating them claims evidence from a kernel they never saw",
  },
  {
    // A contract directory's recordings: response bodies kept byte for byte
    // off a live upstream, most of them one JSON line each. The knowledge
    // plugin's carry whatever the crawled sources said — an AI-news title can
    // name the kernel and a prerelease in the same line — so a version found
    // there is what a service answered, not something this repository wrote.
    kind: "provenance",
    where: /^OpenScience\/packages\/contracts\/[^/]+\/fixtures\/[^/]+\.json$/,
    why: "a response recorded verbatim off a live upstream, named with its time in the directory's provenance.json; rewriting a version in it claims a recording that never happened",
  },
  {
    // What the registry said about the closure of the kernel pin, kept so the cutoff's arithmetic is replayed without a
    // network (`kernel-install.mjs cutoff --record`). It names the version it was recorded for in every member.
    kind: "provenance",
    where: /^OpenScience\/scripts\/ops\/test\/fixtures\/kernel-closure-times-[^/]+\.json$/,
    why: "a recording of the registry's publish instants for one pin's closure; it is re-recorded for the next pin, never re-dated, and the test beside it holds its version equal to the pin",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/apps\/server\/src\/(dshMux|dshRuntimeAdapter|mockDshRuntime)\.mjs$/,
    why: "the wire these modules implement was read off the running kernel named here",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/apps\/server\/src\/runTranscripts\.mjs$/,
    why: "records the kernel version observed not to emit `subagent/descriptor` into a parent's log; the child-discovery fallback exists because of that observation, so moving the pin is the moment to re-check whether it still holds",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/packages\/harness-port\/src\/compaction\.mjs$/,
    why: "the compaction thresholds were read off this exact backend package; moving the version without re-reading them would claim defaults the named release never shipped",
  },
  {
    // `DEEPSEEK_MODEL_NATIVE_UPDATES` and `DEEPSEEK_MESSAGES_NATIVE_SHAPES` name what the kernel's DeepSeek adapter
    // declares and writes at the release named beside them (its DEFAULT_MODELS and its Messages `serialize`).
    kind: "provenance",
    where: /^OpenScience\/packages\/domain\/src\/modelWire\.mjs$/,
    line: /@deepseek-ai\/dsh-llm-deepseek/,
    why: "the DeepSeek adapter's native update modes and Messages-route shapes were read off this exact package; moving the version without re-reading them would claim a catalogue the named release never shipped",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/packages\/harness-port\/src\/runtimeUi[A-Za-z]*\.mjs$/,
    why: "the frame layer's slot contracts, service providers, token readers and layout selectors were read off this exact kernel client; a test holds the recorded version equal to the pin, so moving the pin fails until they are re-read — they never move with it",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/packages\/contracts\/loopx\/goalbar-locale\.json$/,
    why: "the LoopX goal bar's dictionaries recorded off the pinned plugin archive; a test holds the recorded version equal to the plugin pin, so moving the pin fails until the record is taken again from the new archive — it is re-taken, never re-dated",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/packages\/contracts\/dsh\/client-locale\.json$/,
    why: "the kernel client's Chinese dictionaries recorded from the published packages of this release; a test holds the recorded version equal to the pin, so moving the pin fails until `record-client-locale.mjs` is run again — the record is re-taken, never re-dated",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/packages\/contracts\/dsh\/panel-remotes\.json$/,
    why: "the host namespaces each browser package's bundle reaches, recorded from the published packages of this release; a test holds the recorded version equal to the pin and `verify-harness-seams` compares it with a fresh install, so moving the pin fails until `record-panel-remotes.mjs` is run again — the record is re-taken, never re-dated",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/packages\/design-tokens\/src\/kernel\.mjs$/,
    why: "the kernel-token mapping names which `--dsw-*` aliases read which ramp step, read off this exact client's stylesheets; the mapping is only true of the client it was read from, so it is re-read when the pin moves rather than moved with it",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/scripts\/ops\/check-kernel-defaults\.mjs$/,
    why: "records which version produced the stored --dump-config baseline; it moves when the baseline is re-recorded, not when the pin moves",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/scripts\/ops\/native-ui-local\//,
    why: "the offline acceptance harness is fixed to the exact native kernel whose transcript and UI behavior it records",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/runtime\/skills\/community\/(plugin-support|try-install)\.json$/,
    why: "the compatibility result names the exact kernel image on which each community bundle was booted or rejected",
  },
  {
    kind: "provenance",
    where: /^OpenScience\/(apps|packages|scripts)\//,
    line: /recorded|confirmed against|probed against|Booted|booting|live from|a live |a running |newest published/,
    why: "a statement about what a running kernel produced, or an assertion about that statement",
  },

  {
    // A fourth kind, found by sweeping every version rather than only the pin:
    // a comment that names a version while explaining what happened at it.
    // "DSH 0.1.2-alpha.4 deleted this package" is neither a pin nor a record
    // of recorded evidence — it is the reason a line of code exists, and it
    // stops being true if it is moved forward. Placed first because it is the
    // narrowest test: a comment line, in code, naming a version.
    kind: "prose",
    where: /^OpenScience\/(apps|packages|scripts|deploy)\//,
    // Also a quoted YAML comment: the profile-patch generator emits its own
    // comments as JS string literals, so the marker sits one character in.
    line: /^\s*(\/\/|\*|#|"#)/,
    notCurrentPin: true,
    why: "explanatory prose naming the version something happened at; moving it forward makes the explanation false",
  },
  { kind: "history", where: /^OpenScience\/evals\/fix-ledger(?:\/|\.json$)/, why: "dated failure evidence and original commit subjects" },
  { kind: "history", where: /^STATUS$/, why: "an execution log entry" },
  { kind: "history", where: /PROGRESS\.md$/, why: "a milestone entry, dated when it happened" },
  { kind: "history", where: /^docs\/superpowers\//, why: "a dated design or decision record" },
  // A dated audit of a running deployment: it names the release it walked.
  // Moving it forward would claim the walk saw a kernel it never opened —
  // the same failure the provenance rules above exist to prevent, in prose.
  { kind: "history", where: /^docs\/ui-ux-audit\//, why: "a dated walk of a specific release" },
  { kind: "history", where: /^OpenScience\/docs\/RELEASE_REVIEW_ISSUES_/, why: "a dated review of a specific release" },
  { kind: "history", where: /^(AGENTS|CLAUDE)\.md$/, why: "orientation prose; moves with a documentation pass, not with the pin" },
  { kind: "history", where: /^OpenScience\/AGENTS\.md$/, why: "orientation prose; moves with a documentation pass, not with the pin" },

  { kind: "pin", where: /^OpenScience\/packages\/dsh-memory-capsule\/(package\.json|market-index\.example\.json)$/, why: "the standalone capsule plugin declares the exact kernel it was checked against; an upgrade re-checks and moves it" },
  { kind: "pin", where: /^OpenScience\/packages\/dsh-memory-capsule\/README(\.zh)?\.md$/, why: "the plugin's install steps name the kernel its engines range allows" },
  { kind: "pin", where: /^OpenScience\/docs\/AGENT_MEMORY_API\.md$/, line: /Use DSH `/, why: "the DSH plugin section's install step names the kernel the plugin's engines range allows" },
  { kind: "pin", where: /^OpenScience\/deps-version\.json$/, why: "the single definition" },
  { kind: "pin", where: /^OpenScience\/package\.json$/, why: "pnpm overrides that hold the whole tree on one release" },
  { kind: "pin", where: /^OpenScience\/packages\/harness-port\/package\.json$/, why: "the anti-corruption layer's own dependencies and peers" },
  { kind: "pin", where: /^OpenScience\/packages\/harness-port\/seam-manifest\.json$/, why: "the manifest names the version its contents were verified against" },
  { kind: "pin", where: /^OpenScience\/packages\/harness-port\/test\//, why: "the lockfile-pin tests assert the tree installs exactly one release" },
  { kind: "pin", where: /^OpenScience\/deploy\/runtime-dsh\//, why: "the image builds this version" },
  { kind: "pin", where: /^OpenScience\/deploy\/web\//, why: "the deployed stack runs this version" },
  { kind: "provenance", where: /^OpenScience\/evals\/statistical-analysis\/api\/README\.md$/, why: "the API acceptance record names the kernel its receipts came from" },
  { kind: "pin", where: /^OpenScience\/evals\/general-tasks\/runner\/seed\.sh$/, why: "the general-task baseline seeds its kernel profile the way the image does, at the version the image builds" },
  { kind: "pin", where: /^OpenScience\/docs\/WEB_DEPLOYMENT\.md$/, why: "operator instructions must name the version being deployed" },
  { kind: "pin", where: /^OpenScience\/apps\/server\/src\/config\.mjs$/, why: "the control plane refuses a runtime that is not this version" },
  // The extension contracts state the kernel they are written for exactly once. The deployment loader, the generation
  // service and the disposable preparer read it from here (the preparer from the seam manifest) instead of restating
  // it, so a literal reappearing in any of them is an unclassified occurrence and a decision, not a quiet fourth copy.
  { kind: "pin", where: /^OpenScience\/packages\/domain\/src\/extensions\.mjs$/, why: "the extension proof domain enforces the current supported kernel rather than records a historical observation; a test holds it equal to the pin" },
  { kind: "pin", where: /^OpenScience\/scripts\/ops\/test\/prepareExtensionAcceptance\.test\.mjs$/, why: "the preparation identity fixture asserts the current supported kernel contract and does not represent a recorded acceptance result" },
  { kind: "prose", where: /^OpenScience\/scripts\/ops\/test\/hostDeltaRelease\.test\.mjs$/, why: "a synthetic Dockerfile and .env the delta script is run against: the version in them is a fixture the script copies, never the pin, and it moves with nothing" },
  { kind: "pin", where: /^OpenScience\/apps\/server\/test\//, why: "a fixture or an assertion that a derived copy equals the pin; moves with them" },
  { kind: "pin", where: /^OpenScience\/apps\/web\/src\//, why: "frontend commentary naming the kernel it decodes" },
];

/**
 * Occurrences in both spellings this repository uses: the literal, and the
 * regex-escaped form a pin assertion is written in. The escaped form is what
 * the refuted rewriter never saw.
 * @param {string} version
 * @returns {Promise<{ file: string, line: number, text: string }[]>}
 */
export async function findOccurrences(version) {
  /** @type {Map<string, { file: string, line: number, text: string }>} */
  const found = new Map();
  const spellings = [version, version.replace(/\./g, "\\.")];
  for (const pattern of spellings) {
    let stdout = "";
    try {
      // `--untracked` because this gate exists to classify an occurrence
      // *before* an upgrade, and a plain `git grep` sees only committed files.
      // A branch with fifty new modules on it was invisible here until the
      // moment it was committed, which is the moment the classification stops
      // being cheap. Ignored files stay out: `--untracked` alone still honours
      // the exclude rules, so `node_modules` and build output are not swept.
      // `core.quotePath=false`, because git renders a non-ASCII filename as a
      // C-quoted string with octal escapes by default — and this repository has
      // Chinese filenames under `docs/`. A quoted path matches no `where` rule,
      // so an occurrence in a file this list has a rule for read as
      // unclassified and failed the guard for a reason that was about the
      // filename's alphabet.
      ({ stdout } = await run("git", ["-c", "core.quotePath=false", "grep", "-nI", "--untracked", "--fixed-strings", pattern], { cwd: workspaceRoot, maxBuffer: 32 * 1024 * 1024 }));
    } catch (error) {
      // git grep exits 1 for "no matches", which is an answer. Anything else
      // is a failure and must not be read as an empty tree.
      if (Number(/** @type {any} */ (error)?.code) === 1) continue;
      throw error;
    }
    for (const row of stdout.split(/\r?\n/)) {
      if (!row.trim()) continue;
      const match = /^([^:]+):(\d+):(.*)$/.exec(row);
      if (!match) throw new Error(`git grep produced a line this parser cannot read: ${JSON.stringify(row)}`);
      if (match[1].endsWith("pnpm-lock.yaml")) continue;
      found.set(`${match[1]}:${match[2]}`, { file: match[1], line: Number(match[2]), text: match[3] });
    }
  }
  return [...found.values()].sort((a, b) => (a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file)));
}

/**
 * @param {{ file: string, line: number, text: string }} occurrence
 * @returns {{ kind: "pin"|"provenance"|"history", why: string } | null}
 */
export function classify(occurrence, options = {}) {
  for (const rule of RULES) {
    if (!rule.where.test(occurrence.file)) continue;
    if (rule.line && !rule.line.test(occurrence.text)) continue;
    // A comment is only prose when it names a version that is *not* the pin.
    // A Dockerfile comment restating the pin has to move with it or it starts
    // lying about the line beneath it; a comment naming the release that
    // deleted a package must never move or the explanation becomes false.
    // That is the whole difference, and it is decidable.
    if (rule.notCurrentPin && options.pin && occurrence.text.includes(options.pin)) continue;
    return { kind: rule.kind, why: rule.why };
  }
  return null;
}

/** @param {{ version?: string }} [options] */
/**
 * Every kernel version still written down anywhere, not only the current one.
 *
 * The first version of this swept the pin alone, and an upgrade made it blind
 * to exactly what it was built to protect: after repinning to alpha.5 the
 * inventory reported 0 provenance, because the thirteen provenance sites still
 * say alpha.3 and the sweep no longer looked for it. The next upgrade would
 * have walked past all of them.
 *
 * A version counts as this dependency's when it is written on a line that also
 * names the kernel — mechanical, and narrow enough to leave the tree's other
 * prereleases (`1.0.0-rc.18` and friends) alone.
 * @returns {Promise<string[]>}
 */
export async function kernelVersionsPresent(currentPin) {
  const versions = new Set([currentPin]);
  let stdout = "";
  try {
    ({ stdout } = await run("git", ["grep", "-hInE", "[0-9]+\\.[0-9]+\\.[0-9]+-(rc|alpha|beta)\\.[0-9]+"], { cwd: workspaceRoot, maxBuffer: 32 * 1024 * 1024 }));
  } catch (error) {
    if (Number(/** @type {any} */ (error)?.code) !== 1) throw error;
  }
  for (const row of stdout.split(/\r?\n/)) {
    if (!/dsh|deepseek/i.test(row)) continue;
    for (const match of row.matchAll(/\b\d+\.\d+\.\d+-(?:rc|alpha|beta)\.\d+\b/g)) versions.add(match[0]);
  }
  return [...versions].sort();
}

export async function checkPinInventory(options = {}) {
  const pinsText = await readFile(path.join(repoRoot, "deps-version.json"), "utf8");
  const pin = JSON.parse(pinsText)?.dsh?.version;
  if (!pin) throw new Error("deps-version.json carries no dsh.version; there is nothing to inventory");
  const version = options.version ?? pin;
  const versions = options.version ? [options.version] : await kernelVersionsPresent(pin);

  /** @type {{ file: string, line: number, text: string }[]} */
  const collected = [];
  const seen = new Set();
  for (const candidate of versions) {
    for (const occurrence of await findOccurrences(candidate)) {
      const key = `${occurrence.file}:${occurrence.line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(occurrence);
    }
  }
  const occurrences = collected.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file)));
  // An empty sweep is the failure this file exists to make impossible: the pin
  // is in deps-version.json at minimum, so a near-zero count means the search
  // broke rather than that the tree is clean.
  if (occurrences.length < 2) {
    throw new Error(`only ${occurrences.length} occurrence(s) of ${version} found; the search is broken, not the tree`);
  }

  const classified = occurrences.map((occurrence) => ({ ...occurrence, verdict: classify(occurrence, { pin }) }));
  /** @type {Record<string, number>} */
  const counts = { pin: 0, provenance: 0, history: 0, prose: 0 };
  for (const entry of classified) if (entry.verdict) counts[entry.verdict.kind] += 1;

  return { version, versions, occurrences: classified, unclassified: classified.filter((entry) => entry.verdict === null), counts };
}

/** @param {Awaited<ReturnType<typeof checkPinInventory>>} report @returns {string} */
export function formatReport(report) {
  const lines = [
    `pin inventory: ${report.occurrences.length} occurrences of ${(report.versions ?? [report.version]).join(", ")}`,
    `  ${report.counts.pin} pin (move together on an upgrade), ${report.counts.provenance} provenance (never rewritten), ${report.counts.history} history, ${report.counts.prose} prose`,
  ];
  if (report.unclassified.length) {
    lines.push("", `${report.unclassified.length} occurrence(s) no rule claims:`);
    for (const entry of report.unclassified) lines.push(`  ${entry.file}:${entry.line}  ${entry.text.trim().slice(0, 100)}`);
    lines.push(
      "",
      "Classify each in RULES before upgrading. An occurrence nobody classified becomes whichever kind it",
      "happens to be treated as, and the expensive mistake is rewriting a recorded provenance string.",
    );
  } else {
    lines.push("", "every occurrence is classified.");
  }
  return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const versionArg = process.argv.slice(2).find((argument) => !argument.startsWith("-"));
  const report = await checkPinInventory(versionArg ? { version: versionArg } : {});
  console.log(formatReport(report));
  if (report.unclassified.length) process.exitCode = 1;
}
