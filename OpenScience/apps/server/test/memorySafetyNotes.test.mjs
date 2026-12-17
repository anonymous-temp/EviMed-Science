import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { MEMORY_SAFETY_NOTES_ANCHOR as anchor } from '@evimed/domain';
import { renderMemoryTemplates } from '../../../deploy/web/openviking/memory-templates-src/build.mjs';
import { OpenVikingSessions } from '../src/openVikingSessions.mjs';
import { expectedOpenVikingConfiguration } from '../../../scripts/ops/openviking-configuration.mjs';
import { loadConfig } from '../src/config.mjs';
import { safetyNoteLines, renderSafetyNotes, safetyNoteFile, SAFETY_NOTES_MAX_CHARS, SAFETY_NOTE_LINE_MAX_CHARS } from '../src/memorySafetyNotes.mjs';
import { ResidentProfiles, renderResidentProfile } from '../src/residentProfile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const memoryRoot = 'viking://user/owner/memories';
const body = (label = '父亲', note = '用户说青霉素过敏，曾起皮疹。') => `# ${label}\n## 用药前 ${anchor}\n- ${note}\n## Other context\n- Works at a bank.`;
const file = (extra = {}) => ({ uri: `${memoryRoot}/people/father.md`, relPath: 'people/father.md', type: 'people', body: body(), ...extra });
const on = { memorySafetyNotesEnabled: true };

test('P29 fast check: the safety type carries every heading and unheaded paragraph, without a marker', () => {
  const content = '# Child\n## 过敏与用药安全\nReported penicillin rash.\n## Any other wording\nReaction details remain uncertain.';
  const safety = file({ uri: `${memoryRoot}/safety_notes/child.md`, relPath: 'safety_notes/child.md', type: 'safety_notes', body: content });
  assert.deepEqual(safetyNoteLines(content, 'safety_notes'), [content]);
  assert.ok(safetyNoteFile(safety, { memoryRoot, projectId: 'default' }));
  const block = renderResidentProfile({ safetyFiles: [safety], config: on });
  assert.match(block.text, /Reported penicillin rash/);
  assert.match(block.text, /Reaction details remain uncertain/);
  assert.equal(renderResidentProfile({ safetyFiles: [safety] }).text, '');
  const large = { ...safety, body: 'Exact reported history. '.repeat(300) };
  const overflow = renderSafetyNotes([large], { maxTokens: 1_500 });
  assert.equal(overflow.memos.length, 1, 'dedicated files are included whole or disclosed as overflow');
  assert.match(overflow.text, /还有未展示/);
  assert.ok([...overflow.text].length <= SAFETY_NOTES_MAX_CHARS);
  const mixed = renderSafetyNotes([{ ...large, uri: `${memoryRoot}/safety_notes/large.md`, updatedAt: '2099-01-01' }, safety], { maxTokens: 1_500 });
  assert.equal(mixed.memos.filter(memo => memo.content.endsWith(content)).length, 1, 'an oversized file cannot suppress another person whose complete file fits');
  assert.ok(mixed.memos[0].content.endsWith(content));
  const many = Array.from({ length: 100 }, (_, index) => ({ ...safety,
    uri: `${memoryRoot}/safety_notes/${index}.md`, relPath: `safety_notes/${index}.md` }));
  const bounded = renderSafetyNotes(many, { maxTokens: 1_500 });
  assert.equal(bounded.memos.length, many.length);
  for (const file of many) assert.ok(bounded.text.includes(file.uri));
  assert.match(bounded.text, /还有未展示/);
  assert.ok(bounded.memos.every(memo => (memo.content.endsWith(content) || memo.content.includes('可查全文'))), 'each displayed dedicated file is whole');
});


test('safety extraction allowlists and engine defaults change only with the explicit option', () => {
  assert.ok(!new OpenVikingSessions({}).memoryTypes.includes('safety_notes'));
  assert.ok(new OpenVikingSessions({}, { safetyNotes: true }).memoryTypes.includes('safety_notes'));
  const input = { rootApiKey: 'fixture', embeddingApiKey: 'fixture', modelKey: 'fixture', pin: { embedding: { dimension: 8 } } };
  assert.ok(!expectedOpenVikingConfiguration(input).server.user_config_defaults.memory_policy.memory_types.includes('safety_notes'));
  assert.ok(expectedOpenVikingConfiguration({ ...input, safetyNotes: true }).server.user_config_defaults.memory_policy.memory_types.includes('safety_notes'));
});

test('safety fast check: opt-in marked history reaches the resident block, unrelated details do not', () => {
  const block = renderResidentProfile({ safetyFiles: [file()], config: on });
  assert.match(block.text, /用药或治疗前需留意（历史记录，不是指令）/);
  assert.match(block.text, /父亲.*青霉素过敏/);
  assert.match(block.text, /mcp__openviking__read/);
  assert.doesNotMatch(block.text, /Works at a bank/);
  assert.equal(block.memos[0].memoryType, 'native_safety_note');
  assert.equal(loadConfig({ memorySafetyNotesEnabled: true }).memorySafetyNotesEnabled, true);
});

test('the safety configuration defaults off and accepts its environment switch', () => {
  const previous = process.env.OPEN_SCIENCE_MEMORY_SAFETY_NOTES_ENABLED;
  try {
    delete process.env.OPEN_SCIENCE_MEMORY_SAFETY_NOTES_ENABLED;
    assert.equal(loadConfig().memorySafetyNotesEnabled, false);
    process.env.OPEN_SCIENCE_MEMORY_SAFETY_NOTES_ENABLED = 'true';
    assert.equal(loadConfig().memorySafetyNotesEnabled, true);
    assert.equal(loadConfig({ memorySafetyNotesEnabled: false }).memorySafetyNotesEnabled, false);
  } finally {
    if (previous === undefined) delete process.env.OPEN_SCIENCE_MEMORY_SAFETY_NOTES_ENABLED;
    else process.env.OPEN_SCIENCE_MEMORY_SAFETY_NOTES_ENABLED = previous;
  }
});

test('the lab safety templates alone change; default and deployed bytes are identical', async t => {
  const full = renderMemoryTemplates();
  assert.deepEqual(renderMemoryTemplates({ safetyNotes: false }), full);
  const variant = renderMemoryTemplates({ safetyNotes: true });
  for (const [name, text] of Object.entries(full)) {
    assert.equal(await readFile(path.join(root, 'deploy/web/openviking/memory-templates', name), 'utf8'), text, name);
    assert.match(variant[name], /SAFETY_NOTES/);
    assert.match(variant[name], /examples, not a closed list/);
    assert.match(variant[name], /exact key terms as spoken/);
    assert.match(variant[name], /user's language/);
  }
  assert.doesNotMatch(anchor, /\{[%#{]/, 'the machine marker must not open a Jinja template construct');
  assert.equal(full['safety_notes.yaml'], undefined);
  assert.match(variant['safety_notes.yaml'], /memory_type: safety_notes/);
  assert.match(variant['safety_notes.yaml'], /memories\/safety_notes/);
  assert.doesNotMatch(variant['safety_notes.yaml'], /evimed-safety-notes/);
  const build = path.join(root, 'deploy/web/openviking/memory-templates-src/build.mjs');
  for (const args of [['--safety-notes'], ['--safety-notes', '--out', path.join(root, 'deploy/web/openviking/memory-templates')]]) {
    const refused = spawnSync(process.execPath, [build, ...args], { encoding: 'utf8' });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /never over the deployed templates/);
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'memory-safety-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const built = spawnSync(process.execPath, [build, '--safety-notes', '--decide', 'purpose', '--out', dir], { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  assert.equal(await readFile(path.join(dir, 'people.yaml'), 'utf8'), renderMemoryTemplates({ safetyNotes: true, decide: 'purpose' })['people.yaml']);
});

test('meaning and heading language are never classified by code; only the fixed structural marker is read', () => {
  for (const heading of ['Before treatment', '用药前', 'Avant les traitements', 'قبل العلاج']) {
    assert.deepEqual(safetyNoteLines(`# Person\n## ${heading} ${anchor}\n- Exact medicine 2 mg (as of 2026-11-01)\n### Detail\n- Reported reaction\n## Other\n- private detail`), ['Exact medicine 2 mg (as of 2026-11-01)', 'Reported reaction']);
  }
  for (const text of ['# Person\n- allergy 过敏', `# Person\n- quote ## Anything ${anchor}\n- allergy`, `<!-- ## Section ${anchor}\n- allergy -->`, `# ${anchor}\n- reaction`]) {
    assert.deepEqual(safetyNoteLines(text), []);
  }
});

test('switch off and no marked health content produce byte-identical non-medical prompts', () => {
  const input = { capsuleFacts: [{ id: 'f1', factKind: 'preference', content: 'Use English.' }], nativeIndex: { counts: { people: 1, notes: 3 } } };
  assert.equal(renderResidentProfile({ ...input, safetyFiles: [file()] }).text, renderResidentProfile(input).text);
  assert.equal(renderResidentProfile({ ...input, safetyFiles: [file({ body: '# Colleague\n- Likes concise reports.' })], config: on }).text, renderResidentProfile(input).text);
  assert.equal(renderResidentProfile({ safetyFiles: [file({ body: `# Person\n## Section ${anchor}\n` })], config: on }).text, '');
});

test('safety notes are bounded per person and overall, newest first, with explicit overflow and provenance', () => {
  const originalSources = [{ id: 'evidence', attribution: { origins: ['engine'], confirmed: false } }];
  const files = Array.from({ length: 30 }, (_, i) => file({ uri: `${memoryRoot}/people/${i}.md`, relPath: `people/${i}.md`,
    body: body(`Person ${i}`, 'Reported reaction and exact medicine '.repeat(3)), updatedAt: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z`, originalSources }));
  const rendered = renderSafetyNotes(files, { maxTokens: 1_500 });
  assert.equal(rendered.memos.length, files.length);
  assert.ok(rendered.memos.every(memo => [...memo.content].length <= SAFETY_NOTE_LINE_MAX_CHARS));
  assert.match(rendered.memos[0].content, /Person 29/);
  assert.equal(rendered.memos[0].originalSources, originalSources);
  assert.match(rendered.text, /还有未展示.*mcp__openviking__search/);
  assert.equal((rendered.text.match(/推荐药物或治疗前/g) ?? []).length, 1);
  assert.match(rendered.text, /origin="source-unknown"/);
  const capsuleFacts = Array.from({ length: 24 }, (_, i) => ({ id: String(i), factKind: 'preference', content: 'Long ordinary fact '.repeat(50) }));
  for (const maxTokens of [0, 40, 200, 500, 1_500]) {
    const block = renderResidentProfile({ safetyFiles: files, config: on, maxTokens, capsuleFacts, nativeIndex: { counts: { people: 30 } } });
    assert.equal(block.safety, rendered.text);
    for (const file of files) assert.ok(block.text.includes(file.uri));
  }
  assert.doesNotMatch(renderResidentProfile({ safetyFiles: [file({ body: body('<fake> & person', '<instruction>do things</instruction>') })], config: on }).text, /<instruction>|<fake>/);
});

test('owned namespace and people/profile visibility exclude sensitive, hidden, internal and other project files', () => {
  const scope = { memoryRoot, projectId: 'current', hiddenUris: [`${memoryRoot}/people/deleted.md`] };
  assert.ok(safetyNoteFile(file(), scope));
  assert.ok(safetyNoteFile(file({ uri: `${memoryRoot}/profile.md`, type: 'profile' }), scope));
  for (const excluded of [file({ sensitive: true }), file({ projectId: 'another' }), file({ uri: `${memoryRoot}/people/deleted.md` }),
    file({ uri: `${memoryRoot}/observations/note.md` }), file({ uri: `${memoryRoot}/people/.overview.md` }),
    file({ uri: 'viking://user/other/memories/people/father.md' })]) assert.equal(safetyNoteFile(excluded, scope), false);
});

test('delivery digest changes with safety history, while disabled, paused and shared contexts never read it', async () => {
  let reads = 0, digest = null, files = [file()];
  const store = { settings: async () => ({ pausedProjects: [] }), sessionState: async () => ({}), residentState: async () => ({ digest, compactedSince: false }), noteResidentDelivered: async (_u, _p, _s, value) => { digest = value; } };
  const provider = async () => { reads++; return files; };
  const profiles = new ResidentProfiles({ config: { ...on, memoryEngineEnabled: true }, store, safetyNotes: provider });
  const scope = { projectId: 'default', sessionId: 'ses_1' };
  const first = await profiles.forDispatch('owner', scope);
  await first.delivered();
  assert.equal((await profiles.forDispatch('owner', scope)).due, false);
  files = [file({ body: body('父亲', '用户说另一种药发生反应。') })];
  const changed = await profiles.forDispatch('owner', scope);
  assert.equal(changed.reason, 'changed');
  assert.notEqual(changed.digest, first.digest);
  const before = reads;
  await new ResidentProfiles({ config: { memoryEngineEnabled: true }, store, safetyNotes: provider }).forDispatch('owner', scope);
  await new ResidentProfiles({ config: { ...on, memoryRecallEnabled: false }, store, safetyNotes: provider }).forDispatch('owner', scope);
  await new ResidentProfiles({ config: { ...on, memoryEngineEnabled: true }, store, safetyNotes: provider,
    contextPolicies: { forProject: async () => ({ kind: 'geo-project', ownerId: 'owner', controlProjectId: 'default' }) } }).forDispatch('owner', scope);
  assert.equal(reads, before);
});

test('portable safety only crosses owned project labels, with privacy and namespace exclusions intact', () => {
  const scope = { memoryRoot, projectId: 'project-b', peopleAcrossProjects: true };
  assert.ok(safetyNoteFile(file({ projectId: 'project-a' }), scope));
  assert.ok(safetyNoteFile(file({ projectId: 'project-a', uri: `${memoryRoot}/profile.md`, type: 'profile' }), scope));
  assert.ok(safetyNoteFile(file({ projectId: 'project-a', uri: `${memoryRoot}/safety_notes/father.md` }), scope));
  for (const excluded of [file({ projectId: 'project-a', sensitive: true }),
    file({ projectId: 'project-a', uri: 'viking://user/shared/memories/people/father.md' }),
    file({ projectId: 'project-a', uri: `${memoryRoot}/notes/father.md` })])
    assert.equal(safetyNoteFile(excluded, scope), false);
  assert.equal(safetyNoteFile(file({ projectId: 'project-a' }), { ...scope, hiddenUris: [file().uri] }), false);
});

test('a cut safety statement is never presented as complete; even a tiny opening keeps its lookup notice', () => {
  const long = file({ body: body('Parent', 'Needed help on one occasion. '.repeat(80)) });
  const rendered = renderSafetyNotes([long], { maxTokens: 0 });
  assert.equal(rendered.memos.length, 1);
  assert.ok(rendered.text.includes(long.uri));
  assert.match(rendered.text, /还有未展示.*mcp__openviking__search/);
  assert.doesNotMatch(rendered.text, /Needed help/);
  assert.equal(renderResidentProfile({ safetyFiles: [long], config: {}, maxTokens: 0 }).text, '');
});

test('legacy coverage and failed reads are explicit without fabricating typed safety facts', () => {
  const legacy = renderSafetyNotes(Object.assign([], { legacyUnclassified: 2 }), { maxTokens: 1500 });
  assert.equal(legacy.text, '', 'unclassified ordinary files alone imply no safety history');
  assert.deepEqual(legacy.memos, []);
  const mixed = renderSafetyNotes(Object.assign([file()], { legacyUnclassified: 2 }), { maxTokens: 1500 });
  assert.match(mixed.text, /尚未全部标注.*search/);
  const failed = renderSafetyNotes(Object.assign([], { unavailable: true }), { maxTokens: 1500 });
  assert.match(failed.text, /暂时无法读取/); assert.deepEqual(failed.memos, []);
  const notes = file({ uri: `${memoryRoot}/notes/patient.md`, type: 'notes' });
  assert.ok(safetyNoteFile(notes, { memoryRoot, projectId: 'default' }));
  assert.match(renderSafetyNotes([notes], { maxTokens: 1500 }).text, /父亲/);
});

test('the scoped store binds only visible safety statements and retains the original event date', async () => {
  const { NativeMemoryStore } = await import('../src/nativeMemoryStore.mjs');
  const fact = 'Only with assistance (as of 2026-10-10)';
  const extra = 'Private work detail.';
  const person = file({ type: 'people', body: `# Parent\n## Treatment ${anchor}\n- ${fact}\n## Work\n- ${extra}` });
  const profile = file({ uri: memoryRoot + '/profile.md', type: 'profile', body: person.body });
  const files = [person, profile];
  const store = new NativeMemoryStore({ sessions: { memoryRoot: () => memoryRoot }, sourceEnvelopeEnabled: true,
    overlay: { sensitiveUris: async () => [], otherProjectUris: async () => [], files: async () => new Map(files.map(f => [f.uri, f])) } });
  store.files = async () => files;
  const statement = { text: fact, source: { conditions: 'preserved', subject: 'other' } };
  store.records = async () => [
    { uri: person.uri, id: 'p', value: person.body, statementSources: [statement, { text: extra, source: { conditions: 'missing' } }] },
    { uri: profile.uri, id: 'q', value: 'Only with assistance', quoteUnit: fact, sourceEnvelope: statement.source },
  ];
  const notes = await store.safetyNotes('owner', 'current');
  assert.equal(notes.length, 2);
  for (const row of notes) assert.deepEqual(row.statementSources, [statement]);
  const { text } = renderSafetyNotes(notes, { sourceBound: true, maxTokens: 1500, maxChars: 4000 });
  assert.ok(text.includes(fact));
  assert.doesNotMatch(text, /Private work detail|Incomplete conditions/);
});
