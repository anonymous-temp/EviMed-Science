import { execFile, spawn, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { canonicalJson, canonicalPersonalSkillResourcePath } from '@evimed/domain'
import { dockerRuntimeMount, assertDockerDataVolumeSupport } from './dockerMounts.mjs'
import { HttpError, openScopedDirectoryNoFollow, openScopedFileNoFollow, readStableFileHandle, writeFileExclusiveNoFollow, writeFileAtomicNoFollow } from './security.mjs'

const createContainer = promisify(execFile)
export const SKILL_VALIDATION_CREATE_TIMEOUT_MS = 15000
export const SKILL_VALIDATION_TIMEOUT_MS = 15000
export const SKILL_VALIDATION_OUTPUT_BYTES = 512 * 1024
const NAME = 'evimed-skill-validation'
const HEX = /^[a-f0-9]{64}$/u
const NATIVE = /^personal-[a-f0-9]{16}-[a-f0-9]{32}$/u
const sha = value => createHash('sha256').update(value).digest('hex')
const invalid = () => new HttpError(400, 'extension_contract_invalid', 'The skill validation reference or input is invalid.')
const unavailable = (message = 'Native skill validation is unavailable.') => new HttpError(503, 'product_state_unavailable', message)
const VALIDATOR_FAILURE_VERDICT = 'Native skill validation failed.\n'

/** Only the control plane supplies an owned opaque reference; never a path/image/command.
 * @param {unknown} value */
export function validateSkillReference(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    || Object.keys(value).sort().join(',') !== 'contentId,expectedName,kind,ownerHash'
    || Object.values(Object.getOwnPropertyDescriptors(value)).some(item => !Object.hasOwn(item, 'value'))) throw invalid()
  const reference = /** @type {any} */ (value)
  if (typeof reference.ownerHash !== 'string' || typeof reference.contentId !== 'string'
    || !HEX.test(reference.ownerHash) || !HEX.test(reference.contentId) || !['imports', 'packages'].includes(reference.kind)
    || (reference.expectedName !== null && !NATIVE.test(reference.expectedName))
    || (reference.kind === 'packages' && reference.expectedName === null)) throw invalid()
  return { ownerHash: reference.ownerHash, kind: reference.kind, contentId: reference.contentId, expectedName: reference.expectedName }
}
/** @param {any} config @param {any} reference */
export function skillValidationRoot(config, reference) {
  const checked = validateSkillReference(reference)
  return path.join(config.dataDir, '.openscience', 'skill-library', checked.ownerHash, checked.kind, checked.contentId)
}
/** Resource names are canonical data paths; hidden/credential files are never mounted. @param {string} relative @param {boolean} [bundlePrefix] @param {Map<string,string>} [prefixes] */
function resourcePath(relative, bundlePrefix = false, prefixes) {
  if (typeof relative !== 'string') throw invalid()
  const parts = relative.split('/')
  const resource = bundlePrefix && parts.length > 1 ? parts.slice(1).join('/') : relative
  try {
    if (bundlePrefix && parts.length > 1 && canonicalPersonalSkillResourcePath(parts[0]).path !== parts[0]) throw invalid()
    if (canonicalPersonalSkillResourcePath(resource, prefixes).path !== resource) throw invalid()
  } catch { throw invalid() }
}
/** Resource collision key excludes only the fixed native bundle wrapper. */
const resourceKey = relative => relative.split('/').length > 1
  ? canonicalPersonalSkillResourcePath(relative.split('/')[0]).key + '/' + canonicalPersonalSkillResourcePath(relative.split('/').slice(1).join('/')).key
  : canonicalPersonalSkillResourcePath(relative).key
/** Stable descriptor reads validate the exact set, types, names and hashes; no native code runs here.
 * @param {any} config @param {any} reference */
async function snapshot(config, reference, projectedRoot = null) {
  const root = projectedRoot ?? skillValidationRoot(config, reference)
  const rootOpened = await openScopedDirectoryNoFollow(config.dataDir, root)
  const files = new Map(), physicalEntries = new Set()
  const metadata = [], prefixMaps = new Map()
  let count = 0
  let total = 0
  /** @param {string} directory @param {string} prefix */
  async function walk(directory, prefix) {
    const opened = await openScopedDirectoryNoFollow(config.dataDir, directory)
    try {
      if (projectedRoot && (opened.stat.mode & 0o7777) !== 0o755) throw invalid()
      metadata.push([prefix, 'directory', opened.stat.mode, opened.stat.dev, opened.stat.ino, opened.stat.mtimeMs, opened.stat.ctimeMs])
      for (const name of await fs.readdir(opened.path)) {
        const relative = prefix ? `${prefix}/${name}` : name
        if (relative !== relative.normalize('NFC')) throw invalid()
        const physicalKey = resourceKey(relative)
        if (physicalEntries.has(physicalKey)) throw invalid()
        physicalEntries.add(physicalKey)
        const bundle = relative.split('/')[0]
        if (!prefixMaps.has(bundle)) prefixMaps.set(bundle, new Map())
        resourcePath(relative, true, prefixMaps.get(bundle))
        if (++count > 512) throw invalid()
        const target = path.join(directory, name)
        const info = await fs.lstat(path.join(opened.path, name))
        if (info.isDirectory()) { await walk(target, relative); continue }
        if (!info.isFile() || info.nlink !== 1 || files.size >= 130 || info.size > 4 * 1024 * 1024) throw invalid()
        const file = await openScopedFileNoFollow(config.dataDir, target)
        try {
          if (projectedRoot && (file.stat.mode & 0o7777) !== 0o444) throw invalid()
          if (file.stat.size > 4 * 1024 * 1024 || (total += file.stat.size) > 16 * 1024 * 1024 + 65536) throw invalid()
          files.set(relative, await readStableFileHandle(file.handle, file.stat))
          metadata.push([relative, 'file', file.stat.mode, file.stat.dev, file.stat.ino, file.stat.size, file.stat.mtimeMs, file.stat.ctimeMs])
        } finally { await file.handle.close() }
      }
    } finally { await opened.handle.close() }
  }
  try {
    await walk(root, '')
    const skills = [...files.keys()].filter(key => key.includes('/') && resourceKey(key).split('/').at(-1) === 'skill.md')
    if (skills.length !== 1 || skills[0].split('/').length !== 2 || !skills[0].endsWith('/SKILL.md')
      || files.get(skills[0]).length > 262144 + 4096 || new Set([...files.keys()].map(resourceKey)).size !== files.size) throw invalid()
    const nativeDir = skills[0].split('/')[0]
    const skillText = new TextDecoder('utf-8', { fatal: true }).decode(files.get(skills[0]))
    if (reference.kind === 'imports') {
      if (nativeDir !== 'bundle' || [...files.keys()].some(key => !key.startsWith('bundle/'))) throw invalid()
    } else {
      const bytes = files.get('manifest.json')
      if (!bytes || bytes.length > 65536) throw invalid()
      const manifest = JSON.parse(bytes.toString('utf8'))
      if (Object.keys(manifest).sort().join(',') !== 'digest,nativeName,resources,schemaVersion' || manifest.schemaVersion !== 1
        || manifest.nativeName !== reference.expectedName || nativeDir !== reference.expectedName
        || manifest.digest !== `sha256:${reference.contentId}` || !Array.isArray(manifest.resources) || manifest.resources.length > 128
        || bytes.toString('utf8') !== `${canonicalJson(manifest)}\n`) throw invalid()
      const expected = new Set(['manifest.json', skills[0]])
      for (const resource of manifest.resources) {
        if (!resource || Object.keys(resource).sort().join(',') !== 'digest,id,path,size') throw invalid()
        resourcePath(resource.path)
        const data = files.get(`${nativeDir}/${resource.path}`)
        if (!data || !Number.isSafeInteger(resource.size) || resource.size !== data.length
          || resource.digest !== `sha256:${sha(data)}` || resource.id !== `resource:${sha(data)}` || expected.has(`${nativeDir}/${resource.path}`)) throw invalid()
        expected.add(`${nativeDir}/${resource.path}`)
      }
      if (expected.size !== files.size || [...files.keys()].some(key => !expected.has(key))
        || sha(canonicalJson({ file: skillText, resources: manifest.resources })) !== reference.contentId) throw invalid()
    }
    return { root, files, contentDigest: sha(canonicalJson([...files].sort(([a], [b]) => a.localeCompare(b)).map(([name, bytes]) => [name, sha(bytes)]))),
      dev: rootOpened.stat.dev, ino: rootOpened.stat.ino,
      digest: sha(canonicalJson({ files: [...files].sort(([a], [b]) => a.localeCompare(b)).map(([name, bytes]) => [name, sha(bytes)]),
        metadata: metadata.sort(([a], [b]) => String(a).localeCompare(String(b))) })) }
  } catch { throw invalid() }
  finally { await rootOpened.handle.close() }
}

/** An opaque owned job selects its disposable readable tree. */
function projectionRoot(config, reference, jobId) {
  const checked = validateSkillReference(reference)
  if (!/^[a-f0-9-]{36}$/u.test(jobId)) throw invalid()
  return path.join(config.dataDir, '.openscience', 'skill-validation-state', 'projections', checked.ownerHash, jobId, 'input')
}
/** Copy bounded descriptor-verified regular bytes, never original permissions.
 * @param {any} config @param {any} before @param {any} plan */
async function projectSnapshot(config, before, plan) {
  const directories = new Set([''])
  for (const [relative, bytes] of before.files) {
    const parts = relative.split('/')
    for (let depth = 1; depth < parts.length; depth++) directories.add(parts.slice(0, depth).join('/'))
    const target = path.join(plan.projectionRoot, relative)
    await writeFileExclusiveNoFollow(config.dataDir, target, bytes, { mode: 0o444 })
    const file = await openScopedFileNoFollow(config.dataDir, target)
    try { await file.handle.chmod(0o444) } finally { await file.handle.close() }
  }
  for (const relative of directories) {
    const directory = await openScopedDirectoryNoFollow(config.dataDir, path.join(plan.projectionRoot, relative), { create: true })
    try { await directory.handle.chmod(0o755) } finally { await directory.handle.close() }
  }
}
/** Only the owned job tree is removed after joined physical absence.
 * @param {any} config @param {any} plan */
async function removeProjection(config, plan) {
  if (!plan?.projectionRoot) return
  const root = path.dirname(plan.projectionRoot)
  const directory = await openScopedDirectoryNoFollow(config.dataDir, root).catch(error => {
    if (['ENOENT', 'file_not_found'].includes(error.code)) return null
    throw error
  })
  if (!directory) return
  try { await fs.rm(path.join(directory.path, 'input'), { recursive: true, force: true }); await directory.handle.sync() }
  finally { await directory.handle.close() }
  await fs.rmdir(root)
  await fs.rmdir(path.dirname(root)).catch(error => {
    if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error
  })
}

/** Deployment-owned shape, resolved to an immutable image ID before it executes.
 * @param {any} config @param {any} reference @param {string} imageId @param {string} jobId */
export function skillValidationPlan(config, reference, imageId, jobId) {
  const checked = validateSkillReference(reference)
  if (!/^sha256:[a-f0-9]{64}$/u.test(imageId) || !/^[a-f0-9-]{36}$/u.test(jobId)) throw invalid()
  const identity = sha(canonicalJson(checked))
  const selectedProjection = projectionRoot(config, checked, jobId)
  return { name: NAME, identity, jobId, projectionRoot: selectedProjection, args: ['create', '--name', NAME,
    '--label', 'open-science.skill-validation=true', '--label', `open-science.skill-reference=${identity}`, '--label', `open-science.skill-job=${jobId}`,
    '--read-only', '--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=32', '--cpus=0.5', '--memory=256m', '--memory-swap=256m',
    '--user', '10001:10001',
    '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16m',
    // Override the runtime image's VOLUME declarations without writable anonymous volumes.
    '--tmpfs', '/workspace:ro,noexec,nosuid,nodev,size=1m', '--tmpfs', '/runtime:ro,noexec,nosuid,nodev,size=1m', '--env', 'HOME=/tmp', '--env', 'DSH_HOME=/tmp/dsh', '--env', 'DSH_AGENTS_HOME=/tmp/agents',
    '--env', 'DSH_TELEMETRY_DISABLED=1', '--mount', `${dockerRuntimeMount(config, selectedProjection, '/input')},readonly`,
    '--entrypoint', 'node', imageId, '/opt/evimed/socket/scripts/validate-personal-skill.mjs', checked.expectedName ?? ''] }
}

/** A fixed container name provides one physical slot across processes/restarts.
 * @param {any} config @param {{availableMemory?:()=>Promise<number>,setTimer?:typeof setTimeout,clearTimer?:typeof clearTimeout}} [hooks] */
export function createSkillValidationController(config, hooks = {}) {
  const availableMemory = hooks.availableMemory ?? (async () => {
    const text = await fs.readFile('/proc/meminfo', 'utf8').catch(() => '')
    return Number(text.match(/^MemAvailable:\s+(\d+)/mu)?.[1]) * 1024 || os.freemem()
  })
  const setTimer = hooks.setTimer ?? setTimeout
  const clearTimer = hooks.clearTimer ?? clearTimeout
  const statePath = path.join(config.dataDir, '.openscience', 'skill-validation-state', 'creation-uncertain.json')
  const cancellationPath = identity => path.join(config.dataDir, '.openscience', 'skill-validation-state', 'canceled', `${identity}.json`)
  const docker = args => spawnSync(config.runtimeContainerBin, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 65536 })
  let active = null
  let reserved = false
  let closing = false
  let imagePromise
  const image = () => imagePromise ??= Promise.resolve().then(() => {
    const result = docker(['image', 'inspect', '--format', '{{.Id}}', config.runtimeContainerImage])
    if (result.status !== 0 || !/^sha256:[a-f0-9]{64}$/u.test(result.stdout.trim())) {
      imagePromise = undefined
      throw unavailable('The skill validation image is unavailable.')
    }
    return result.stdout.trim()
  })
  const inventory = (reference = NAME) => {
    const result = docker(['inspect', '--format', '{{json .}}', reference])
    if (result.status !== 0) {
      if (/no such (object|container)/iu.test(result.stderr ?? '')) return null
      throw new HttpError(503, 'product_state_unavailable', 'Skill validation availability cannot be verified.')
    }
    try { return JSON.parse(result.stdout) } catch { throw new HttpError(503, 'product_state_unavailable', 'Skill validation state is unavailable.') }
  }
  /** Remove only this exact labeled job and join both Docker state and its CLI. */
  async function stop(job) {
    try {
      if (job.uncertain || job.createdAttempted && !HEX.test(job.containerId ?? '')) {
        throw new HttpError(503, 'product_state_unavailable', 'Skill validation creation remains uncertain.')
      }
      const current = inventory()
      if (job.containerId) {
        const owned = inventory(job.containerId)
        if (owned) {
          if (owned.Id !== job.containerId || owned.Config?.Labels?.['open-science.skill-job'] !== job.plan.jobId
            || owned.Config?.Labels?.['open-science.skill-reference'] !== job.plan.identity) {
            throw new HttpError(503, 'product_state_unavailable', 'Skill validation ownership cannot be confirmed.')
          }
          if (docker(['rm', '-f', job.containerId]).status !== 0 || inventory(job.containerId) !== null) {
            throw new HttpError(503, 'product_state_unavailable', 'Skill validation cancellation remains pending.')
          }
        }
        // A reused name, even with copied labels, is never this job's worker.
        if (current && current.Id !== job.containerId || inventory() !== null) {
          throw new HttpError(503, 'product_state_unavailable', 'Skill validation capacity has a replacement worker.')
        }
      } else if (current) {
        throw new HttpError(503, 'product_state_unavailable', 'Skill validation capacity remains reserved.')
      }
    } finally {
      if (job.child && job.child.exitCode === null && job.child.signalCode === null) job.child.kill('SIGKILL')
      if (job.closed) await job.closed
    }
    await removeProjection(config, job.plan)
    const marker = await openScopedFileNoFollow(config.dataDir, statePath).catch(error => {
      if (['ENOENT', 'file_not_found'].includes(error.code)) return null
      throw error
    })
    if (marker) {
      try {
        const saved = JSON.parse((await readStableFileHandle(marker.handle, marker.stat)).toString('utf8'))
        if (saved.jobId !== job.plan.jobId || saved.identity !== job.plan.identity
          || (saved.containerId ?? null) !== (job.containerId ?? null)) throw unavailable('Skill validation state marker does not match.')
      } finally { await marker.handle.close() }
      await fs.rm(statePath)
    }
  }
  /** Label-bound joined cancellation; absence plus an uncertain marker is never an ACK.
   * @param {any} reference */
  async function cancel(reference) {
    const checked = validateSkillReference(reference)
    const identity = sha(canonicalJson(checked))
    // A cancel may arrive before the validation request's body is dispatched.
    // This bounded tombstone prevents that late request from creating a worker
    // after an absence was acknowledged, including across controller restarts.
    await writeFileAtomicNoFollow(config.dataDir, cancellationPath(identity), `${canonicalJson({ until: Date.now() + 60000 })}\n`, { mode: 0o600 })
    if (active?.identity === identity) {
      const job = active
      job.abort.abort()
      await job.done
      if (active === job && reserved) {
        await stop(job)
        active = null
        reserved = false
      }
      return { cancelled: true }
    }
    const current = inventory()
    const marker = await openScopedFileNoFollow(config.dataDir, statePath).catch(error => {
      if (['ENOENT', 'file_not_found'].includes(error.code)) return null
      throw error
    })
    let saved = null
    if (marker) {
      try {
        if (marker.stat.size > 4096) throw invalid()
        saved = JSON.parse((await readStableFileHandle(marker.handle, marker.stat)).toString('utf8'))
      } finally { await marker.handle.close() }
    }
    if (current?.Config?.Labels?.['open-science.skill-reference'] === identity) {
      const jobId = current.Config.Labels['open-science.skill-job']
      if (current.Config.Labels['open-science.skill-validation'] !== 'true' || !/^[a-f0-9-]{36}$/u.test(jobId)
        || saved?.jobId !== jobId || saved?.identity !== identity) throw invalid()
      if (!HEX.test(saved.containerId ?? '') || saved.containerId !== current.Id) {
        throw new HttpError(503, 'product_state_unavailable', 'Skill validation cancellation identity is uncertain.')
      }
      await stop({ plan: { jobId, identity, projectionRoot: projectionRoot(config, checked, jobId) }, containerId: saved.containerId, createdAttempted: true, child: null, closed: null, uncertain: false })
      return { cancelled: true }
    }
    if (saved?.identity === identity) {
      if (!current && HEX.test(saved.containerId ?? '') && /^[a-f0-9-]{36}$/u.test(saved.jobId)) {
        await stop({ plan: { jobId: saved.jobId, identity, projectionRoot: projectionRoot(config, checked, saved.jobId) },
          containerId: saved.containerId, createdAttempted: true, child: null, closed: null, uncertain: false })
        return { cancelled: true }
      }
      throw new HttpError(503, 'product_state_unavailable', 'Skill validation cancellation could not be confirmed.')
    }
    return { cancelled: true }
  }
  /** @param {any} reference @param {AbortSignal} [signal] */
  async function validate(reference, signal) {
    const checked = validateSkillReference(reference)
    if (reserved || closing) throw new HttpError(503, 'product_state_unavailable', 'Skill validation is busy.')
    reserved = true
    const abort = new AbortController()
    signal = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal
    let done = () => {}
    const job = { identity: sha(canonicalJson(checked)), plan: null, containerId: null, child: null, closed: null, uncertain: false, createdAttempted: false, marked: false, abort,
      done: new Promise(resolve => { done = () => resolve(undefined) }) }
    active = job
    try {
      if (signal?.aborted) throw invalid()
      const cancelled = await openScopedFileNoFollow(config.dataDir, cancellationPath(job.identity)).catch(error => {
        if (['ENOENT', 'file_not_found'].includes(error.code)) return null
        throw error
      })
      if (cancelled) {
        try {
          const until = cancelled.stat.size <= 4096 ? JSON.parse((await readStableFileHandle(cancelled.handle, cancelled.stat)).toString('utf8')).until : null
          if (!Number.isSafeInteger(until) || until < 0 || until > Date.now()) {
            throw new HttpError(409, 'product_state_unavailable', 'Skill validation was cancelled; retry after the pending request expires.')
          }
        } finally { await cancelled.handle.close() }
        await fs.rm(cancellationPath(job.identity))
      }
      const before = await snapshot(config, checked)
      const imageId = await image()
      assertDockerDataVolumeSupport(config)
      job.plan = skillValidationPlan(config, checked, imageId, randomUUID())
      if (inventory() || await fs.lstat(statePath).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })) throw new HttpError(503, 'product_state_unavailable', 'Skill validation is busy or requires recovery.')
      let freeMemory
      try { freeMemory = await availableMemory() }
      catch { throw unavailable('Skill validation host memory cannot be verified.') }
      if (!Number.isFinite(freeMemory) || freeMemory < 768 * 1024 * 1024) throw unavailable('Skill validation is waiting for host memory.')
      if (signal?.aborted) throw invalid()
      await writeFileExclusiveNoFollow(config.dataDir, statePath, `${canonicalJson({ jobId: job.plan.jobId, identity: job.plan.identity })}\n`, { mode: 0o600 })
      job.marked = true
      await projectSnapshot(config, before, job.plan)
      const projection = await snapshot(config, checked, job.plan.projectionRoot)
      if (projection.contentDigest !== before.contentDigest) throw invalid()
      if (signal?.aborted) throw invalid()
      job.uncertain = true
      job.createdAttempted = true
      // Cold image snapshot creation can exceed the short inspection budget.
      // Await it without blocking controller health/cancellation requests; only
      // an acknowledged immutable ID clears the uncertain reservation.
      let created
      try { created = await createContainer(config.runtimeContainerBin, job.plan.args, { encoding: 'utf8', timeout: SKILL_VALIDATION_CREATE_TIMEOUT_MS, maxBuffer: 65536 }) }
      catch { throw new HttpError(503, 'product_state_unavailable', 'Skill validation could not start.') }
      const containerId = created.stdout.trim()
      if (!HEX.test(containerId)) {
        job.uncertain = true
        throw new HttpError(503, 'product_state_unavailable', 'Skill validation creation identity is uncertain.')
      }
      job.uncertain = false
      job.containerId = containerId
      await writeFileAtomicNoFollow(config.dataDir, statePath, `${canonicalJson({ jobId: job.plan.jobId, identity: job.plan.identity, containerId })}\n`, { mode: 0o600 })
      const createdState = inventory(containerId)
      const mounts = createdState?.HostConfig?.Mounts
      const expectedSubpath = path.relative(path.resolve(config.dataDir), job.plan.projectionRoot).split(path.sep).join('/')
      const mountMatches = Array.isArray(mounts) && mounts.length === 1 && mounts[0].Target === '/input' && mounts[0].ReadOnly === true
        && (config.runtimeDataVolume ? mounts[0].Type === 'volume' && mounts[0].Source === config.runtimeDataVolume
          && mounts[0].VolumeOptions?.Subpath === expectedSubpath : mounts[0].Type === 'bind' && mounts[0].Source === job.plan.projectionRoot)
      if (!createdState || createdState.Config?.Labels?.['open-science.skill-job'] !== job.plan.jobId
        || createdState.Id !== job.containerId
        || createdState.Config?.User !== '10001:10001' || createdState.Image !== imageId || createdState.HostConfig?.ReadonlyRootfs !== true || createdState.HostConfig?.NetworkMode !== 'none'
        || createdState.HostConfig?.Memory !== 256 * 1024 * 1024 || createdState.HostConfig?.MemorySwap !== 256 * 1024 * 1024
        || createdState.HostConfig?.NanoCpus !== 500000000 || createdState.HostConfig?.PidsLimit !== 32
        || !createdState.HostConfig?.CapDrop?.includes('ALL') || !createdState.HostConfig?.SecurityOpt?.some(value => /^no-new-privileges(?:=true)?$/u.test(value))
        || !['/workspace','/runtime'].every(target => createdState.HostConfig?.Tmpfs?.[target] === 'ro,noexec,nosuid,nodev,size=1m')
        || !mountMatches || createdState.Mounts?.length !== 1 || createdState.Mounts[0].Destination !== '/input' || createdState.Mounts[0].RW !== false) {
        throw new HttpError(503, 'product_state_unavailable', 'Skill validation startup could not be verified.')
      }
      const mounted = await snapshot(config, checked)
      if (before.dev !== mounted.dev || before.ino !== mounted.ino || before.digest !== mounted.digest) throw invalid()
      const projected = await snapshot(config, checked, job.plan.projectionRoot)
      if (projection.dev !== projected.dev || projection.ino !== projected.ino || projection.digest !== projected.digest) throw invalid()
      if (signal?.aborted) throw closing ? unavailable('Skill validation is shutting down.') : new HttpError(400, 'extension_contract_invalid', 'Skill validation stopped.')
      const result = await new Promise((resolve, reject) => {
        const child = spawn(config.runtimeContainerBin, ['start', '--attach', createdState.Id], { stdio: ['ignore', 'pipe', 'pipe'] })
        job.child = child
        job.closed = new Promise(joined => child.once('close', joined))
        const chunks = []
        const stderrChunks = []
        let bytes = 0
        let ended = false
        const finish = (error, value = null) => {
          if (ended) return
          ended = true
          clearTimer(timer)
          signal?.removeEventListener('abort', onAbort)
          if (error) reject(error); else resolve(value)
        }
        const onAbort = () => finish(closing ? unavailable('Skill validation is shutting down.') : new HttpError(400, 'extension_contract_invalid', 'Skill validation stopped.'))
        const timer = setTimer(() => finish(new HttpError(504, 'product_state_unavailable', 'Skill validation timed out.')), SKILL_VALIDATION_TIMEOUT_MS)
        signal?.addEventListener('abort', onAbort, { once: true })
        if (signal?.aborted) onAbort()
        child.stdout.on('data', chunk => {
          bytes += chunk.length
          if (bytes > SKILL_VALIDATION_OUTPUT_BYTES) { finish(unavailable('Skill validation output exceeded the limit.')); return }
          chunks.push(chunk)
        })
        let errors = 0
        child.stderr.on('data', chunk => {
          errors += chunk.length
          if (errors > 8192) { finish(unavailable('Skill validation diagnostics exceeded the limit.')); return }
          stderrChunks.push(chunk)
        })
        child.once('error', () => finish(unavailable('Skill validation process could not start.')))
        child.once('close', (code, termSignal) => {
          if (code !== 0) {
            const stderrText = Buffer.concat(stderrChunks).toString('utf8')
            // Only the fixed validator rejection verdict (exit 1, empty stdout, exact fixed stderr line)
            // proves the skill format is invalid; any other non-zero exit or signal is an infrastructure failure.
            if (code === 1 && !termSignal && bytes === 0 && stderrText === VALIDATOR_FAILURE_VERDICT) {
              finish(invalid())
              return
            }
            finish(unavailable('Skill validation failed unexpectedly.'))
            return
          }
          let output
          try { output = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
          catch { finish(unavailable('Skill validation returned unreadable output.')); return }
          if (!output || typeof output !== 'object' || Array.isArray(output)
            || Object.keys(output).some(key => !['name', 'description', 'instructions', 'invocation', 'metadata', 'whenToUse'].includes(key))
            || typeof output.name !== 'string'
            || typeof output.description !== 'string'
            || typeof output.instructions !== 'string'
            || !output.invocation || typeof output.invocation !== 'object' || Array.isArray(output.invocation)
            || Object.keys(output.invocation).sort().join(',') !== 'modelInvocable,userInvocable'
            || typeof output.invocation.modelInvocable !== 'boolean' || typeof output.invocation.userInvocable !== 'boolean'
            || !output.metadata || typeof output.metadata !== 'object' || Array.isArray(output.metadata)
            || (output.whenToUse !== undefined && typeof output.whenToUse !== 'string')) {
            finish(unavailable('Skill validation returned an unexpected result.'))
            return
          }
          if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(output.name)
            || Buffer.byteLength(output.description) > 2048
            || Buffer.byteLength(output.instructions) > 262144
            || Buffer.byteLength(JSON.stringify(output.metadata)) > 65536
            || (output.whenToUse !== undefined && Buffer.byteLength(output.whenToUse) > 4096)
            || (checked.expectedName !== null && output.name !== checked.expectedName)) {
            finish(invalid())
            return
          }
          finish(null, output)
        })
      })
      const after = await snapshot(config, checked)
      if (before.dev !== after.dev || before.ino !== after.ino || before.digest !== after.digest) throw invalid()
      const projectedAfter = await snapshot(config, checked, job.plan.projectionRoot)
      if (projection.dev !== projectedAfter.dev || projection.ino !== projectedAfter.ino || projection.digest !== projectedAfter.digest) throw invalid()
      return result
    } finally {
      try {
        if (job.createdAttempted || job.marked) await stop(job)
        active = null
        reserved = false
      } finally { done() }
    }
  }
  return { validate, cancel, async close() {
    closing = true
    if (active) { active.abort.abort(); await active.done; if (active?.createdAttempted) await stop(active) }
  } }
}
