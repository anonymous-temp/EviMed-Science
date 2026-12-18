import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { canonicalJson, extensionGenerationIdentity, personalSkillName, canonicalPersonalSkillResourcePath } from '@evimed/domain'
import { ProductDocuments, ProductJobs } from './productStore.mjs'
import { selectPersonalSkillMounts } from './personalSkillMount.mjs'
import { HttpError, openScopedDirectoryNoFollow, openScopedFileNoFollow, readStableFileHandle, writeFileExclusiveNoFollow, assertProjectCapacity, directorySize, DEFAULT_SCAN_ENTRIES } from './security.mjs'

/** The configured project scan bound, or its default when the configuration holds none. @param {unknown} value @returns {number} */
const scanBound = (value) => (Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : DEFAULT_SCAN_ENTRIES)
import { normalizeDisabledPlatformSkills, normalizeDisabledBuiltinPlugins, platformSkillRequirement } from '@evimed/domain/platform-skill-policy'

export const PERSONAL_SKILLS_RUNTIME_DIR = '/opt/evimed/personal-skills'
const sha = value => createHash('sha256').update(value).digest('hex')
const HEX = /^[a-f0-9]{64}$/u
const DIGEST = /^sha256:[a-f0-9]{64}$/u
const fail = () => new HttpError(400, 'extension_contract_invalid', 'The personal skill generation is invalid.')
const stateId = project => `personal-skills:project:${project.id}`
/** Domain identity plus authoritative account/project epochs and the selection CAS version.
 * @param {any} identity @param {any} scope @param {number} selectionRevision @param {any} [platformSkills] */
const generationIdentity = (identity, scope, selectionRevision, platformSkills) => sha(canonicalJson({
  identity: extensionGenerationIdentity(identity, { ownerId: identity.ownerId, projectId: identity.projectId }, sha), scope, selectionRevision,
  ...(platformSkills ? { platformSkills } : {}),
}))

/** The private controller never accepts an arbitrary mount or another owner's reference. @param {any} project @param {any} value */
export function validatePersonalGenerationReference(project, value) {
  if (value === null || value === undefined) return null
  if (!value || Object.keys(value).sort().join(',') !== 'generationHash,ownerHash,projectHash'
    || value.ownerHash !== sha(project.userId) || value.projectHash !== sha(project.id) || !HEX.test(value.generationHash)) throw fail()
  return { ownerHash: value.ownerHash, projectHash: value.projectHash, generationHash: value.generationHash }
}
/** @param {any} config @param {any} reference */
export function personalGenerationRoot(config, reference) {
  if (!reference || !HEX.test(reference.ownerHash) || !HEX.test(reference.projectHash) || !HEX.test(reference.generationHash)) throw fail()
  return path.join(config.dataDir, '.openscience', 'personal-skill-generations', reference.ownerHash, reference.projectHash, reference.generationHash)
}
/** Only an internal selected path strips the fixed namespace prefix.
 * @param {string} value @param {boolean} [selected] @param {Map<string,string>} [prefixes] */
function filePath(value, selected = false, prefixes) {
  if (typeof value !== 'string') throw fail()
  const parts = value.split('/')
  const prefix = selected ? parts.slice(0, 2).join('/') + '/' : ''
  if (selected && (parts[0] !== 'skills' || !/^personal-[a-f0-9]{16}-[a-f0-9]{32}$/u.test(parts[1]))) throw fail()
  const relative = selected ? parts.slice(2).join('/') : value
  try { if (canonicalPersonalSkillResourcePath(relative, prefixes).path !== relative) throw fail() }
  catch { throw fail() }
  return prefix + relative
}
/** @param {string} value */
const selectedKey = value => value.split('/').slice(0, 2).join('/') + '/' + canonicalPersonalSkillResourcePath(value.split('/').slice(2).join('/')).key
/** Independent generation verification shared by the controller and trusted runtime planner.
 * Manifest content never grants filesystem or execution authority.
 * @param {any} config @param {any} project @param {any} reference @param {string|null} [expectedImage] */
export async function verifyPersonalSkillGeneration(config, project, reference, expectedImage = null) {
  const checked = validatePersonalGenerationReference(project, reference)
  if (!checked) return null
  const root = personalGenerationRoot(config, checked)
  for (const privateRoot of [path.dirname(path.dirname(root)), path.dirname(root), root]) {
    const directory = await openScopedDirectoryNoFollow(config.dataDir, privateRoot)
    try { if ((directory.stat.mode & 0o7777) !== 0o700) throw fail() }
    finally { await directory.handle.close() }
  }
  const input = await openScopedFileNoFollow(config.dataDir, path.join(root, 'manifest.json'))
  let bytes
  try { if (input.stat.size > 1024 * 1024 || (input.stat.mode & 0o7777) !== 0o400) throw fail(); bytes = await readStableFileHandle(input.handle, input.stat) }
  finally { await input.handle.close() }
  let manifest
  try { manifest = JSON.parse(bytes.toString('utf8')) } catch { throw fail() }
  const keys = Object.keys(manifest).filter(key => key !== 'platformSkills').sort().join(',')
  if (keys !== 'files,identity,pins,reference,schemaVersion,scope,selectionRevision'
    || manifest.schemaVersion !== 1 || canonicalJson(manifest.reference) !== canonicalJson(checked)
    || bytes.toString('utf8') !== `${canonicalJson(manifest)}\n` || !Array.isArray(manifest.files) || manifest.files.length > 512
    || !Array.isArray(manifest.pins) || manifest.pins.length > 64 || !Number.isSafeInteger(manifest.selectionRevision)
    || manifest.identity.ownerId !== project.userId || manifest.identity.projectId !== project.id
    || (expectedImage && manifest.identity.baseRuntimeImageDigest !== expectedImage)
    || generationIdentity(manifest.identity, manifest.scope, manifest.selectionRevision, manifest.platformSkills) !== checked.generationHash) throw fail()
  if (manifest.platformSkills && (Object.keys(manifest.platformSkills).some(key => !['disabled', 'disabledPlugins'].includes(key))
    || canonicalJson(normalizeDisabledPlatformSkills(manifest.platformSkills.disabled)) !== canonicalJson(manifest.platformSkills.disabled)
    || manifest.platformSkills.disabledPlugins !== undefined && canonicalJson(normalizeDisabledBuiltinPlugins(manifest.platformSkills.disabledPlugins)) !== canonicalJson(manifest.platformSkills.disabledPlugins)
    || manifest.platformSkills.disabled.some(id => platformSkillRequirement(id).required))) throw fail()
  const seen = new Set()
  const contents = new Map(), prefixMaps = new Map()
  let total = 0
  for (const item of manifest.files) {
    if (!item || Object.keys(item).sort().join(',') !== 'digest,path,size') throw fail()
    const native = item.path.split('/')[1]
    if (!prefixMaps.has(native)) prefixMaps.set(native, new Map())
    const relative = filePath(item.path, true, prefixMaps.get(native))
    if (!relative.startsWith('skills/') || seen.has(selectedKey(relative)) || !DIGEST.test(item.digest)
      || !Number.isSafeInteger(item.size) || item.size < 0 || item.size > 4 * 1024 * 1024 || (total += item.size) > 64 * 1024 * 1024) throw fail()
    seen.add(selectedKey(relative))
    const file = await openScopedFileNoFollow(config.dataDir, path.join(root, relative))
    try {
      const content = await readStableFileHandle(file.handle, file.stat)
      if (file.stat.size !== item.size || (file.stat.mode & 0o7777) !== 0o444 || `sha256:${sha(content)}` !== item.digest) throw fail()
      contents.set(relative, content)
    } finally { await file.handle.close() }
  }
  const declared = new Set()
  for (const pin of manifest.pins) {
    if (pin.nativeName !== personalSkillName(project.userId, pin.skillId, sha) || pin.ownerHash !== checked.ownerHash || pin.contentId !== pin.digest?.slice(7)
      || !manifest.identity.skills.some(item => item.skillId === pin.skillId && item.revision === pin.revision && item.digest === pin.digest)
      || !seen.has(`skills/${pin.nativeName}/skill.md`) || !Array.isArray(pin.resources) || pin.resources.length > 128) throw fail()
    declared.add(`skills/${pin.nativeName}/skill.md`)
    for (const resource of pin.resources) {
      const resourceKey = `skills/${pin.nativeName}/` + canonicalPersonalSkillResourcePath(resource.path).key
      if (declared.has(resourceKey) || resourceKey.split('/').at(-1) === 'skill.md') throw fail()
      declared.add(resourceKey)
      filePath(resource.path)
      const content = contents.get(`skills/${pin.nativeName}/${resource.path}`)
      if (!content || resource.id !== `resource:${sha(content)}` || resource.digest !== `sha256:${sha(content)}` || resource.size !== content.length) throw fail()
    }
    const file = new TextDecoder('utf-8', { fatal: true }).decode(contents.get(`skills/${pin.nativeName}/SKILL.md`))
    if (`sha256:${sha(canonicalJson({ file, resources: pin.resources }))}` !== pin.digest) throw fail()
  }
  if (declared.size !== seen.size || [...declared].some(key => !seen.has(key))) throw fail()
  if (manifest.identity.skills.length !== manifest.pins.length || new Set(manifest.pins.map(pin => pin.skillId)).size !== manifest.pins.length) throw fail()
  // Detect unmanifested files and any symbolic/special entry, including directories.
  const actual = new Set()
  const expectedDirectories = new Set(['', 'skills'])
  for (const file of manifest.files) {
    const parts = file.path.split('/')
    for (let depth = 1; depth < parts.length; depth++) expectedDirectories.add(parts.slice(0, depth).join('/'))
  }
  let count = 0
  const walk = async directoryPath => {
    const opened = await openScopedDirectoryNoFollow(config.dataDir, directoryPath)
    try {
      const relative = path.relative(root, directoryPath).split(path.sep).join('/')
      if (!expectedDirectories.has(relative) || (opened.stat.mode & 0o7777) !== (relative ? 0o755 : 0o700)) throw fail()
      for (const entry of await fs.readdir(opened.path, { withFileTypes: true })) {
        if (++count > 1024) throw fail()
        const target = path.join(directoryPath, entry.name)
        if (entry.isDirectory()) { await walk(target); continue }
        if (!entry.isFile()) throw fail()
        const relativeFile = path.relative(root, target).split(path.sep).join('/')
        if (relativeFile !== relativeFile.normalize('NFC') || relativeFile !== 'manifest.json' && !contents.has(relativeFile)) throw fail()
        const key = relativeFile === 'manifest.json' ? relativeFile : selectedKey(filePath(relativeFile, true))
        if (actual.has(key)) throw fail()
        actual.add(key)
      }
    } finally { await opened.handle.close() }
  }
  await walk(root)
  if (actual.size !== seen.size + 1 || !actual.has('manifest.json') || [...seen].some(name => !actual.has(name))) throw fail()
  return { reference: checked, pins: manifest.pins, selectionRevision: manifest.selectionRevision, identity: manifest.identity,
    scope: manifest.scope, root, mountRoot: path.join(root, 'skills'), files: manifest.files, platformSkills: manifest.platformSkills ?? { disabled: [] } }
}

/** Product documents/jobs remain the only durable state. Identity callbacks are trusted deployment authority. */
/**
 * The package identity of a personal generation: which skills, at which
 * revision and digest, and nothing about the image the bytes were published
 * for. A generation's own identity (its reference) embeds the runtime image, so
 * a release changes it for every project while the skills in it stay what they
 * were; "did the selection change" is asked of this, never of the reference.
 * @param {any} generation @returns {string[]}
 */
export function personalPackageIdentity(generation) {
  return [...(generation?.pins ?? []).map((/** @type {any} */ pin) => `${pin.skillId}\0${pin.revision}\0${pin.digest}`),
    ...(generation?.platformSkills?.disabled ?? []).map(id => `disabled-platform:${id}`),
    ...(generation?.platformSkills?.disabledPlugins ?? []).map(id => `disabled-plugin:${id}`)].sort()
}

/** Whether two personal generations hold the same skills, whatever image each was published for.
 *  @param {any} left @param {any} right */
export function samePersonalPackages(left, right) {
  return canonicalJson(personalPackageIdentity(left)) === canonicalJson(personalPackageIdentity(right))
}

/** Whether a stored generation was published for the identity this deployment runs now.
 *  @param {any} identity @param {any} candidate */
export function personalGenerationCompatible(identity, candidate) {
  return !!identity && !!candidate?.reference
    && ['baseRuntimeImageDigest', 'adapterRevision', 'permissionProfileRevision'].every(key => identity[key] === candidate.identity?.[key])
}

/**
 * Which stored generation a cold start mounts, or null for no personal skills.
 *
 * What is already installed and still wanted comes first. After a release the
 * installed generation was published for the old image, so the generation the
 * reconcile published for the new one is what remains — and it is the same
 * skills (`samePersonalPackages`), republished. That one is mounted even while
 * the ledger is busy: the ledger guard exists so a *changed* selection is not
 * mounted under work in flight, and a republish of the installed skills changes
 * nothing a run could notice. Used to drop them, so a release unmounted a
 * project's personal skills whenever a stale `running` row sat in its ledger.
 * @param {{ state: any, identity: any, busy: () => Promise<boolean> }} input
 * @returns {Promise<any | null>}
 */
export async function personalGenerationForStart({ state, identity, busy }) {
  const desired = state?.payload.desired
  const installed = [state?.payload.effective, state?.payload.lastGood]
  const permitted = (/** @type {any} */ candidate) => personalGenerationCompatible(identity, candidate) && (candidate.pins ?? []).every((/** @type {any} */ pin) =>
    (desired?.pins ?? []).some((/** @type {any} */ wanted) => wanted.skillId === pin.skillId && wanted.revision === pin.revision && wanted.digest === pin.digest))
  const found = installed.find(permitted)
  if (found && (samePersonalPackages(found, desired) || await busy())) return found
  if (!personalGenerationCompatible(identity, desired)) return null
  const republish = installed.some(old => old?.reference && samePersonalPackages(old, desired))
  return !republish && await busy() ? null : desired
}

export class PersonalSkillGenerationService {
  /** @param {any} database @param {{config:any,skillService:any,pluginService:any,resolveUser:(project:any)=>Promise<any>,identities:(project:any)=>Promise<any>,ledgerBusy?:(project:any)=>Promise<boolean>,documents?:any,jobs?:any}} options */
  constructor(database, { config, skillService, pluginService, resolveUser, identities, ledgerBusy = async () => true,
    documents = new ProductDocuments(database), jobs = new ProductJobs(database) }) {
    this.database = database; this.config = config; this.skills = skillService; this.plugins = pluginService
    this.resolveUser = resolveUser; this.identities = identities; this.ledgerBusy = ledgerBusy; this.documents = documents; this.jobs = jobs
  }
  /** @param {any} project @param {any} [resolvedUser] */
  async current(project, resolvedUser = null) {
    const user = resolvedUser ?? await this.resolveUser(project)
    if (!resolvedUser) await this.skills.requireProject(user, project)
    return this.documents.get(user.id, 'extension-generation', stateId(project))
  }
  /** A cold runtime must earn a new epoch-bound proof even when its immutable bytes did not change.
   * Reuse the same leased apply worker; a serving restart never synthesizes an effective state.
   * @param {any} project @param {any} captured @param {string|null} runtimeGeneration */
  async requestRuntimeProof(project, captured, runtimeGeneration) {
    if (!captured?.reference || !runtimeGeneration) return null
    const user = await this.resolveUser(project)
    return this.database.transaction(client => this.database.withTransactionClient(client, async () => {
      const scope = await this.plugins.scope(user, project, client), current = await this.current(project)
      const candidate = current?.payload.desired
      if (candidate?.reference?.generationHash !== captured.reference.generationHash || candidate.selectionRevision !== captured.selectionRevision) return null
      if (current.payload.runtimeGeneration === runtimeGeneration && current.payload.effective?.reference?.generationHash === captured.reference.generationHash) return null
      const pending = await client.query(`SELECT id FROM evimed_product.jobs WHERE user_id=$1 AND project_id=$2 AND kind='personal-skill-apply'
        AND status IN ('queued','running') AND payload->>'generationHash'=$3 AND (payload->>'selectionRevision')::integer=$4
        AND (payload->>'proofRuntimeGeneration' IS NULL OR payload->>'proofRuntimeGeneration'=$5) LIMIT 1`,
      [user.id, project.id, captured.reference.generationHash, captured.selectionRevision, runtimeGeneration])
      if (pending.rows.length) return null
      return this.jobs.enqueue(user.id, 'personal-skill-apply', { stateRevision: current.revision, generationHash: captured.reference.generationHash,
        selectionRevision: captured.selectionRevision, accountCreatedAt: scope.accountCreatedAt, projectCreatedAt: scope.projectCreatedAt, proofRuntimeGeneration: runtimeGeneration },
      { idempotencyKey: `personal-skill-proof:${project.id}:${sha(runtimeGeneration + ':' + captured.reference.generationHash)}`, projectId: project.id, maxAttempts: 3, transactionClient: client })
    }))
  }
  /** The persisted choice survives a preparation refusal; no runtime effect is claimed.
   * @param {any} user @param {any} project @param {number} selectionRevision */
  async recordFailure(user, project, selectionRevision) {
    await this.skills.requireProject(user, project)
    const selection = await this.skills.projectSelections(user, project, { activation: false })
    if (selection.revision !== selectionRevision) return
    const current = await this.current(project)
    return this.documents.put(user.id, 'extension-generation', stateId(project), {
      desired: { reference: null, selectionRevision, pins: [], platformSkills: { disabled: selection.payload.disabledPlatformSkills ?? [], disabledPlugins: selection.payload.disabledBuiltinPlugins ?? [] } },
      effective: current?.payload.effective ?? null, lastGood: current?.payload.lastGood ?? null, runtimeGeneration: current?.payload.runtimeGeneration ?? null, phase: 'failed', error: 'personal_skill_apply_failed',
    }, { expectedRevision: current?.revision ?? 0, projectId: project.id })
  }
  /** @param {any} user @param {any} project @param {{identity?:any}} [options] */
  async reconcile(user, project, options = {}) {
    await this.skills.requireProject(user, project)
    await this.skills.initializeProject(user, project)
    if (!['docker', 'agentbay'].includes(String(this.config.runtimeProvider ?? 'docker'))) throw new HttpError(503, 'product_state_unavailable', 'Personal skill runtime mounting is unavailable for this provider.')
    const selected = await selectPersonalSkillMounts({ service: this.skills, user, project })
    const borrowedScope = this.plugins.borrowAdmission(`${user.id}:${project.id}`, client => this.plugins.scope(user, project, client))
    const scope = borrowedScope ? await borrowedScope : await this.database.transaction(client => this.plugins.scope(user, project, client))
    let trusted
    try { trusted = options.identity ?? await this.identities(project) }
    catch {
      return this.database.transaction(client => this.database.withTransactionClient(client, async () => {
        const locked = await client.query(`SELECT revision FROM evimed_product.documents WHERE user_id=$1 AND kind='extension-defaults'
          AND id=$2 AND deleted_at IS NULL FOR SHARE`, [user.id, `skills:project:${project.id}`])
        if (locked.rows[0]?.revision !== selected.selectionRevision) throw new HttpError(409, 'product_revision_conflict', 'Project skills changed.')
        const old = await this.documents.get(user.id, 'extension-generation', stateId(project))
        if (old?.payload.desired?.waiting && old.payload.desired.selectionRevision === selected.selectionRevision) return old.payload.desired
        const pending = { reference: null, pins: [], identity: null, scope, selectionRevision: selected.selectionRevision, platformSkills: selected.platformSkills,
          findings: [...selected.findings, { code: 'runtime_image_unavailable' }], waiting: true }
        const row = await this.documents.put(user.id, 'extension-generation', stateId(project), { desired: pending,
          effective: old?.payload.effective ?? null, lastGood: old?.payload.lastGood ?? null, runtimeGeneration: old?.payload.runtimeGeneration ?? null, phase: 'waiting', error: 'runtime_image_unavailable' },
        { expectedRevision: old?.revision ?? 0, projectId: project.id })
        await this.jobs.enqueue(user.id, 'personal-skill-apply', { stateRevision: row.revision, generationHash: null,
          selectionRevision: selected.selectionRevision, accountCreatedAt: scope.accountCreatedAt, projectCreatedAt: scope.projectCreatedAt },
        { idempotencyKey: `personal-skill-apply:${project.id}:${row.revision}`, projectId: project.id, maxAttempts: 3, transactionClient: client })
        return pending
      }))
    }
    if (!trusted || Object.keys(trusted).sort().join(',') !== 'adapterRevision,baseRuntimeImageDigest,permissionProfileRevision'
      || Object.values(trusted).some(value => !DIGEST.test(String(value)))) throw fail()
    const identity = { ownerId: user.id, projectId: project.id, ...trusted, selections: [],
      skills: selected.skills.map(pin => ({ skillId: pin.skillId, revision: pin.revision, digest: pin.digest })) }
    const generationHash = generationIdentity(identity, scope, selected.selectionRevision, selected.platformSkills)
    const reference = { ownerHash: sha(user.id), projectHash: sha(project.id), generationHash }
    const root = personalGenerationRoot(this.config, reference)
    const files = []; const pins = []; let total = 0
    /** @type {{ relative: string, target: string, mode: number, bytes: Buffer }[]} */
    const staged = []
    const ownerRoot = path.join(this.config.dataDir, '.openscience', 'personal-skill-generations', reference.ownerHash)
    const owned = await openScopedDirectoryNoFollow(this.config.dataDir, ownerRoot, { create: true })
    await owned.handle.close()
    /** @param {string} relative @param {Buffer} bytes */
    const stageFile = (relative, bytes) => {
      const target = path.join(root, filePath(relative, relative.startsWith('skills/')))
      const mode = relative.startsWith('skills/') ? 0o444 : 0o400
      staged.push({ relative, target, mode, bytes })
    }
    /** @param {string} relative @param {Buffer} bytes */
    const stageSkillFile = (relative, bytes) => {
      if (files.length >= 512 || (total += bytes.length) > 64 * 1024 * 1024) throw fail()
      stageFile(relative, bytes)
      files.push({ path: relative, size: bytes.length, digest: `sha256:${sha(bytes)}` })
    }
    /** @param {{ target: string, mode: number, bytes: Buffer }} entry @returns {Promise<boolean>} */
    const reuseExisting = async (entry) => {
      let existing
      try { existing = await openScopedFileNoFollow(this.config.dataDir, entry.target) }
      catch (error) { if (!['ENOENT', 'file_not_found'].includes(error.code)) throw error; return false }
      try {
        if (existing.stat.size !== entry.bytes.length || !entry.bytes.equals(await readStableFileHandle(existing.handle, existing.stat))) throw fail()
        if ((existing.stat.mode & 0o7777) !== entry.mode) await existing.handle.chmod(entry.mode)
        return true
      } finally { await existing.handle.close() }
    }
    for (const pin of selected.skills) {
      const row = await this.skills.atRevision(user, pin.skillId, pin.revision)
      if (row.payload.digest !== pin.digest) throw fail()
      const original = await this.skills.artifacts.preparedRoot(user, row.payload)
      pins.push({ ...pin, resources: row.payload.resources })
      const opened = await openScopedFileNoFollow(this.skills.artifacts.root, path.join(original, pin.nativeName, 'SKILL.md'))
      try { stageSkillFile(`skills/${pin.nativeName}/SKILL.md`, await readStableFileHandle(opened.handle, opened.stat)) }
      finally { await opened.handle.close() }
      for (const resource of row.payload.resources) {
        if (canonicalPersonalSkillResourcePath(resource.path.split('/').at(-1)).key === 'skill.md') throw fail()
        stageSkillFile(`skills/${pin.nativeName}/${filePath(resource.path)}`, await this.skills.artifacts.read(user, { resource }))
      }
    }
    const manifest = { schemaVersion: 1, reference, identity, scope, selectionRevision: selected.selectionRevision, platformSkills: selected.platformSkills,
      pins, files: files.sort((a, b) => a.path.localeCompare(b.path)) }
    const manifestBytes = Buffer.from(`${canonicalJson(manifest)}\n`)
    if (manifestBytes.length > 1024 * 1024) throw fail()
    stageFile('manifest.json', manifestBytes)
    // Reusing an immutable generation consumes no new bytes and takes no global
    // storage lock, even at capacity. Missing files are quota-checked and written
    // in a single rollback-only advisory-lock batch.
    /** @type {{ relative: string, target: string, mode: number, bytes: Buffer }[]} */
    const missing = []
    for (const entry of staged) {
      if (!(await reuseExisting(entry))) missing.push(entry)
    }
    if (missing.length > 0) {
      // Only the advisory lock is a database effect here. Rolling back this
      // savepoint releases it as soon as the quota-checked bytes are on disk,
      // even when project admission will stay open through kernel startup.
      await this.database.transaction(async client => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ['evimed-personal-skill-storage'])
        /** @type {{ relative: string, target: string, mode: number, bytes: Buffer }[]} */
        const toWrite = []
        for (const entry of missing) {
          if (!(await reuseExisting(entry))) toWrite.push(entry)
        }
        if (toWrite.length === 0) return
        const incomingBytes = toWrite.reduce((sum, entry) => sum + entry.bytes.length, 0)
        const globalRoot = path.dirname(ownerRoot)
        const extensionRoot = path.join(this.config.dataDir, '.openscience', 'extension-generations')
        const extensionBytesPromise = (async () => {
          try {
            const companion = await openScopedDirectoryNoFollow(this.config.dataDir, extensionRoot)
            await companion.handle.close()
            return await directorySize(extensionRoot, { maxEntries: 50000 })
          } catch (error) {
            if (!['ENOENT', 'file_not_found'].includes(error.code)) throw error
            return 0
          }
        })()
        const [, extensionBytes, globalBytes, libraryBytes, disk] = await Promise.all([
          assertProjectCapacity({ baseDir: ownerRoot, maxBytes: 256 * 1024 * 1024 }, toWrite[0].target, incomingBytes, { maxProjectUsageScanEntries: scanBound(this.config?.maxProjectUsageScanEntries) }),
          extensionBytesPromise,
          directorySize(globalRoot, { maxEntries: 50000 }),
          directorySize(this.skills.artifacts.root, { maxEntries: 50000 }),
          fs.statfs(globalRoot),
        ])
        const used = globalBytes + libraryBytes + extensionBytes
        if (used + incomingBytes > this.skills.artifacts.maxGlobalBytes || disk.bavail * disk.bsize < incomingBytes + this.skills.artifacts.minFreeBytes) {
          throw new HttpError(503, 'extension_storage_capacity', 'Personal skill generation is waiting for storage space.')
        }
        for (const entry of toWrite) {
          try {
            await writeFileExclusiveNoFollow(this.config.dataDir, entry.target, entry.bytes, { mode: entry.mode })
          } catch (error) {
            if (error.code !== 'EEXIST') throw error
            const existing = await openScopedFileNoFollow(this.config.dataDir, entry.target)
            try { if (existing.stat.size !== entry.bytes.length || !entry.bytes.equals(await readStableFileHandle(existing.handle, existing.stat))) throw fail() }
            finally { await existing.handle.close() }
          }
          // A restrictive web-process umask must not make the selected projection
          // unreadable to its distinct runtime UID. Clamp through the vetted FD.
          const written = await openScopedFileNoFollow(this.config.dataDir, entry.target)
          try { if ((written.stat.mode & 0o7777) !== entry.mode) await written.handle.chmod(entry.mode) }
          finally { await written.handle.close() }
        }
      }, { rollbackOnly: true })
    }
    // Only the selected mount subtree is readable across runtime UIDs; the
    // owner/project/generation ancestors and its manifest remain private.
    const readableDirectories = new Set(['skills'])
    for (const file of files) {
      const parts = file.path.split('/')
      for (let depth = 1; depth < parts.length; depth++) readableDirectories.add(parts.slice(0, depth).join('/'))
    }
    for (const relative of readableDirectories) {
      const directory = await openScopedDirectoryNoFollow(this.config.dataDir, path.join(root, relative), { create: true })
      try { if ((directory.stat.mode & 0o7777) !== 0o755) await directory.handle.chmod(0o755) }
      finally { await directory.handle.close() }
    }
    await verifyPersonalSkillGeneration(this.config, project, reference, trusted.baseRuntimeImageDigest)
    const candidate = { reference, pins, selectionRevision: selected.selectionRevision, platformSkills: selected.platformSkills, findings: selected.findings, identity, scope }
    return this.database.transaction(client => this.database.withTransactionClient(client, async () => {
      const locked = await client.query(`SELECT revision FROM evimed_product.documents WHERE user_id=$1 AND kind='extension-defaults'
        AND id=$2 AND deleted_at IS NULL FOR SHARE`, [user.id, `skills:project:${project.id}`])
      if (locked.rows[0]?.revision !== selected.selectionRevision) throw new HttpError(409, 'product_revision_conflict', 'Project skills changed before publication.')
      const freshScope = await this.plugins.scope(user, project, client)
      if (canonicalJson(freshScope) !== canonicalJson(scope)) throw new HttpError(409, 'plugin_generation_changed', 'Project ownership changed.')
      const immutableId = `personal-skills:generation:${generationHash}`
      const immutable = await this.documents.get(user.id, 'extension-generation', immutableId)
      if (!immutable) await this.documents.put(user.id, 'extension-generation', immutableId, candidate, { expectedRevision: 0, projectId: project.id })
      else if (canonicalJson(immutable.payload) !== canonicalJson(candidate)) throw fail()
      const old = await this.documents.get(user.id, 'extension-generation', stateId(project))
      if (old?.payload.desired?.reference?.generationHash === generationHash && old.payload.desired.selectionRevision === selected.selectionRevision) return old.payload.desired
      const state = await this.documents.put(user.id, 'extension-generation', stateId(project), { desired: candidate,
        effective: old?.payload.effective ?? null, lastGood: old?.payload.lastGood ?? null, runtimeGeneration: old?.payload.runtimeGeneration ?? null, phase: 'waiting', error: null },
      { expectedRevision: old?.revision ?? 0, projectId: project.id })
      await this.jobs.enqueue(user.id, 'personal-skill-apply', { stateRevision: state.revision, generationHash,
        selectionRevision: selected.selectionRevision, accountCreatedAt: scope.accountCreatedAt, projectCreatedAt: scope.projectCreatedAt },
      { idempotencyKey: `personal-skill-apply:${project.id}:${state.revision}`, projectId: project.id, maxAttempts: 3, transactionClient: client })
      return candidate
    }))
  }
  /** A saved choice a start could not prepare or prove. The runtime starts on the ordinary baseline, and the state says the
   * choice is not in effect yet, so the page never claims it is; the next start prepares it again (`prepareForRuntime`
   * reconciles a desired generation that has no reference). Best effort: a failure to record never fails the start.
   * @param {any} user @param {any} project @param {number} selectionRevision @param {string} code */
  async recordUnavailable(user, project, selectionRevision, code) {
    const selection = await this.skills.projectSelections(user, project, { activation: false })
    if (selection.revision !== selectionRevision) return null
    const current = await this.current(project)
    if (current?.payload.desired?.selectionRevision === selectionRevision && !current.payload.desired.reference && current.payload.error === code) return current
    return this.documents.put(user.id, 'extension-generation', stateId(project), {
      desired: { reference: null, selectionRevision, pins: [], findings: [{ code }],
        platformSkills: { disabled: selection.payload.disabledPlatformSkills ?? [], disabledPlugins: selection.payload.disabledBuiltinPlugins ?? [] } },
      effective: current?.payload.effective ?? null, lastGood: current?.payload.lastGood ?? null, runtimeGeneration: current?.payload.runtimeGeneration ?? null,
      phase: 'waiting', error: code,
    }, { expectedRevision: current?.revision ?? 0, projectId: project.id })
  }
  /** Existing effective bytes survive cold recovery; only first-ever idle startup may use desired.
   * A project's optional choices (a platform skill or an annotation/diagram integration switched off, a personal skill
   * switched on) never keep it from starting: what cannot be prepared or proven starts on the ordinary baseline and is
   * recorded as not in effect (owner rulings 2026-10-10: no new hard block, a failure degrades and keeps the rest).
   * @param {any} project */
  async prepareForRuntime(project) {
    const user = await this.resolveUser(project)
    await this.skills.requireProject(user, project)
    let state = await this.current(project, user)
    const selection = await this.skills.projectSelections(user, project, { activation: false })
    const identity = await this.identities(project).catch(() => null)
    /** @param {string|null} code what kept the saved choice out of this start, recorded for the page; null when the state already says it */
    const baseline = async code => {
      if (code) await this.recordUnavailable(user, project, selection.revision, code).catch(() => null)
      return { reference: null, pins: [], selectionRevision: selection.revision, findings: [] }
    }
    const compatible = candidate => personalGenerationCompatible(identity, candidate)
    let reconciled = null
    if (!identity || !state || state.payload.desired?.selectionRevision !== selection.revision
      || !compatible(state.payload.desired)) {
      try {
        reconciled = await this.reconcile(user, project, identity ? { identity } : undefined)
        state = await this.current(project, user)
      }
      catch { return baseline('runtime_composition_unavailable') }
    }
    // Cold recovery must not depend on a retired image. Existing active runtime
    // entries keep their captured pins; this only selects bytes for a new start.
    // An unavailable identity was recorded by `reconcile` itself (`runtime_image_unavailable`).
    if (!identity) return baseline(null)
    // No candidate: a changed selection is not mounted under work in flight, and its apply job is already queued.
    const candidate = await personalGenerationForStart({ state, identity, busy: () => this.ledgerBusy(project) })
    if (!candidate) return baseline(null)
    // `reconcile` just verified this exact immutable generation against the
    // same image digest; avoid re-walking the tree back-to-back. Every non-
    // freshly-reconciled candidate (and every provider/controller launch) still
    // verifies independently.
    const freshlyVerified = reconciled?.reference?.generationHash === candidate.reference?.generationHash
      && reconciled?.identity?.baseRuntimeImageDigest === identity.baseRuntimeImageDigest
    if (!freshlyVerified) {
      try { await verifyPersonalSkillGeneration(this.config, project, candidate.reference, identity.baseRuntimeImageDigest) }
      catch { return baseline('runtime_composition_unavailable') }
    }
    // Startup is not proof: markEffective remains the leased worker's decision.
    return candidate
  }
  /** @param {any} project @param {any} candidate @param {string} runtimeGeneration @param {any} [transactionClient] */
  async markEffective(project, candidate, runtimeGeneration, transactionClient = null) {
    const current = await this.documents.get(project.userId, 'extension-generation', stateId(project))
    if (current?.payload.desired?.reference.generationHash !== candidate.reference.generationHash) throw new HttpError(409, 'product_revision_conflict', 'Project skill generation changed.')
    return this.documents.put(project.userId, 'extension-generation', stateId(project), { ...current.payload,
      effective: candidate, lastGood: candidate, phase: 'effective', runtimeGeneration, error: null },
    { expectedRevision: current.revision, projectId: project.id, transactionClient })
  }
  /** @param {any} project @param {string} skillId @param {number} revision */
  async requireInvocation(project, skillId, revision) {
    const user = await this.resolveUser(project)
    const source = await this.skills.atRevision(user, skillId, revision)
    const desired = await this.skills.projectSelections(user, project, { activation: false })
    if (!desired.payload.skills.some(pin => pin.skillId === skillId && pin.revision === revision && pin.digest === source.payload.digest)) throw fail()
    if (source.payload.invocation.userInvocable !== true) throw new HttpError(403, 'extension_access_denied', 'This skill cannot be invoked by a user.')
    return source.payload
  }
}
