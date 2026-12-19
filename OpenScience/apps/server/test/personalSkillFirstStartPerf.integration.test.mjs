import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parsePersonalSkill } from '@evimed/harness-port/personal-skills'
import { ControlPlaneDatabase } from '../src/controlPlaneDatabase.mjs'
import { PersonalSkillGenerationService, verifyPersonalSkillGeneration } from '../src/personalSkillGenerationService.mjs'
import { personalSkillRuntimeIdentity } from '../src/personalSkillRuntimeIdentity.mjs'
import { createPlatformSkillCatalogue } from '../src/platformSkillCatalogue.mjs'
import { PluginService } from '../src/pluginService.mjs'
import { SkillLibraryArtifacts } from '../src/skillLibraryArtifacts.mjs'
import { SkillLibraryService } from '../src/skillLibraryService.mjs'
import { createGeoTestDatabase } from './helpers/geoTestDatabase.mjs'

const configured = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL
const options = { skip: !configured && 'A local PostgreSQL fixture is required.' }
const repoRoot = new URL('../../..', import.meta.url).pathname

/** @param {string} dataDir @param {number} count */
async function seedExistingGenerations(dataDir, count) {
  const base = path.join(dataDir, '.openscience', 'personal-skill-generations')
  await fs.mkdir(base, { recursive: true, mode: 0o700 })
  for (let i = 0; i < count; i++) {
    const owner = createHash('sha256').update(`seed-owner-${i}`).digest('hex')
    const proj = createHash('sha256').update(`seed-project-${i}`).digest('hex')
    const gen = createHash('sha256').update(`seed-gen-${i}`).digest('hex')
    const dir = path.join(base, owner, proj, gen)
    await fs.mkdir(path.join(dir, 'skills'), { recursive: true, mode: 0o755 })
    await fs.writeFile(path.join(dir, 'manifest.json'), '{"schemaVersion":1}\n', { mode: 0o400 })
  }
}

test('fresh no-selection first start bounds identity, catalogue, realpath and static-module reads across projects', options, async t => {
  const isolated = await createGeoTestDatabase(configured, 'psfirststart')
  const database = new ControlPlaneDatabase({ databaseUrl: isolated.url, databasePoolMax: 2, databaseConnectionTimeoutMs: 2000 })
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ps-first-start-perf-')))
  const realRealpath = fs.realpath
  const realReadFile = fs.readFile
  t.after(async () => {
    fs.realpath = realRealpath
    fs.readFile = realReadFile
    await database.close()
    await isolated.drop()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  await database.migrate()
  const libraryRoot = path.join(root, '.openscience', 'skill-library')
  await fs.mkdir(libraryRoot, { recursive: true, mode: 0o700 })
  // Simulate a populated deployment with 120 existing generation trees (600 entries).
  await seedExistingGenerations(root, 120)

  const userA = { id: `fresh_a_${randomUUID()}` }, projectA = { userId: userA.id, id: 'default' }
  const userB = { id: `fresh_b_${randomUUID()}` }, projectB = { userId: userB.id, id: 'default' }
  for (const [u, p] of [[userA, projectA], [userB, projectB]]) {
    await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES($1,'Fresh','development')", [u.id])
    await database.query("INSERT INTO evimed_control.projects(user_id,id,name,quota_bytes) VALUES($1,$2,'My Research',10485760)", [u.id, p.id])
  }

  const artifacts = new SkillLibraryArtifacts({ root: libraryRoot, parseSkill: parsePersonalSkill, minFreeBytes: 0 })
  const platformCatalogue = createPlatformSkillCatalogue({ rootDir: repoRoot, dataDir: root, packAllowed: () => false, loopxEnabled: true })
  const skills = new SkillLibraryService(database, {
    artifacts,
    platformCatalogue,
    projectAccess: async (actor, selected) => {
      const found = await database.query('SELECT id FROM evimed_control.projects WHERE user_id=$1 AND id=$2', [actor.id, selected.id])
      assert.equal(found.rowCount, 1)
    },
  })
  const plugins = new PluginService(database)
  let identityCalls = 0
  let platformIdCalls = 0
  const origPlatformSkillIds = skills.platformSkillIds.bind(skills)
  skills.platformSkillIds = async (...args) => { platformIdCalls += 1; return origPlatformSkillIds(...args) }

  const runtime = { generationImageIdentity: async () => ({ imageId: `sha256:${'a'.repeat(64)}` }) }
  const service = new PersonalSkillGenerationService(database, {
    config: { dataDir: root, runtimeProvider: 'docker' },
    skillService: skills,
    pluginService: plugins,
    resolveUser: async (p) => (p.userId === userA.id ? userA : userB),
    identities: async () => { identityCalls += 1; return personalSkillRuntimeIdentity(runtime) },
    ledgerBusy: async () => false,
  })

  let realpathCalls = 0
  fs.realpath = async (...args) => { realpathCalls += 1; return realRealpath(...args) }

  const first = await plugins.withAdmission(projectA, () => service.prepareForRuntime(projectA))
  assert.ok(first.reference, 'fresh project still gets a valid immutable generation reference')
  assert.deepEqual(first.pins, [])
  assert.equal(identityCalls, 1, 'identities() is called once per cold start, not twice')
  assert.equal(platformIdCalls, 0, 'platformSkillIds() is skipped when no platform skills are disabled')
  // Old directorySize called fs.realpath O(entries * depth) (~2000+ times for 120 generations);
  // parent-FD traversal resolves each root once, so total realpath calls stay O(1).
  assert.ok(realpathCalls <= 30, `expected O(1) realpath calls (<= 30), observed ${realpathCalls}`)
  const verified = await verifyPersonalSkillGeneration(service.config, projectA, first.reference, `sha256:${'a'.repeat(64)}`)
  assert.deepEqual(verified.pins, [])

  // Second project reuses the cached deployment-owned static module closure digests with 0 .mjs reads.
  let moduleReads = 0
  fs.readFile = async (target, ...rest) => {
    if (String(target).endsWith('.mjs')) moduleReads += 1
    return realReadFile(target, ...rest)
  }
  identityCalls = 0
  realpathCalls = 0
  const second = await plugins.withAdmission(projectB, () => service.prepareForRuntime(projectB))
  assert.ok(second.reference)
  assert.equal(identityCalls, 1)
  assert.equal(platformIdCalls, 0)
  assert.equal(moduleReads, 0, 'second project reuses immutable adapter/permission closure digests')
  assert.ok(realpathCalls <= 30, `expected O(1) realpath calls on second project, observed ${realpathCalls}`)
})

test('project WITH a multi-file personal skill batches storage quota scans, verifies on disk, and reacts to later selection changes', options, async t => {
  const isolated = await createGeoTestDatabase(configured, 'pswithskill')
  const database = new ControlPlaneDatabase({ databaseUrl: isolated.url, databasePoolMax: 2, databaseConnectionTimeoutMs: 2000 })
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ps-with-skill-perf-')))
  const realStatfs = fs.statfs
  t.after(async () => {
    fs.statfs = realStatfs
    await database.close()
    await isolated.drop()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  await database.migrate()
  const libraryRoot = path.join(root, '.openscience', 'skill-library')
  await fs.mkdir(libraryRoot, { recursive: true, mode: 0o700 })

  const user = { id: `owner_${randomUUID()}` }, project = { userId: user.id, id: 'study' }
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES($1,'Researcher','development')", [user.id])
  await database.query("INSERT INTO evimed_control.projects(user_id,id,name,quota_bytes) VALUES($1,$2,'Study',10485760)", [user.id, project.id])

  const artifacts = new SkillLibraryArtifacts({ root: libraryRoot, parseSkill: parsePersonalSkill, minFreeBytes: 0 })
  const platformCatalogue = createPlatformSkillCatalogue({ rootDir: repoRoot, dataDir: root, packAllowed: () => false, loopxEnabled: true })
  const skills = new SkillLibraryService(database, {
    artifacts,
    platformCatalogue,
    projectAccess: async (actor, selected) => {
      const found = await database.query('SELECT id FROM evimed_control.projects WHERE user_id=$1 AND id=$2', [actor.id, selected.id])
      assert.equal(found.rowCount, 1)
    },
  })
  const plugins = new PluginService(database)
  const runtime = { generationImageIdentity: async () => ({ imageId: `sha256:${'b'.repeat(64)}` }) }
  const service = new PersonalSkillGenerationService(database, {
    config: { dataDir: root, runtimeProvider: 'docker' },
    skillService: skills,
    pluginService: plugins,
    resolveUser: async () => user,
    identities: () => personalSkillRuntimeIdentity(runtime),
    ledgerBusy: async () => false,
  })

  // Create a personal skill with 3 resource files (5 total generation files including SKILL.md and manifest.json).
  const resources = []
  for (const name of ['references/a.txt', 'references/b.txt', 'scripts/helper.py']) {
    const bytes = Buffer.from(`content for ${name}\n`)
    const hex = createHash('sha256').update(bytes).digest('hex')
    await artifacts.publish(user, `blobs/${hex}`, bytes)
    resources.push({ id: `resource:${hex}`, path: name, digest: `sha256:${hex}`, size: bytes.length })
  }
  const skill = await skills.saveContent(user, `skill:${randomUUID()}`, {
    expectedRevision: 0, title: 'Multi-file method', description: 'Checks batched publication', instructions: 'Use references/a.txt and scripts/helper.py.',
  }, resources)
  await skills.saveProjectSelections(user, project, { expectedRevision: 0, skills: [{ skillId: skill.id, revision: 1 }] })

  let statfsCalls = 0
  fs.statfs = async (...args) => { statfsCalls += 1; return realStatfs(...args) }

  const candidate = await plugins.withAdmission(project, () => service.prepareForRuntime(project))
  assert.ok(candidate.reference)
  assert.equal(candidate.pins.length, 1)
  assert.equal(candidate.pins[0].skillId, skill.id)
  assert.equal(candidate.pins[0].resources.length, 3)
  // Old code ran 5 separate advisory-lock quota scans (once per file); batched publication runs 1.
  assert.equal(statfsCalls, 1, 'multi-file generation runs one batched global quota check, not one per file')

  const verified = await verifyPersonalSkillGeneration(service.config, project, candidate.reference, `sha256:${'b'.repeat(64)}`)
  assert.equal(verified.files.length, 4)
  assert.equal((await parsePersonalSkill(verified.mountRoot, { expectedName: skill.payload.nativeName })).instructions, 'Use references/a.txt and scripts/helper.py.')
  for (const resource of resources) {
    const file = path.join(verified.mountRoot, skill.payload.nativeName, resource.path)
    assert.equal((await fs.stat(file)).mode & 0o7777, 0o444)
    assert.equal(await fs.readFile(file, 'utf8'), `content for ${resource.path}\n`)
  }

  // Re-reconciling the exact same already-published generation reuses immutable files with 0 quota scans.
  statfsCalls = 0
  const repeated = await plugins.withAdmission(project, () => service.reconcile(user, project))
  assert.equal(repeated.reference.generationHash, candidate.reference.generationHash)
  assert.equal(statfsCalls, 0, 'reconciling an already-published generation reuses immutable files with zero quota scans')

  // Later selection change (disabling a platform skill) takes effect on next start and publishes a new verified generation.
  let platformIdCalls = 0
  const origPlatformSkillIds = skills.platformSkillIds.bind(skills)
  skills.platformSkillIds = async (...args) => { platformIdCalls += 1; return origPlatformSkillIds(...args) }
  await plugins.withAdmission(project, () => skills.saveProjectPlatform(user, project, { expectedRevision: 1, disabled: ['curated:matplotlib'] }))
  const updated = await plugins.withAdmission(project, () => service.prepareForRuntime(project))
  assert.notEqual(updated.reference.generationHash, candidate.reference.generationHash)
  assert.ok(platformIdCalls >= 1, 'platformSkillIds() runs once a platform skill is disabled')
  const verifiedUpdated = await verifyPersonalSkillGeneration(service.config, project, updated.reference, `sha256:${'b'.repeat(64)}`)
  assert.deepEqual(verifiedUpdated.platformSkills, { disabled: ['curated:matplotlib'], disabledPlugins: [] })
  assert.equal(verifiedUpdated.pins.length, 1)
})
