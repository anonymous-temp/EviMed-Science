// Tests of the runner's own pieces: the plan builder, the arm-A persona replacement and the transcript digest. No kernel, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlan } from '../runner/run.mjs';
import os from 'node:os';
import { replacePersonaPrefix, applyPersona, NEUTRAL_PERSONA } from '../runner/persona.mjs';
import { digestTranscript, normalizeTool } from '../runner/cell.mjs';

const SUITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OS = path.resolve(SUITE, '../..');
const cases = JSON.parse(fs.readFileSync(path.join(SUITE, 'cases.json'), 'utf8')).cases;

test('the plan: 29 cases are 28 cells, plus the three fault variants', () => {
  const plan = buildPlan(cases, { set: 'all', arm: 'B' });
  assert.equal(plan.length, 31);
  const ids = plan.map((u) => `${u.id}/${u.variant.id}`);
  assert.ok(ids.includes('G06+G07/normal'));
  assert.ok(!ids.some((id) => id.startsWith('G07/')));
  assert.ok(ids.includes('G16/classifier-timeout') && ids.includes('G14/web-search-off') && ids.includes('G14/web-off'));
  assert.equal(plan.find((u) => u.id === 'G06+G07').cases.length, 2);
});

test('arm A runs the general cases only', () => {
  const plan = buildPlan(cases, { set: 'all', arm: 'A' });
  assert.ok(plan.every((u) => u.cases.every((c) => c.kind === 'general')));
  assert.equal(new Set(plan.flatMap((u) => u.cases.map((c) => c.id))).size, 23);
});

test('asking for G07 alone brings G06 along, since G07 continues its conversation', () => {
  const plan = buildPlan(cases, { ids: ['G07'], set: 'all', arm: 'B' });
  assert.deepEqual(plan.map((u) => u.id), ['G06+G07']);
});

test('an unknown case id is refused', () => {
  assert.throws(() => buildPlan(cases, { ids: ['G99'], set: 'all', arm: 'B' }), /unknown case/);
});

test('every fault variant names a profile the runner knows', () => {
  for (const c of cases) for (const v of c.variants ?? []) assert.ok(!v.profile || ['classifier-timeout', 'web-search-off', 'web-off'].includes(v.profile), `${c.id}/${v.id}`);
});

test('persona replacement swaps only the persona block, in both preset files of the tree under test', () => {
  for (const rel of ['packages/socket/presets/evimed-universal.patch.yml', 'packages/socket/presets/evimed-universal/agent.cordis.yml']) {
    const text = fs.readFileSync(path.join(OS, rel), 'utf8');
    const out = replacePersonaPrefix(text);
    assert.ok(out.replaced, rel);
    assert.ok(out.text.includes(NEUTRAL_PERSONA));
    const before = text.split('\n');
    const after = out.text.split('\n');
    const start = after.findIndex((l) => l.includes(NEUTRAL_PERSONA));
    assert.deepEqual(after.slice(0, start), before.slice(0, start), 'nothing before the block changes');
    const tail = after.slice(start + 1);
    assert.deepEqual(tail, before.slice(before.length - tail.length), 'nothing after the block changes');
    assert.ok(!after.slice(Math.max(0, start - 6), start + 2).join('\n').match(/医学/), 'the medical wording is gone from the block');
  }
});

test('persona replacement leaves a file without a persona row alone', () => {
  assert.deepEqual(replacePersonaPrefix('- id: other\n  config:\n    prefix: >-\n      keep me\n'), { text: '- id: other\n  config:\n    prefix: >-\n      keep me\n', replaced: false });
});

test('the transcript digest takes the last turn: its reply and its tool calls', () => {
  const lines = [
    { schemaVersion: 1 },
    { role: 'user', turn: 1, parts: [{ type: 'text', text: 'q1' }] },
    { role: 'assistant', turn: 1, parts: [{ type: 'text', text: 'a1' }] },
    { role: 'user', turn: 2, parts: [{ type: 'text', text: 'q2' }] },
    { role: 'tool', turn: 2, parts: [{ type: 'tool', tool: 'mcp__evimed__web_search', status: 'completed', input: { q: 'x' }, output: 'result' }] },
    { role: 'assistant', turn: 2, parts: [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'a2' }] },
  ];
  const digest = digestTranscript(lines);
  assert.equal(digest.reply, 'a2');
  assert.deepEqual(digest.tools.map((t) => t.name), ['web_search']);
  assert.equal(normalizeTool('mcp__evimed__literature_search'), 'literature_search');
});

test('applyPersona edits a private copy and never the shared seed the profile sync links to', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-test-'));
  try {
    const seedSocket = path.join(root, 'seed/profiles/evimed-runtime/node_modules/@evimed/dsh-socket');
    fs.mkdirSync(path.join(seedSocket, 'presets/evimed-universal'), { recursive: true });
    const text = fs.readFileSync(path.join(OS, 'packages/socket/presets/evimed-universal/agent.cordis.yml'), 'utf8');
    fs.writeFileSync(path.join(seedSocket, 'presets/evimed-universal/agent.cordis.yml'), text);
    fs.writeFileSync(path.join(seedSocket, 'presets/evimed-universal.patch.yml'), fs.readFileSync(path.join(OS, 'packages/socket/presets/evimed-universal.patch.yml'), 'utf8'));
    const nm = path.join(root, 'home/profiles/evimed-runtime/node_modules/@evimed');
    fs.mkdirSync(nm, { recursive: true });
    fs.symlinkSync(seedSocket, path.join(nm, 'dsh-socket'));
    const written = await applyPersona(path.join(root, 'home'));
    assert.equal(written.length, 2);
    assert.ok(written.every((f) => f.startsWith(fs.realpathSync(path.join(root, 'home')))), 'only the runtime home is written');
    assert.ok(fs.readFileSync(written[0], 'utf8').includes(NEUTRAL_PERSONA));
    assert.equal(fs.readFileSync(path.join(seedSocket, 'presets/evimed-universal/agent.cordis.yml'), 'utf8'), text, 'the seed is untouched');
    assert.ok(!fs.lstatSync(path.join(nm, 'dsh-socket')).isSymbolicLink(), 'the runtime now holds its own copy');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a Linux lab points at its staged Landlock launcher and refuses a missing or non-executable runner', async () => {
  const { hostSandboxPatch } = await import('../runner/host-sandbox.mjs');
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'lab runner '));
  try {
    const runner = path.join(tree, 'lib/evimed/evimed-landlock-run');
    fs.mkdirSync(path.dirname(runner), { recursive: true });
    assert.throws(() => hostSandboxPatch(tree, 'linux'));
    fs.writeFileSync(runner, '', { mode: 0o600 });
    assert.throws(() => hostSandboxPatch(tree, 'linux'));
    fs.chmodSync(runner, 0o700);
    const { parse } = await import('yaml');
    const patch = path.join(tree, 'opt/socket/cordis.patch.yml');
    fs.mkdirSync(path.dirname(patch), { recursive: true });
    fs.writeFileSync(patch, '- id: sandbox\n  config: {}\n');
    assert.throws(() => hostSandboxPatch(tree, 'linux'), /failure signatures/);
    fs.copyFileSync(new URL('../../../packages/socket/cordis.patch.yml', import.meta.url), patch);
    const [{ config }] = parse(hostSandboxPatch(tree, 'linux'));
    assert.deepEqual(config.runnerCommand, [runner]);
    assert.ok(config.runnerFailureSignatures.includes('evimed-landlock-run: '));
    assert.ok(config.runnerFailureSignatures.includes('landlock-run: landlock is not enforced'));
  } finally { fs.rmSync(tree, { recursive: true, force: true }); }
});

test('the native control uses only registered persona variables on every preset', () => {
  // DSH 0.2.1 moved the directory to the runtime context. An unknown variable
  // prevents the first model request even when dispatch was accepted.
  const supported = (prefix) => [...prefix.matchAll(/{{\s*([^{}]+?)\s*}}/g)]
    .every(([, variable]) => ['model', 'provider'].includes(variable));
  assert.ok(supported('On {{provider}}, running {{model}}.'));
  assert.equal(supported('Working in {{cwd}}.'), false);
  for (const file of ['evimed-universal.patch.yml', 'evimed-universal/agent.cordis.yml']) {
    const original = fs.readFileSync(path.join(OS, 'packages/socket/presets', file), 'utf8');
    const { text, replaced } = replacePersonaPrefix(original);
    const prefix = text.split('\n').find((line) => line.trim() === NEUTRAL_PERSONA);
    assert.ok(replaced && prefix && supported(prefix), file);
  }
});
