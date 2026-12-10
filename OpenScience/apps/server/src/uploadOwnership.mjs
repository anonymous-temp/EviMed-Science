import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from './security.mjs';

/** A scoped index of successful uploads. It is not, by itself, a file-access grant. */
export class UploadOwnership {
  /** @param {any} database @param {{timeoutMs?:number,maxPending?:number}} [options] */
  constructor(database, { timeoutMs = 750, maxPending = 8 } = {}) {
    this.database = database;
    this.timeoutMs = timeoutMs;
    this.maxPending = maxPending;
    this.pending = 0;
  }

  /** @param {any} project @param {{namespace:'workspace'|'runtime-attachment',fileId:string,sessionId?:string|null,path?:string|null,sha256?:string|null}} input */
  async record(project, input) {
    const { namespace, fileId, sessionId = null, path = null, sha256 = null } = input;
    if (!project?.userId || !project?.id || !['workspace', 'runtime-attachment'].includes(namespace)
      || typeof fileId !== 'string' || fileId.length < 1 || fileId.length > 256
      || (sessionId !== null && (typeof sessionId !== 'string' || sessionId.length > 128))
      || (path !== null && (typeof path !== 'string' || path.length > 4096))
      || (sha256 !== null && !/^[a-f0-9]{64}$/.test(sha256))) {
      throw new HttpError(400, 'upload_ownership_invalid', 'The upload identity is invalid.');
    }
    // A repeated attachment response can only confirm exactly the same scoped binding.
    if (this.pending >= this.maxPending) throw new HttpError(503, 'upload_ownership_busy', 'The upload index is busy.');
    this.pending += 1;
    // Keep the slot until the underlying query actually settles, even after the
    // caller times out. A stalled pool therefore cannot accumulate unbounded work.
    const query = Promise.resolve().then(() => this.database.query(`INSERT INTO evimed_product.upload_ownership
      (user_id,project_id,namespace,file_id,session_id,path,sha256)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (user_id,project_id,namespace,file_id) DO UPDATE SET file_id=EXCLUDED.file_id
      WHERE upload_ownership.session_id IS NOT DISTINCT FROM EXCLUDED.session_id
        AND upload_ownership.path IS NOT DISTINCT FROM EXCLUDED.path
        AND upload_ownership.sha256 IS NOT DISTINCT FROM EXCLUDED.sha256
      RETURNING file_id`, [project.userId, project.id, namespace, fileId, sessionId, path, sha256]))
      .finally(() => { this.pending -= 1; });
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new HttpError(503,
      'upload_ownership_timeout', 'The upload index did not respond in time.')), this.timeoutMs); });
    let result;
    try { result = await Promise.race([query, timeout]); } finally { clearTimeout(timer); }
    if (!result.rows.length) throw new HttpError(409, 'upload_ownership_conflict', 'The upload identity is already bound.');
    return fileId;
  }

  /** Look up within an already authenticated owner/project scope. Missing means no grant.
   * @param {any} project @param {'workspace'|'runtime-attachment'} namespace @param {string} fileId */
  async get(project, namespace, fileId) {
    if (!project?.userId || !project?.id || !['workspace', 'runtime-attachment'].includes(namespace)
      || typeof fileId !== 'string' || !fileId || fileId.length > 256) return null;
    const result = await this.database.query(`SELECT o.file_id,o.namespace,o.session_id,o.path,o.sha256,u.evimed_user_id
      FROM evimed_product.upload_ownership o JOIN evimed_control.users u ON u.id=o.user_id
      WHERE o.user_id=$1 AND o.project_id=$2 AND o.namespace=$3 AND o.file_id=$4`,
    [project.userId, project.id, namespace, fileId]);
    return result.rows[0] ?? null;
  }

  /** @param {any} project @param {{root:string,path:string,bytes:Buffer}} upload */
  async recordWorkspace(project, upload) {
    const fileId = `upload_${randomUUID()}`;
    await this.record(project, { namespace: 'workspace', fileId, path: `${upload.root}:${upload.path}`,
      sha256: createHash('sha256').update(upload.bytes).digest('hex') });
    return fileId;
  }
}

let auditPending = false;
/** Bound audit latency and outstanding audit writes as well as the ownership write itself.
 * @param {() => Promise<unknown>} write @param {number} [timeoutMs] */
export async function reportUploadOwnershipFailure(write, timeoutMs = 250) {
  if (auditPending) { process.stderr.write('file.upload_ownership audit unavailable\n'); return; }
  auditPending = true;
  const audit = Promise.resolve().then(write).finally(() => { auditPending = false; });
  let timer;
  try {
    await Promise.race([audit, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('audit timeout')), timeoutMs); })]);
  } catch { process.stderr.write('file.upload_ownership audit unavailable\n'); }
  finally { clearTimeout(timer); }
}
