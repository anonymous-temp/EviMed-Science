// Every occurrence of the pin is classified, and the classification is the
// part that matters.
//
// A rewriter for this job was built and refuted from three angles: it missed
// every pin written as an escaped regex, it skipped its own sweep whenever
// deps-version already read the target and reported the empty result as a
// clean one, and it left the npm `--before` cutoff behind so a documented
// invocation produced a Dockerfile that could not build the version it named.
// Underneath all three was one wrong premise — that these occurrences are one
// kind of thing.
//
// They are three, and only one moves. The expensive mistake is not missing a
// pin (a mixed tree fails loudly at install); it is rewriting a provenance
// string, which makes a fixture claim it was recorded off a binary it never
// saw, and nothing downstream can tell.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { RULES, checkPinInventory, classify } from "../../../scripts/ops/check-pin-inventory.mjs";

test("the extension contracts state the kernel they are written for once, and everything else derives it", async () => {
  for (const file of [
    "OpenScience/packages/domain/src/extensions.mjs",
    "OpenScience/scripts/ops/test/prepareExtensionAcceptance.test.mjs",
  ]) assert.equal(classify({ file, line: 1, text: "dshVersion: '0.2.1-rc.2'" }, { pin: "0.2.1-rc.2" })?.kind, "pin", file);
  // The three modules that used to carry their own copy no longer have a rule that would classify one.
  for (const file of [
    "OpenScience/apps/server/src/extensionDeployment.mjs", "OpenScience/apps/server/src/extensionGenerationService.mjs",
    "OpenScience/packages/harness-port/src/extensionPreparation.mjs",
  ]) assert.equal(classify({ file, line: 1, text: "dshVersion: '0.2.1-rc.2'" }, { pin: "0.2.1-rc.2" }), null, file);
  assert.equal(classify({ file: "OpenScience/packages/harness-port/src/unreviewedPreparation.mjs", line: 1, text: "0.2.1-rc.2" }), null);

  // And they really do derive it: no prerelease literal, and a read of the one definition.
  const root = new URL("../../../", import.meta.url);
  const read = (file) => readFile(new URL(file, root), "utf8");
  for (const [file, definition] of [
    ["apps/server/src/extensionDeployment.mjs", "EXTENSION_SUPPORTED_DSH_VERSION"],
    ["apps/server/src/extensionGenerationService.mjs", "EXTENSION_SUPPORTED_DSH_VERSION"],
    ["packages/harness-port/src/extensionPreparation.mjs", "SEAMS.dsh"],
  ]) {
    const source = await read(file);
    assert.ok(source.includes(definition), `${file} no longer reads ${definition}`);
    assert.doesNotMatch(source, /\d+\.\d+\.\d+-(?:rc|alpha|beta)\.\d+/, `${file} restates a kernel version instead of deriving it`);
  }
  // The two definitions are the pin: the domain constant (held by its own test as well) and the seam manifest.
  const pin = JSON.parse(await read("deps-version.json")).dsh.version;
  const { EXTENSION_SUPPORTED_DSH_VERSION } = await import("@evimed/domain");
  assert.equal(EXTENSION_SUPPORTED_DSH_VERSION, pin);
  assert.equal(JSON.parse(await read("packages/harness-port/seam-manifest.json")).dsh, pin);
});

test("every occurrence of the pin is classified", async () => {
  const report = await checkPinInventory({});
  assert.deepEqual(
    report.unclassified.map((entry) => `${entry.file}:${entry.line}`),
    [],
    "an unclassified occurrence becomes whichever kind it is treated as; decide before an upgrade, not after",
  );
  // Not a floor: an inventory that suddenly finds a handful of sites has a
  // broken search, and a broken search reports nothing wrong.
  assert.ok(report.occurrences.length > 50, `only ${report.occurrences.length} occurrences; the sweep is broken`);
  for (const kind of ["pin", "provenance", "history", "prose"]) {
    assert.ok(report.counts[kind] > 0, `no ${kind} occurrences; a whole category vanished from the sweep`);
  }
});

test("the sweep reaches work that is not committed yet, which is when classifying is still cheap", async () => {
  // Found by committing. Fifty-one new modules sat on a branch for a whole
  // build and this inventory saw none of them, because `git grep` reads the
  // index; the first thing it noticed after the commit was a provenance
  // comment it had never been shown. The gate's whole purpose is to force the
  // decision *before* an upgrade, and it was structurally arriving late.
  const source = await readFile(new URL("../../../scripts/ops/check-pin-inventory.mjs", import.meta.url), "utf8");
  assert.match(source, /"--untracked"/, "the sweep only reads committed files again");
  // Ignored paths must stay out, or the sweep drowns in dependencies and the
  // report stops being read at all.
  assert.ok(!/--no-exclude-standard/.test(source));
});

test("the compaction defaults are provenance, not a pin that may be moved with the rest", async () => {
  // These thresholds were read off `@deepseek-ai/dsh-compaction-basic` at the
  // named version. A batch replace that moved them forward would assert
  // defaults the new release has never been checked for, and the assertion
  // would look exactly like a deliberate re-recording.
  const report = await checkPinInventory({});
  const entry = report.occurrences.find((item) => item.file.includes("harness-port/src/compaction.mjs"));
  assert.ok(entry, "the compaction backend record vanished from the sweep");
  assert.equal(entry.verdict?.kind, "provenance");
});

test("a record of what a live kernel did outranks the prose rule that would swallow it", async () => {
  // Rule order is load-bearing, and getting it wrong is silent. The prose rule
  // ("a comment naming a version something happened at") was written first
  // because it is the narrowest test, and it promptly absorbed six real
  // provenance records — "Confirmed against a running 0.1.2-alpha.3",
  // "established by booting", "not inferred". The inventory stayed green the
  // whole time: nothing was unclassified, protection had just moved to a
  // weaker bucket. That is this repository's most familiar failure shape.
  const report = await checkPinInventory({});
  const kindOf = (needle) => report.occurrences.find((entry) => entry.file.includes(needle))?.verdict?.kind;
  for (const file of ["src/dshMux.mjs", "src/mockDshRuntime.mjs", "src/dshRuntimeAdapter.mjs"]) {
    assert.equal(kindOf(file), "provenance", `${file} records what a running kernel did and must not be filed as prose`);
  }
  assert.ok(report.counts.provenance >= 13, `only ${report.counts.provenance} provenance records; a rule is swallowing them`);
});

test("what a live kernel produced is never filed as a pin", async () => {
  // These are the ones a batch replace must not reach. Each is an assertion
  // about a specific binary's behaviour, so moving it forward is a false
  // claim rather than a stale one.
  const report = await checkPinInventory({});
  const kindOf = (file, line) => report.occurrences.find((entry) => entry.file === file && entry.line === line)?.verdict?.kind;
  // Found by its own words, not its line: the adapter is a file every stream
  // edits above this comment, and a line number made this assertion fail on
  // an import while the occurrence itself never moved in meaning.
  const kindAt = (file, words) => report.occurrences.find((entry) => entry.file === file && entry.text.includes(words))?.verdict?.kind;
  assert.equal(kindOf("OpenScience/apps/server/test/fixtures/dsh/golden-frames.json", 3), "provenance");
  assert.equal(kindAt("OpenScience/apps/server/src/dshRuntimeAdapter.mjs", "Recorded live from"), "provenance");
  assert.equal(kindAt("OpenScience/evals/judge-sites/release-readiness.json", '"kernel"'), "provenance");
  assert.equal(kindAt("OpenScience/evals/vcr-matching/openmed-scorecard.json", '"kernel"'), "provenance");
  assert.equal(kindOf("OpenScience/scripts/ops/check-kernel-defaults.mjs", 101), "provenance");
});

test("a contract fixture recorded off a live upstream is provenance, whatever the upstream said", () => {
  // The knowledge plugin's recordings are single-line JSON bodies of whatever
  // the crawled sources published. One AI-news title naming the kernel beside
  // any prerelease string would make that version "the kernel's" to the sweep,
  // and the whole recorded page an occurrence to classify. It is what a
  // service answered at a recorded time: a batch replace must never reach it.
  const line = '{"entries":[{"title":"DeepSeek harness 0.2.1-rc.2 notes","seq":7}]}';
  for (const file of [
    "OpenScience/packages/contracts/knowledge-plugin/fixtures/entries-page-1.json",
    "OpenScience/packages/contracts/knowledge-plugin/fixtures/provenance.json",
    "OpenScience/packages/contracts/evimed-extract/fixtures/health.json",
    "OpenScience/evals/acceptance/local-integration-20261010/skills-native/community/transcript.json",
  ]) {
    assert.equal(classify({ file, line: 1, text: line }, { pin: "0.2.1-rc.2" })?.kind, "provenance", file);
  }
  // Narrow on purpose: the recorder and the test beside the fixtures are this
  // repository's own code and are classified by what their lines say.
  assert.equal(classify({ file: "OpenScience/packages/contracts/knowledge-plugin/fixtures/record.mjs", line: 1, text: "const pin = \"0.2.1-rc.2\";" }, { pin: "0.2.1-rc.2" }), null);
  assert.equal(classify({ file: "OpenScience/packages/contracts/knowledge-plugin/contract.test.mjs", line: 1, text: "const pin = \"0.2.1-rc.2\";" }, { pin: "0.2.1-rc.2" }), null);
});

test("the escaped spelling is swept, which is what the rewriter missed", async () => {
  // `assert.match(dockerfile, /ARG DSH_VERSION=0\.1\.2-alpha\.5/)` is this
  // repository's house style for a pin assertion, and it is invisible to a
  // search for the literal. Ten such sites existed while a tool reported the
  // tree fully swept.
  const report = await checkPinInventory({});
  const escaped = report.occurrences.filter((entry) => entry.text.includes("\\."));
  assert.ok(escaped.length > 0, "the escaped spelling must be found, not just the literal");
  assert.ok(escaped.every((entry) => entry.verdict !== null), "an escaped pin must be classified like any other");
});

test("a file no rule claims is reported rather than absorbed", () => {
  // The mutation control. Three real trees carry no rule today — evals
  // results, the MCP server, capability manifests — so a version string
  // appearing in one of them is a question for a person, not a default.
  //
  // The first draft of this test used a new compose file under `deploy/web/`
  // and failed: that directory IS claimed, and correctly so. Worth keeping the
  // note — an example chosen to prove a guard has a gap, which turns out to
  // land inside the guard, is the guard being right.
  for (const file of [
    "OpenScience/evals/capability-audit/results/tool-probe-v3.json",
    "OpenScience/runtime/mcp/evimed-research/server.py",
    "OpenScience/capabilities/clinical-evidence-synthesis/capability.yaml",
  ]) {
    assert.equal(classify({ file, line: 1, text: "0.2.1-rc.2" }), null, `${file} must be reported, not defaulted`);
  }
  // And a rule cannot claim everything: the catch-all that would make this
  // test pass forever is the failure mode, so assert a real path still lands
  // where it should.
  assert.equal(classify({ file: "OpenScience/deps-version.json", line: 4, text: '"version": "0.2.1-rc.2"' })?.kind, "pin");
  assert.ok(RULES.every((rule) => rule.why && rule.why.length > 20), "every rule states why its kind is the right one");
});


test("capsule measurements retain their kernel provenance without hiding runner pins", () => {
  for (const file of [
    "OpenScience/evals/capsule-proving/results/ledger-20261111.jsonl",
  ]) assert.equal(classify({ file, line: 1, text: '{"kernel":"0.2.2-rc.1"}' })?.kind, "provenance");
  const file = "OpenScience/evals/capsule-proving/c2/run_c2.mjs";
  assert.equal(classify({ file, line: 1, text: 'text: [`C2 ${args.arm} arm on the product path (real control plane, DSH 0.2.2-rc.1,' })?.kind, "provenance");
  assert.equal(classify({ file, line: 1, text: 'const kernelVersion = "0.2.2-rc.1";' }), null);
});

test("the DeepSeek adapter's catalogue in the domain's model-wire module is provenance, and only those lines of the file", () => {
  // `DEEPSEEK_MODEL_NATIVE_UPDATES` and `DEEPSEEK_MESSAGES_NATIVE_SHAPES` (12-11) say what `@deepseek-ai/dsh-llm-deepseek`
  // declares at the release written beside them; the sweep found the first of the two comments unclassified.
  const file = "OpenScience/packages/domain/src/modelWire.mjs";
  for (const text of [" * (`@deepseek-ai/dsh-llm-deepseek` DEFAULT_MODELS, 0.2.2-rc.1).",
    " * `@deepseek-ai/dsh-llm-deepseek` 0.2.2-rc.1), recorded so the model gateway admits exactly that and nothing else: the"]) {
    assert.equal(classify({ file, line: 1, text }, { pin: "0.2.2-rc.1" })?.kind, "provenance", text);
  }
  // Narrow on purpose: a version literal in that file that names no adapter is still a decision for a person.
  assert.equal(classify({ file, line: 1, text: "export const KERNEL = '0.2.2-rc.1'" }, { pin: "0.2.2-rc.1" }), null);
});
