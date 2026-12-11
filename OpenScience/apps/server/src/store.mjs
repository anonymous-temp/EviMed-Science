import { conversationReference } from '@evimed/domain';
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { MIN_PASSWORD_LENGTH, meetsPasswordMinimum } from "@evimed/domain";
import { ControlPlaneDatabase, CONTROL_PLANE_SCHEMA, CONTROL_PLANE_SCHEMA_VERSION } from "./controlPlaneDatabase.mjs";
import { DEVICE_REQUEST } from "./channels/deviceTokens.mjs";
import { isEvimedAccountPath } from "./evimedAccountService.mjs";
import { evimedSessionEncryptionAvailable, openEvimedSessionCredential, sealEvimedSessionCredential } from "./evimedSessionCredentials.mjs";
import { authSessionPage, authSessionReference } from "./authSessionRecords.mjs";
import { assertClientProject } from "./internalProjects.mjs";
import { keyedMutex } from "./keyedMutex.mjs";
import { accountNameReserved, externalDisplayName, isEvimedDerivedAccountId, isPlatformAccount, isReservedAccountIdentity, platformAccountProtected, platformAccountReserved } from "./platformAccount.mjs";
import {
  assertNoSymlinkPath,
  HttpError,
  ensureDir,
  hashPassword,
  parseCookies,
  randomId,
  safeId,
  setSessionCookie,
  shouldUseSecureCookies,
  verifyPassword,
  writeJsonFileAtomicNoFollow,
} from "./security.mjs";

/** The state-file write mutex, by its bound. @type {Map<number, ReturnType<typeof keyedMutex>>} */
const stateWriteQueues = new Map();

/**
 * Account kinds whose credential lives outside this deployment, so the row
 * carries no password hash: `oidc` is an identity provider's subject, `evimed`
 * is a user of the EviMed shell whose session the control plane introspected
 * (fusion plan §9.2). They are listed once because three places used to decide
 * it separately — the reader, the writer and the upsert — and a value one of
 * them did not know was silently rewritten to `local`, which is an account with
 * no password and no way in.
 */
export const EXTERNAL_AUTH_TYPES = Object.freeze(["oidc", "evimed"]);

/**
 * The routes a caller reaches before it has a session, and so the routes the
 * CSRF gate cannot apply to: a CSRF token is bound to a session, and requiring
 * one here would make them unreachable.
 *
 * They share one rule rather than each getting a weaker one of its own. Every
 * one of them lets a cross-site page make a visitor's browser end up signed in
 * as an account the page chose; every one is bounded by the auth rate limiter;
 * and none can reach data that was already there. The EviMed session exchange
 * is the weakest case of the four — the only account it can produce is the
 * visitor's own, because the identity comes from EviMed's answer about the
 * credential the browser already had (fusion plan §9.2).
 * The optional team-account paths are also pre-session, share that limiter,
 * and check browser origin and JSON content type in their own adapter.
 */
const SESSIONLESS_AUTH_PATHS = Object.freeze([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/dev-login",
  "/api/auth/evimed/session",
]);

/** @param {unknown} value */
/**
 * EviMed's own user id as the account keeps it: the introspection reader has
 * already trimmed it and cut it to 128 characters, and anything else is not one.
 * @param {unknown} value
 */
function evimedSubject(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const subject = String(value).trim();
  // eslint-disable-next-line no-control-regex -- an identifier carries no control characters
  return subject.length >= 1 && subject.length <= 128 && !/[\0-\x1f\x7f]/.test(subject) ? subject : "";
}

function externalAuthType(value) {
  return EXTERNAL_AUTH_TYPES.includes(/** @type {string} */ (value));
}

/**
 * What the seeded project is called (C4, 2026-09-18). It was 「Default
 * Project」 — English, the first thing under the wordmark, and unrenamable —
 * and it reads as a place the researcher owns rather than a system slot.
 * Stores older than this carry the English name until their one-time
 * migration (the database's schema version 2; `defaultNameMigrated` in a
 * filesystem project's project.json).
 *
 * 「我的项目」 since 2026-10-13: the shell is a general work platform first,
 * and a person writing reports or scripts is not doing research. An account
 * that already has a project called 「我的研究」 keeps it — this is only the
 * name a new account is seeded with, and the migration above still lands on it.
 */
export const DEFAULT_PROJECT_NAME = "我的项目";
const legacyDefaultProjectName = "Default Project";
export const MAX_PROJECT_NAME_LENGTH = 40;
const maxProjectName = MAX_PROJECT_NAME_LENGTH;

/**
 * The id a new project gets from its name (C4): ASCII letters and digits,
 * lowercased, everything else a hyphen, at most 40 characters; `p-<8 hex>`
 * when the name has no ASCII letter — an all-Chinese name, the common case —
 * or when every derived candidate is taken. The id is a directory under
 * projects/ and never has to be seen.
 * @param {string} name @param {ReadonlySet<string>} taken
 * @param {() => string} [random] eight hex characters
 */
export function projectIdFromName(name, taken, random = () => randomBytes(4).toString("hex")) {
  const folded = String(name ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const base = /[A-Za-z]/.test(folded)
    ? folded.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "")
    : "";
  const candidates = base ? [base, ...Array.from({ length: 8 }, (_unused, index) => `${base.slice(0, 36)}-${index + 2}`)] : [];
  for (const candidate of candidates) {
    if (/^[a-z0-9][a-z0-9_-]{0,63}$/.test(candidate) && candidate !== "default" && !taken.has(candidate)) return candidate;
  }
  for (;;) {
    const id = `p-${random()}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * A project's display name: any language, one line, 1–40 characters (C4).
 * @param {unknown} value @returns {string}
 */
export function projectDisplayName(value) {
  const name = typeof value === "string"
    ? [...value].map((char) => (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? " " : char)).join("").replace(/\s+/g, " ").trim()
    : "";
  if (!name || [...name].length > maxProjectName) {
    throw new HttpError(400, "invalid_payload", `A project name is one line of 1 to ${maxProjectName} characters.`);
  }
  return name;
}

/**
 * One write of a state file at a time, per file: the shared keyed mutex with the configured bound (`keyedMutexWaitMs`), so a write that
 * never ends refuses the writes behind it instead of holding them for the life of the process (E2 no-deadlock 3).
 * @param {any} config @param {string} file @param {() => Promise<any>} operation
 */
function serializeStateWrite(config, file, operation) {
  const timeoutMs = Number.isSafeInteger(config?.keyedMutexWaitMs) && config.keyedMutexWaitMs > 0 ? config.keyedMutexWaitMs : 10 * 60_000;
  let mutex = stateWriteQueues.get(timeoutMs);
  if (!mutex) {
    mutex = keyedMutex({ name: "state-write", timeoutMs });
    stateWriteQueues.set(timeoutMs, mutex);
  }
  return mutex.run(path.resolve(file), operation);
}

/**
 * A request the device-token step already authenticated (the own-app
 * reservation, channels/deviceTokens.mjs; off unless OPEN_SCIENCE_APP_API_ENABLED).
 * Its session has no CSRF token because it has no cookie: nothing attaches a
 * bearer token to a request another site makes.
 * @param {any} req
 */
function deviceSessionOf(req) {
  const device = req?.[DEVICE_REQUEST];
  return device?.user && !isPlatformAccount(device.user) ? { user: device.user, session: { userId: device.user.id, csrfToken: null, device: true } } : null;
}

function sessionKey(sessionId) {
  return createHash("sha256").update(String(sessionId)).digest("hex");
}

/**
 * The stored reference of the login session a request carries (the SHA-256 of
 * its session cookie), or null when it carries none. What service access tokens
 * are bound to (serviceAccess.mjs), so a sign-out ends them.
 * @param {Record<string, any>} config @param {any} req
 */
export function requestSessionReference(config, req) {
  const cookie = parseCookies(req.headers.cookie ?? "").get(config.sessionCookieName);
  return cookie ? sessionKey(cookie) : null;
}

function requestSessionKey(config, req) {
  const cookie = parseCookies(req.headers.cookie ?? "").get(config.sessionCookieName);
  if (!cookie) throw new HttpError(401, "unauthorized", "Authentication required.");
  return sessionKey(cookie);
}

/**
 * What the composition root asked to hear of a sign-in (`store.onSignedIn`): told after the session exists, never awaited, and never able to
 * fail the sign-in — the memory-import invitation of a new account rides on it (server.mjs).
 * @param {any} store @param {any} user
 */
function signedIn(store, user) {
  const hook = store.onSignedIn;
  if (typeof hook !== "function") return;
  try { Promise.resolve(hook(user)).catch(() => {}); } catch { /* a listener never fails a sign-in */ }
}

function sessionTtlMs(config) {
  const ttl = Math.floor(Number(config.sessionTtlMs));
  if (!Number.isFinite(ttl) || ttl <= 0) {
    throw new HttpError(503, "session_ttl_invalid", "Session TTL must be a positive number of milliseconds.");
  }
  return ttl;
}

function usersRoot(config) {
  return path.join(config.dataDir, "users");
}

async function ensureScopedDir(rootDir, targetDir) {
  await assertNoSymlinkPath(rootDir, targetDir, { allowMissingTail: true });
  await ensureDir(targetDir);
  await assertNoSymlinkPath(rootDir, targetDir);
}

// A run can leave a directory its owner may not write (a copied read-only tree, a cache made under a
// read-only mode); removing the tree then fails with EACCES and the account or project cannot be deleted
// (2026-10-06, an acceptance account's `__pycache__`). Deletion gives the owner back write access on the
// directories inside the tree it removes — never following a link out of it — and removes again.
// A project's runtime has just been stopped when its tree is removed, and the
// writers of its ledger (the runtime events, the run monitor's last poll) can
// still add a file for a moment: a directory emptied and then written into
// answers ENOTEMPTY, and the deletion answered 500 while a study's runs were
// ending (2026-10-08; the same request succeeded seconds later). `fs.rm` asks
// again for exactly those codes, with a growing pause.
const REMOVE_TREE_RETRIES = Object.freeze({ maxRetries: 6, retryDelay: 150 });

async function removeTree(target) {
  try {
    await fs.rm(target, { recursive: true, force: true, ...REMOVE_TREE_RETRIES });
  } catch (err) {
    if (err?.code !== "EACCES" && err?.code !== "EPERM") throw err;
    await restoreOwnerAccess(target);
    await fs.rm(target, { recursive: true, force: true, ...REMOVE_TREE_RETRIES });
  }
}

// A directory can vanish between being listed and being opened: the first `fs.rm` pass, or the deletion of the
// account that holds this project, removes it concurrently (a battery run on a loaded box, 2026-10-11:
// `scandir …/.openscience` ENOENT). Gone is what the walk wants, so ENOENT ends that branch at every step.
const goneIsDone = (fallback) => (err) => (err?.code === "ENOENT" ? fallback : Promise.reject(err));

async function restoreOwnerAccess(dir) {
  const stat = await fs.lstat(dir).catch(goneIsDone(null));
  if (!stat?.isDirectory()) return;
  if ((stat.mode & 0o700) !== 0o700) await fs.chmod(dir, (stat.mode & 0o7777) | 0o700).catch(goneIsDone(undefined));
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(goneIsDone([]))) {
    if (entry.isDirectory()) await restoreOwnerAccess(path.join(dir, entry.name));
  }
}

async function ensureUserRoot(config, userRoot) {
  const root = usersRoot(config);
  await ensureScopedDir(config.dataDir, root);
  await ensureScopedDir(root, userRoot);
}

async function ensureProjectsRoot(config, user) {
  await ensureUserRoot(config, user.rootDir);
  const root = path.join(user.rootDir, "projects");
  await ensureScopedDir(user.rootDir, root);
  return root;
}

async function ensureProjectTree(config, project) {
  const userRoot = project.userRoot ?? path.dirname(path.dirname(project.rootDir));
  const projectsRoot = await ensureProjectsRoot(config, { rootDir: userRoot });
  await ensureScopedDir(projectsRoot, project.rootDir);
  await ensureScopedDir(project.rootDir, project.baseDir);
  await ensureScopedDir(project.rootDir, project.runtimeDir);
  await ensureScopedDir(project.rootDir, project.metaDir);
  await assertNoSymlinkPath(project.rootDir, path.join(project.rootDir, "project.json"), { allowMissingTail: true });
  await ensureScopedDir(project.baseDir, project.workspaceDir);
}

async function writeProjectJson(projectRoot, file, value) {
  await writeJsonFileAtomicNoFollow(projectRoot, file, value);
  await assertNoSymlinkPath(projectRoot, file);
}

function isWithin(rootDir, targetPath) {
  const root = path.resolve(rootDir);
  const target = path.resolve(targetPath);
  return target === root || target.startsWith(root + path.sep);
}

function stateRootFor(config, file) {
  return isWithin(config.dataDir, file) ? config.dataDir : path.dirname(file);
}

async function ensureStateParent(config, file) {
  const root = stateRootFor(config, file);
  const dir = path.dirname(file);
  if (path.resolve(root) !== path.resolve(dir)) {
    await ensureScopedDir(root, dir);
    return root;
  }
  await ensureDir(dir);
  return root;
}

async function assertStateFile(config, file, { allowMissingTail = true } = {}) {
  await assertNoSymlinkPath(stateRootFor(config, file), file, { allowMissingTail });
}

async function readJsonState(config, file, fallback) {
  await ensureStateParent(config, file);
  await assertStateFile(config, file, { allowMissingTail: true });
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (err) {
    if (err?.code === "ENOENT") return fallback;
    throw err;
  }
}

async function writeJsonState(config, file, value) {
  return serializeStateWrite(config, file, async () => {
    const root = await ensureStateParent(config, file);
    await assertStateFile(config, file, { allowMissingTail: true });
    await writeJsonFileAtomicNoFollow(root, file, value);
    await assertStateFile(config, file, { allowMissingTail: false });
  });
}

export class InMemoryStore {
  constructor(config) {
    /** Told of each sign-in after its session exists (`signedIn`); the composition root sets it. @type {((user: any) => unknown) | null} */
    this.onSignedIn = null;
    this.config = config;
    this.sessions = new Map();
    /** One verified identity for the HTTP handler that follows rate admission. Never shared between requests. */
    this.admittedHttpSessions = new WeakMap();
    this.users = new Map();
    this.projects = new Map();
    this.deletedUsers = new Set();
    /** EviMed's own user id per `evimed` account, kept beside the account
     *  rather than on the user object every request carries, so that nothing
     *  which serializes a user can write it anywhere. Read by the credits
     *  client alone (`evimedUserIdOf`). @type {Map<string, string>} */
    this.evimedUserIds = new Map();
    this.usersLoaded = false;
    this.sessionsLoaded = false;
  }

  async ensureUser(req, res) {
    const { user } = await this.ensureSessionUser(req, res);
    return user;
  }

  async readCookieSession(key, purgeInvalid = true) {
    await this.loadSessions();
    if (this.sessions.has(key)) {
      const session = this.sessions.get(key);
      if (session.expiresAt > Date.now()) {
        const user = await this.userById(session.userId);
        if (user && !isPlatformAccount(user)) return { user, session };
      }
      if (purgeInvalid) {
        this.sessions.delete(key);
        await this.saveSessions();
      }
    }
    return null;
  }

  async hasAuthenticatedHttpSession(req) {
    if (deviceSessionOf(req)) return true;
    const key = requestSessionReference(this.config, req);
    if (!key) return false;
    const verified = await this.readCookieSession(key, false);
    if (verified) this.admittedHttpSessions.set(req, { key, identity: verified });
    return Boolean(verified);
  }

  async ensureSessionUser(req, res, { allowDevAuth = true } = {}) {
    const device = deviceSessionOf(req);
    if (device) return device;
    const key = requestSessionReference(this.config, req);
    if (key) {
      // Consume the precheck once. Any later session revalidation reads the store again.
      const admission = this.admittedHttpSessions.get(req);
      this.admittedHttpSessions.delete(req);
      const identity = admission?.key === key ? admission.identity : await this.readCookieSession(key);
      if (identity && identity.session.expiresAt > Date.now()) return identity;
    }
    if (!allowDevAuth || !this.config.devAuth) {
      throw new HttpError(401, "unauthorized", "Authentication required.");
    }
    if (this.config.production) {
      throw new HttpError(503, "dev_auth_enabled", "Development authentication is disabled in production mode.");
    }
    const user = await this.devUser();
    const session = await this.createSession(user, req, res);
    return { user, session };
  }

  async login(username, password, req, res) {
    await this.loadUsers();
    const id = safeId(username, "username");
    const user = await this.userById(id);
    // The platform account has no password and the same answer a wrong one gets: nothing says it exists.
    if (!user || isPlatformAccount(user) || !verifyPassword(password, user.passwordHash)) {
      throw new HttpError(401, "invalid_credentials", "Invalid username or password.");
    }
    const session = await this.createSession(user, req, res);
    return { user: this.publicUser(user), csrfToken: session.csrfToken };
  }

  /**
   * The user a live login session belongs to, by its stored reference, or null.
   * @param {string} reference
   */
  async sessionUserId(reference) {
    if (typeof reference !== "string" || !/^[0-9a-f]{64}$/.test(reference)) return null;
    await this.loadSessions();
    const session = this.sessions.get(reference);
    return session && session.expiresAt > Date.now() ? session.userId : null;
  }

  async logout(req) {
    await this.loadSessions();
    const cookies = parseCookies(req.headers.cookie ?? "");
    const sessionId = cookies.get(this.config.sessionCookieName);
    if (sessionId) {
      this.sessions.delete(sessionKey(sessionId));
      await this.saveSessions();
    }
  }

  async createSession(user, req, res, { evimedCredential = /** @type {any} */ (undefined) } = {}) {
    if (isPlatformAccount(user)) throw platformAccountProtected();
    await this.loadSessions();
    const newSession = randomId("sess_");
    const ttlMs = sessionTtlMs(this.config);
    const session = {
      userId: user.id,
      csrfToken: randomId("csrf_"),
      createdAt: Date.now(),
      expiresAt: Date.now() + ttlMs,
    };
    const binding = sessionKey(newSession);
    const encrypted = sealEvimedSessionCredential(this.config, binding, user.id, session.expiresAt, evimedCredential);
    if (encrypted) Object.defineProperty(session, "evimedCredential", { value: encrypted, writable: true, enumerable: false });
    this.sessions.set(binding, session);
    await this.saveSessions();
    setSessionCookie(
      res,
      this.config.sessionCookieName,
      newSession,
      shouldUseSecureCookies(req, this.config),
      Math.max(1, Math.floor(ttlMs / 1000)),
    );
    signedIn(this, user);
    return session;
  }

  /** A web session's private search credential, never part of its public user or session response. */
  async evimedSearchSession(req, res) {
    const { user } = await this.ensureSessionUser(req, res, { allowDevAuth: false });
    const binding = sessionKey(parseCookies(req.headers.cookie ?? "").get(this.config.sessionCookieName) ?? "");
    const session = this.sessions.get(binding);
    const expiresAt = session?.expiresAt ?? 0;
    return { userId: user.id, binding, expiresAt, available: evimedSessionEncryptionAvailable(this.config),
      credential: session?.userId === user.id ? openEvimedSessionCredential(this.config, binding, user.id, expiresAt, session.evimedCredential) : null };
  }

  /** Clearing one session cannot revoke another session's upstream access. */
  async clearEvimedSearchCredential(req) {
    await this.loadSessions();
    const binding = sessionKey(parseCookies(req.headers.cookie ?? "").get(this.config.sessionCookieName) ?? "");
    const session = this.sessions.get(binding);
    if (session) { session.evimedCredential = undefined; await this.saveSessions(); }
  }

  /** @param {string} userId @param {any} req @param {import('./authSessionRecords.mjs').AuthSessionPageOptions} options */
  async listAuthSessions(userId, req, { limit, before }) {
    await this.loadSessions();
    const current = requestSessionKey(this.config, req);
    const now = Date.now();
    const records = [...this.sessions].filter(([, session]) => session.userId === userId && session.expiresAt > now)
      .map(([key, session]) => ({ id: authSessionReference(key), createdAt: session.createdAt,
        expiresAt: session.expiresAt, current: key === current }))
      .filter(record => !before || record.createdAt < before.createdAt || record.createdAt === before.createdAt && record.id < before.id)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return authSessionPage(records, limit);
  }

  async revokeAuthSession(userId, req, id) {
    await this.loadSessions();
    const current = requestSessionKey(this.config, req);
    const now = Date.now();
    const found = [...this.sessions].find(([key, session]) => session.userId === userId
      && session.expiresAt > now && authSessionReference(key) === id);
    if (!found) throw new HttpError(404, "auth_session_not_found", "No such login session.");
    this.sessions.delete(found[0]);
    await this.saveSessions();
    return { revoked: 1, current: found[0] === current };
  }

  async revokeOtherAuthSessions(userId, req) {
    await this.loadSessions();
    const current = requestSessionKey(this.config, req);
    const now = Date.now();
    let revoked = 0;
    for (const [key, session] of this.sessions) {
      if (key !== current && session.userId === userId && session.expiresAt > now) {
        this.sessions.delete(key);
        revoked++;
      }
    }
    await this.saveSessions();
    return { revoked, current: false };
  }

  async assertCsrf(req, pathname) {
    if (this.config.devAuth) return;
    if (deviceSessionOf(req)) return;
    const method = (req.method ?? "GET").toUpperCase();
    if (["GET", "HEAD", "OPTIONS"].includes(method)) return;
    if (SESSIONLESS_AUTH_PATHS.includes(pathname) || isEvimedAccountPath(pathname)) return;

    await this.loadSessions();
    const cookies = parseCookies(req.headers.cookie ?? "");
    const sessionId = cookies.get(this.config.sessionCookieName);
    const key = sessionId ? sessionKey(sessionId) : null;
    const session = key ? this.sessions.get(key) : null;
    if (!session || session.expiresAt <= Date.now()) {
      if (key) {
        this.sessions.delete(key);
        await this.saveSessions();
      }
      throw new HttpError(401, "unauthorized", "Authentication required.");
    }

    const header = req.headers["x-open-science-csrf"];
    const token = Array.isArray(header) ? header[0] : header;
    if (typeof token !== "string" || token !== session.csrfToken) {
      throw new HttpError(403, "csrf_required", "A valid CSRF token is required.");
    }
  }

  async loadSessions() {
    if (this.sessionsLoaded) return;
    const records = (await readJsonState(this.config, this.config.sessionsFile, { sessions: [] })).sessions ?? [];
    const now = Date.now();
    let pruned = false;
    for (const record of records) {
      if (!record || typeof record !== "object") continue;
      if (typeof record.idHash !== "string" || !/^[a-f0-9]{64}$/.test(record.idHash)) continue;
      if (typeof record.userId !== "string") continue;
      if (typeof record.csrfToken !== "string") continue;
      if (!Number.isFinite(record.createdAt) || !Number.isFinite(record.expiresAt)) continue;
      if (record.expiresAt <= now) {
        pruned = true;
        continue;
      }
      const session = {
        userId: record.userId,
        csrfToken: record.csrfToken,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      };
      if (typeof record.evimedCredential === "string" && record.evimedCredential.length <= 6000) {
        Object.defineProperty(session, "evimedCredential", { value: record.evimedCredential, writable: true, enumerable: false });
      }
      this.sessions.set(record.idHash, session);
    }
    if (pruned) await this.saveSessions();
    this.sessionsLoaded = true;
  }

  async saveSessions() {
    const now = Date.now();
    const sessions = [];
    for (const [idHash, session] of this.sessions) {
      if (session.expiresAt <= now) {
        this.sessions.delete(idHash);
        continue;
      }
      sessions.push({
        idHash,
        userId: session.userId,
        csrfToken: session.csrfToken,
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        ...(typeof session.evimedCredential === "string" ? { evimedCredential: session.evimedCredential } : {}),
      });
    }
    sessions.sort((a, b) => b.createdAt - a.createdAt);
    await writeJsonState(this.config, this.config.sessionsFile, { version: 1, sessions });
  }

  publicUser(user) {
    return { id: user.id, name: user.name, tenantId: user.tenantId ?? user.id };
  }

  verifyUserPassword(user, password) {
    if (!user.passwordHash) return true;
    return typeof password === "string" && verifyPassword(password, user.passwordHash);
  }

  async devUser() {
    const id = "dev";
    const userRoot = path.join(this.config.dataDir, "users", id);
    await ensureUserRoot(this.config, userRoot);
    if (this.users.has(id)) return this.users.get(id);
    const user = {
      id,
      tenantId: id,
      name: "Development User",
      rootDir: userRoot,
      passwordHash: null,
      authType: "development",
    };
    this.users.set(id, user);
    return user;
  }

  async loadUsers() {
    if (this.usersLoaded) return;
    const state = await readJsonState(this.config, this.config.usersFile, { users: [], deletedUsers: [] });
    const records = state.users ?? [];
    this.deletedUsers.clear();
    for (const deleted of Array.isArray(state.deletedUsers) ? state.deletedUsers : []) {
      try {
        this.deletedUsers.add(safeId(deleted, "user id"));
      } catch {
        // Ignore invalid tombstones rather than making login impossible.
      }
    }
    this.evimedUserIds.clear();
    for (const record of records) {
      const id = safeId(record.id, "username");
      const authType = externalAuthType(record.authType) ? String(record.authType) : "local";
      const evimedUserId = authType === "evimed" ? evimedSubject(record.evimedUserId) : "";
      if (evimedUserId) this.evimedUserIds.set(id, evimedUserId);
      this.users.set(id, {
        id,
        tenantId: id,
        name: typeof record.name === "string" ? record.name : id,
        passwordHash: authType === "local" ? record.passwordHash : null,
        authType,
        rootDir: path.join(this.config.dataDir, "users", id),
      });
    }
    const bootstrapId = this.config.bootstrapUser ? safeId(this.config.bootstrapUser, "username") : "";
    // Seed whenever the configured account is absent, not only into an empty
    // set — the Postgres store was changed for exactly this reason and this one
    // was left behind. Gating on emptiness means one unrelated account is enough
    // for the configured administrator never to be created, with the user, the
    // password and the configuration all in place and nothing reporting it.
    if (
      !this.users.has(bootstrapId) &&
      bootstrapId &&
      this.config.bootstrapPassword &&
      !this.deletedUsers.has(bootstrapId)
    ) {
      await this.createUser(this.config.bootstrapUser, this.config.bootstrapPassword, this.config.bootstrapUser);
    }
    this.usersLoaded = true;
  }

  async saveUsers() {
    const users = [...this.users.values()]
      .filter((user) => user.passwordHash || externalAuthType(user.authType))
      .map((user) => ({
        id: user.id,
        name: user.name,
        authType: externalAuthType(user.authType) ? user.authType : "local",
        ...(user.passwordHash ? { passwordHash: user.passwordHash } : {}),
        ...(user.authType === "evimed" && this.evimedUserIds.has(user.id)
          ? { evimedUserId: this.evimedUserIds.get(user.id) }
          : {}),
      }));
    await writeJsonState(this.config, this.config.usersFile, {
      version: 1,
      users,
      deletedUsers: [...this.deletedUsers].sort(),
    });
  }

  async createUser(username, password, name = username) {
    const id = safeId(username, "username");
    if (isReservedAccountIdentity(id, name)) throw platformAccountReserved();
    if (isEvimedDerivedAccountId(id)) throw accountNameReserved();
    if (!meetsPasswordMinimum(password)) {
      throw new HttpError(400, "weak_password", `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    if (this.users.has(id)) throw new HttpError(409, "user_exists", "User already exists.");
    this.deletedUsers.delete(id);
    const userRoot = path.join(this.config.dataDir, "users", id);
    await ensureUserRoot(this.config, userRoot);
    const user = {
      id,
      tenantId: id,
      name: typeof name === "string" && name.trim() ? name.trim() : id,
      passwordHash: hashPassword(password),
      authType: "local",
      rootDir: userRoot,
    };
    this.users.set(id, user);
    await this.saveUsers();
    return this.publicUser(user);
  }

  async changePassword(userId, currentPassword, nextPassword) {
    await this.loadUsers();
    const user = this.users.get(userId);
    assertPasswordChange(user, currentPassword, nextPassword);
    user.passwordHash = hashPassword(nextPassword);
    this.users.set(userId, user);
    await this.saveUsers();
  }

  /**
   * The account behind an identity this deployment did not authenticate itself:
   * created the first time it is seen, with a personal tenant of its own, and
   * resolved to the same account every time after. The caller has already
   * turned the provider's subject into an id of ours — nothing of the
   * credential it came from is stored here.
   *
   * An `evimed` account also keeps EviMed's own user id (`evimedUserId`), the
   * one EviMed's credits service knows the person by; a later sign-in that
   * reports a different one replaces it.
   *
   * @param {string} userId @param {string} name
   * @param {"oidc" | "evimed"} authType
   * @param {{ evimedUserId?: string | null }} [identity]
   */
  async upsertExternalUser(userId, name, authType, { evimedUserId = null } = {}) {
    const id = safeId(userId, `${authType} user id`);
    if (isReservedAccountIdentity(id, null)) throw platformAccountReserved();
    const subject = authType === "evimed" ? evimedSubject(evimedUserId) : "";
    await this.loadUsers();
    const existing = this.users.get(id);
    // An id that already belongs to another kind of account is refused rather
    // than converted: a password account and an external identity that collide
    // are two people until someone says otherwise.
    if (existing && existing.authType !== authType) {
      throw new HttpError(409, "identity_collision", "External identity conflicts with an existing account.");
    }
    const displayName = externalDisplayName(name);
    const userRoot = path.join(this.config.dataDir, "users", id);
    await ensureUserRoot(this.config, userRoot);
    const user = existing ?? {
      id,
      tenantId: id,
      name: displayName,
      passwordHash: null,
      authType,
      rootDir: userRoot,
    };
    const relinked = Boolean(subject) && this.evimedUserIds.get(id) !== subject;
    const changed = !existing || user.name !== displayName || this.deletedUsers.has(id) || relinked;
    user.name = displayName;
    this.deletedUsers.delete(id);
    this.users.set(id, user);
    if (subject) this.evimedUserIds.set(id, subject);
    if (changed) await this.saveUsers();
    return user;
  }

  /** @param {string} userId @param {string} name */
  async upsertOidcUser(userId, name) {
    return this.upsertExternalUser(userId, name, "oidc");
  }

  /** The account behind a user of the EviMed shell (fusion plan §9.2), with
   *  EviMed's own id for that user as introspection reported it.
   *  @param {string} userId @param {string} name @param {string} evimedUserId */
  async upsertEvimedUser(userId, name, evimedUserId) {
    return this.upsertExternalUser(userId, name, "evimed", { evimedUserId });
  }

  /**
   * EviMed's own id for the person behind one account, or null when the
   * account is not an EviMed one or has not signed in since this was recorded.
   * The credits client is its only reader: it is what a deduction and a
   * balance read name, because the account id here is a one-way hash EviMed
   * cannot resolve. Never written to a run ledger, a workspace file or a log.
   * @param {string} userId
   * @returns {Promise<string | null>}
   */
  async evimedUserIdOf(userId) {
    await this.loadUsers();
    const user = this.users.get(String(userId ?? ""));
    if (user?.authType !== "evimed") return null;
    return this.evimedUserIds.get(user.id) ?? null;
  }

  async userById(id) {
    await this.loadUsers();
    const user = this.users.get(id);
    if (!user) return null;
    await ensureUserRoot(this.config, user.rootDir);
    return user;
  }

  async selectedProject(req, user) {
    const url = new URL(req.url ?? "/", "http://open-science.local");
    const headerProject = req.headers["x-open-science-project"];
    const projectId = Array.isArray(headerProject)
      ? headerProject[0]
      : headerProject || url.searchParams.get("projectId") || "default";
    assertClientProject(projectId);
    return this.requireProject(user, projectId);
  }

  async listProjects(user) {
    const root = await ensureProjectsRoot(this.config, user);
    // An unreadable root used to become an empty list plus a synthesised
    // "default", which is what a user with no projects sees. Someone whose
    // project directory lost its permissions was told their work was gone.
    const entries = await fs.readdir(root, { withFileTypes: true }).catch((error) => {
      if (error?.code === "ENOENT") return [];
      throw new HttpError(500, "projects_unreadable", "The project directory could not be read.");
    });
    const projects = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const project = await this.projectFor(user, entry.name);
      projects.push({ id: project.id, name: project.name, archivedAt: project.archivedAt ?? null });
    }
    if (!projects.some((project) => project.id === "default")) {
      const project = await this.defaultProject(user);
      projects.push({ id: project.id, name: project.name, archivedAt: project.archivedAt ?? null });
    }
    projects.sort((a, b) => a.name.localeCompare(b.name));
    return projects;
  }

  async listStoredProjects() {
    const root = usersRoot(this.config);
    await assertNoSymlinkPath(this.config.dataDir, root, { allowMissingTail: true });
    const users = await fs.readdir(root, { withFileTypes: true }).catch((err) => {
      if (err?.code === "ENOENT") return [];
      throw err;
    });
    const projects = [];
    for (const userEntry of users) {
      if (userEntry.isSymbolicLink()) {
        throw new HttpError(403, "path_forbidden", "user roots must not be symbolic links.");
      }
      if (!userEntry.isDirectory()) continue;
      let userId;
      try {
        userId = safeId(userEntry.name, "user id");
      } catch {
        continue;
      }
      const userRoot = path.join(root, userId);
      await assertNoSymlinkPath(root, userRoot);
      const projectsRoot = path.join(userRoot, "projects");
      await assertNoSymlinkPath(userRoot, projectsRoot, { allowMissingTail: true });
      const projectEntries = await fs.readdir(projectsRoot, { withFileTypes: true }).catch((err) => {
        if (err?.code === "ENOENT") return [];
        throw err;
      });
      const user = { id: userId, tenantId: userId, name: userId, rootDir: userRoot };
      for (const projectEntry of projectEntries) {
        if (projectEntry.isSymbolicLink()) {
          throw new HttpError(403, "path_forbidden", "project roots must not be symbolic links.");
        }
        if (!projectEntry.isDirectory()) continue;
        try {
          projects.push(await this.projectFor(user, projectEntry.name));
        } catch (err) {
          if (err instanceof HttpError && err.status === 400) continue;
          throw err;
        }
      }
    }
    return projects;
  }

  async createProject(user, id, name = id) {
    const project = await this.projectFor(user, id, name);
    return { id: project.id, name: project.name, archivedAt: project.archivedAt ?? null };
  }

  /** @param {any} user @param {string} projectId @param {string} rawName */
  async renameProject(user, projectId, rawName) {
    const name = projectDisplayName(rawName);
    const project = await this.requireProject(user, projectId);
    await this.updateProjectJson(project, (meta) => ({ ...meta, name }));
    project.name = name;
    return { id: project.id, name, archivedAt: project.archivedAt ?? null };
  }

  /** @param {any} user @param {string} projectId @param {boolean} archived */
  async archiveProject(user, projectId, archived) {
    const id = safeId(projectId, "project id");
    if (id === "default") throw new HttpError(400, "default_project_protected", "The default project cannot be archived.");
    const project = await this.requireProject(user, id);
    const archivedAt = archived ? (project.archivedAt ?? new Date().toISOString()) : null;
    await this.updateProjectJson(project, (meta) => {
      const next = { ...meta };
      delete next.archivedAt;
      return archivedAt ? { ...next, archivedAt } : next;
    });
    project.archivedAt = archivedAt;
    return { id, name: project.name, archivedAt };
  }

  /** @param {any} project @param {(meta: Record<string, any>) => Record<string, any>} change */
  async updateProjectJson(project, change) {
    const metaFile = path.join(project.rootDir, "project.json");
    await assertNoSymlinkPath(project.rootDir, metaFile, { allowMissingTail: true });
    let meta = { id: project.id, name: project.name };
    try {
      meta = JSON.parse(await fs.readFile(metaFile, "utf8"));
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }
    await writeProjectJson(project.rootDir, metaFile, change(meta));
  }

  async deleteProject(user, projectId, { beforeDelete = null } = {}) {
    const id = safeId(projectId, "project id");
    if (id === "default") {
      throw new HttpError(400, "default_project_protected", "The default project cannot be deleted.");
    }
    const projectsRoot = await ensureProjectsRoot(this.config, user);
    const projectRoot = path.join(projectsRoot, id);
    await assertNoSymlinkPath(projectsRoot, projectRoot, {
      missingCode: "project_not_found",
      missingMessage: "Project not found.",
    });
    const stat = await fs.lstat(projectRoot).catch((err) => {
      if (err?.code === "ENOENT") return null;
      throw err;
    });
    if (!stat?.isDirectory()) {
      throw new HttpError(404, "project_not_found", "Project not found.");
    }
    if (beforeDelete) await beforeDelete(null);
    await removeTree(projectRoot);
    this.projects.delete(`${user.id}:${id}`);
    return { id };
  }

  /** @param {any} user @param {{beforeDelete?: ((userId: string, client: any) => Promise<void>) | null}} options */
  async deleteUser(user, { beforeDelete = null } = {}) {
    if (isPlatformAccount(user)) throw platformAccountProtected();
    const id = safeId(user.id, "user id");
    await this.loadUsers();
    await this.loadSessions();
    const root = usersRoot(this.config);
    const userRoot = path.join(root, id);
    await assertNoSymlinkPath(root, userRoot, {
      missingCode: "user_not_found",
      missingMessage: "User not found.",
    });
    const stat = await fs.lstat(userRoot).catch((err) => {
      if (err?.code === "ENOENT") return null;
      throw err;
    });
    if (!stat?.isDirectory()) {
      throw new HttpError(404, "user_not_found", "User not found.");
    }

    if (beforeDelete) await beforeDelete(id, null);
    await removeTree(userRoot);
    for (const key of [...this.projects.keys()]) {
      if (key.startsWith(`${id}:`)) this.projects.delete(key);
    }
    for (const [sessionId, session] of [...this.sessions.entries()]) {
      if (session.userId === id) this.sessions.delete(sessionId);
    }
    this.deletedUsers.add(id);
    this.users.delete(id);
    this.evimedUserIds.delete(id);
    await Promise.all([this.saveSessions(), this.saveUsers()]);
    return { id };
  }

  async defaultProject(user) {
    return this.projectFor(user, "default", DEFAULT_PROJECT_NAME);
  }

  async requireProject(user, projectId = "default") {
    const id = safeId(projectId, "project id");
    if (id === "default") return this.defaultProject(user);
    const projectsRoot = await ensureProjectsRoot(this.config, user);
    const projectRoot = path.join(projectsRoot, id);
    await assertNoSymlinkPath(projectsRoot, projectRoot, {
      missingCode: "project_not_found",
      missingMessage: "Project not found.",
    });
    const stat = await fs.stat(projectRoot).catch((err) => {
      if (err?.code === "ENOENT") return null;
      throw err;
    });
    if (!stat?.isDirectory()) {
      throw new HttpError(404, "project_not_found", "Project not found.");
    }
    return this.projectFor(user, id);
  }

  async projectFor(user, projectId = "default", name = projectId) {
    const id = safeId(projectId, "project id");
    const key = `${user.id}:${id}`;
    if (this.projects.has(key)) {
      const cached = this.projects.get(key);
      await ensureProjectTree(this.config, cached);
      return cached;
    }
    const projectsRoot = await ensureProjectsRoot(this.config, user);
    const projectRoot = path.join(projectsRoot, id);
    const workspaceRoot = path.join(projectRoot, "workspace");
    const runtimeDir = path.join(projectRoot, "runtime");
    const metaDir = path.join(projectRoot, ".openscience");
    await ensureScopedDir(projectsRoot, projectRoot);
    await ensureScopedDir(projectRoot, workspaceRoot);
    await ensureScopedDir(projectRoot, runtimeDir);
    await ensureScopedDir(projectRoot, metaDir);
    const metaFile = path.join(projectRoot, "project.json");
    await assertNoSymlinkPath(projectRoot, metaFile, { allowMissingTail: true });
    let displayName = name;
    let activeWorkspace = "";
    let archivedAt = null;
    try {
      const meta = JSON.parse(await fs.readFile(metaFile, "utf8"));
      if (typeof meta.name === "string" && meta.name.trim()) displayName = meta.name.trim();
      if (this.isWorkspaceName(meta.activeWorkspace)) activeWorkspace = meta.activeWorkspace;
      if (typeof meta.archivedAt === "string" && Number.isFinite(Date.parse(meta.archivedAt))) archivedAt = meta.archivedAt;
      // The seeded English name, renamed once (see DEFAULT_PROJECT_NAME).
      if (id === "default" && displayName === legacyDefaultProjectName && meta.defaultNameMigrated !== true) {
        displayName = DEFAULT_PROJECT_NAME;
        await writeProjectJson(projectRoot, metaFile, { ...meta, name: displayName, defaultNameMigrated: true });
      }
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
      await writeProjectJson(projectRoot, metaFile, { id, name: displayName });
    }
    const workspaceDir = activeWorkspace ? path.join(workspaceRoot, activeWorkspace) : workspaceRoot;
    await ensureScopedDir(workspaceRoot, workspaceDir);
    const project = {
      id,
      name: displayName,
      tenantId: user.tenantId ?? user.id,
      userId: user.id,
      userRoot: user.rootDir,
      rootDir: projectRoot,
      workspaceDir,
      baseDir: workspaceRoot,
      runtimeDir,
      metaDir,
      activeWorkspace,
      archivedAt,
    };
    this.projects.set(key, project);
    return project;
  }

  isWorkspaceName(name) {
    return typeof name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_. -]{0,127}$/.test(name);
  }

  async setProjectWorkspace(project, name) {
    await ensureProjectTree(this.config, project);
    const activeWorkspace = name || "";
    if (activeWorkspace && !this.isWorkspaceName(activeWorkspace)) {
      throw new HttpError(400, "invalid_workspace", "workspace name contains unsupported characters.");
    }
    const workspaceDir = activeWorkspace ? path.join(project.baseDir, activeWorkspace) : project.baseDir;
    await ensureScopedDir(project.baseDir, workspaceDir);
    project.workspaceDir = workspaceDir;
    project.activeWorkspace = activeWorkspace;
    // Merged into what is there, so a workspace switch keeps an archive mark
    // and the default name's one-time migration record.
    await this.updateProjectJson(project, (meta) => ({ ...meta, id: project.id, name: project.name, activeWorkspace }));
    return project;
  }

  async readiness() {
    return { mode: "file", shared: false };
  }

  async loginUserCount() {
    await this.loadUsers();
    return [...this.users.values()].filter((user) => user.passwordHash).length;
  }

  /** "present" | "deleted" | "absent" for the configured bootstrap account.
   *  Counting logins is not the same question: three unrelated accounts make the
   *  count non-zero while the administrator this deployment is configured for
   *  cannot log in at all. */
  async bootstrapUserState() {
    const id = this.config.bootstrapUser;
    if (!id) return "unconfigured";
    await this.loadUsers();
    if (this.users.has(id)) return "present";
    return this.deletedUsers.has(id) ? "deleted" : "absent";
  }

  async close() {}
}

/**
 * What both stores check before a password moves: the account signs in with
 * one, the current one is right, and the new one clears the same floor
 * registration sets. `invalid_credentials` and not a dedicated code, so the
 * answer to a wrong current password is the same sentence a wrong login gets.
 *
 * @param {{ authType?: string, passwordHash?: string | null } | null | undefined} user
 * @param {unknown} currentPassword
 * @param {unknown} nextPassword
 */
function assertPasswordChange(user, currentPassword, nextPassword) {
  if (!user) throw new HttpError(404, "user_not_found", "User is unavailable.");
  if (user.authType !== "local" || !user.passwordHash) {
    throw new HttpError(404, "auth_method_disabled", "This account does not sign in with a password.");
  }
  if (typeof currentPassword !== "string" || !verifyPassword(currentPassword, user.passwordHash)) {
    throw new HttpError(401, "invalid_credentials", "Invalid username or password.");
  }
  if (!meetsPasswordMinimum(nextPassword)) {
    throw new HttpError(400, "weak_password", `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
}

function databaseUser(config, row) {
  if (!row) return null;
  return {
    id: row.id,
    tenantId: row.id,
    name: row.name,
    passwordHash: row.password_hash,
    authType: row.auth_type,
    ...(typeof row.account_created_at === "string" ? { accountCreatedAt: row.account_created_at } : {}),
    rootDir: path.join(config.dataDir, "users", row.id),
  };
}

function databaseSession(row) {
  if (!row) return null;
  return {
    userId: row.user_id,
    csrfToken: row.csrf_token,
    createdAt: new Date(row.created_at).getTime(),
    expiresAt: new Date(row.expires_at).getTime(),
  };
}

function prepareDatabaseSession(config, user, evimedCredential) {
  const newSession = randomId("sess_");
  const ttlMs = sessionTtlMs(config);
  const session = { userId: user.id, csrfToken: randomId("csrf_"), createdAt: Date.now(), expiresAt: Date.now() + ttlMs };
  const binding = sessionKey(newSession);
  const encrypted = sealEvimedSessionCredential(config, binding, user.id, session.expiresAt, evimedCredential);
  return { newSession, ttlMs, session, binding, encrypted };
}

async function insertDatabaseSession(client, prepared) {
  const { session, binding, encrypted } = prepared;
  await client.query(
    `INSERT INTO ${CONTROL_PLANE_SCHEMA}.auth_sessions
       (id_hash, user_id, csrf_token, created_at, expires_at, evimed_search_credential)
     VALUES ($1, $2, $3, to_timestamp($4 / 1000.0), to_timestamp($5 / 1000.0), $6)`,
    [binding, session.userId, session.csrfToken, session.createdAt, session.expiresAt, encrypted],
  );
}

function publishDatabaseSession(store, user, req, res, prepared) {
  setSessionCookie(res, store.config.sessionCookieName, prepared.newSession,
    shouldUseSecureCookies(req, store.config), Math.max(1, Math.floor(prepared.ttlMs / 1000)));
  signedIn(store, user);
  return prepared.session;
}

function databaseResearchSession(row) {
  if (!row) return null;
  return Object.freeze({
    sessionId: row.session_id,
    mode: row.mode,
    agentId: row.agent_id,
    agentVersion: row.agent_version,
    runtimeAgent: row.runtime_agent,
    // The documents this conversation is limited to (a jsonb array of ids), or null for all of them.
    originReference: conversationReference(row.origin_reference),
    sourceScope: Array.isArray(row.source_scope) ? Object.freeze([...row.source_scope]) : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  });
}

/**
 * A project as the list says it. `createdAt` is the day the project was made —
 * the one thing that tells two projects of the same name apart (2026-10-07
 * audit, 设置 · 项目); it is absent where the store has no such day.
 * @param {{ id: string, name: string, archived_at: Date | string | null, created_at?: Date | string | null }} row
 */
function projectSummary(row) {
  return {
    id: row.id,
    name: row.name,
    archivedAt: row.archived_at == null ? null : new Date(row.archived_at).toISOString(),
    ...(row.created_at == null ? {} : { createdAt: new Date(row.created_at).toISOString() }),
  };
}

function databaseConflict(error, code, message) {
  if (error?.code === "23505") return new HttpError(409, code, message);
  return error;
}

async function lockUserIdentity(client, userId) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`evimed-user:${userId}`]);
}

export class PostgresStore extends InMemoryStore {
  constructor(config, options = {}) {
    super(config);
    this.database = new ControlPlaneDatabase(config, { pool: options.databasePool });
    this.stateStoreKind = "postgres";
    /** Expired sign-ins this process has deleted (`open_science_auth_sessions_purged_total`). */
    this.expiredSessionsPurged = 0;
  }

  async readiness() {
    const health = await this.database.health();
    if (health.schemaVersion !== CONTROL_PLANE_SCHEMA_VERSION) {
      throw new HttpError(503, "database_schema_mismatch", "The control-plane database schema is not current.");
    }
    return { mode: "postgres", shared: true, schemaVersion: health.schemaVersion };
  }

  async loadUsers() {
    await this.database.migrate();
    let result = await this.database.query(
      `SELECT id, name, password_hash, auth_type FROM ${CONTROL_PLANE_SCHEMA}.users ORDER BY id`,
    );
    const bootstrapId = this.config.bootstrapUser ? safeId(this.config.bootstrapUser, "username") : "";
    // Seed the configured account whenever it is absent, not only when the table
    // is empty. Gating on an empty table meant that once any other account
    // existed — an access grant issued for a neighbouring service, say — the
    // configured administrator was never created: the user, the password file
    // and the environment were all in place, login failed with
    // invalid_credentials, and nothing anywhere reported a problem. The INSERT
    // below already refuses to resurrect a deliberately deleted id, which is
    // what makes creating-when-absent safe rather than a way back in.
    const bootstrapMissing = Boolean(bootstrapId)
      && !result.rows.some((row) => row.id === bootstrapId);
    if (bootstrapMissing && this.config.bootstrapPassword) {
      await this.database.transaction(async (client) => {
        await lockUserIdentity(client, bootstrapId);
        const current = await client.query(
          `SELECT EXISTS (SELECT 1 FROM ${CONTROL_PLANE_SCHEMA}.users WHERE id = $1) AS present,
                  EXISTS (SELECT 1 FROM ${CONTROL_PLANE_SCHEMA}.deleted_users WHERE id = $1) AS deleted`,
          [bootstrapId],
        );
        if (current.rows[0].present || current.rows[0].deleted) return;
        if (!meetsPasswordMinimum(this.config.bootstrapPassword)) {
          throw new HttpError(400, "weak_password", `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        }
        await client.query(
          `INSERT INTO ${CONTROL_PLANE_SCHEMA}.users(id, name, password_hash, auth_type)
           SELECT $1, $2, $3, 'local'
            WHERE NOT EXISTS (SELECT 1 FROM ${CONTROL_PLANE_SCHEMA}.deleted_users WHERE id = $1)
           ON CONFLICT (id) DO NOTHING`,
          [bootstrapId, this.config.bootstrapUser, hashPassword(this.config.bootstrapPassword)],
        );
      });
      result = await this.database.query(
        `SELECT id, name, password_hash, auth_type FROM ${CONTROL_PLANE_SCHEMA}.users ORDER BY id`,
      );
    }
    this.users.clear();
    for (const row of result.rows) this.users.set(row.id, databaseUser(this.config, row));
    this.usersLoaded = true;
  }

  async saveUsers() {}

  // No cleanup here: nothing on this store calls it (see `purgeExpiredSessions`).
  async loadSessions() {
    await this.database.migrate();
    this.sessionsLoaded = true;
  }

  async saveSessions() {}

  /**
   * Delete one bounded batch of expired sign-ins, oldest first.
   *
   * Hidden knowledge: this store kept every session row it ever wrote. The
   * cleanup it had sat in `loadSessions`, and nothing calls that here — the
   * file store's callers of it (`ensureSessionUser`, `assertCsrf`,
   * `createSession`, `logout`, `deleteUser`) are all overridden below with
   * queries of their own. A row went only when its own cookie came back after
   * expiry, and a browser drops that cookie at the same moment (its Max-Age is
   * the session's TTL), so it never did. Production held 1,454 rows on
   * 2026-09-27, 1,362 of them expired, the oldest from 2026-07-29. Every read
   * filters `expires_at > now()`, so an expired row was never accepted: this
   * is housekeeping, run by the web process on a timer.
   *
   * One statement through `auth_sessions_expires_at_idx`, `limit` rows at most,
   * so a backlog is worked off over passes rather than in one long delete.
   * @param {{ limit?: number }} [options]
   * @returns {Promise<number>} rows deleted
   */
  async purgeExpiredSessions({ limit = 1_000 } = {}) {
    const batch = Math.max(1, Math.min(10_000, Math.floor(Number(limit)) || 1_000));
    const result = await this.database.query(
      `DELETE FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions WHERE id_hash IN (
         SELECT id_hash FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions WHERE expires_at <= now() ORDER BY expires_at LIMIT $1)`,
      [batch],
    );
    const deleted = Number(result.rowCount ?? 0);
    this.expiredSessionsPurged += deleted;
    return deleted;
  }

  async readCookieSession(key, purgeInvalid = true) {
    const result = await this.database.query(
      `SELECT s.user_id, s.csrf_token, s.created_at, s.expires_at,
              u.id, u.name, u.password_hash, u.auth_type, u.created_at::text AS account_created_at
         FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions s
         JOIN ${CONTROL_PLANE_SCHEMA}.users u ON u.id = s.user_id
        WHERE s.id_hash = $1 AND s.expires_at > now()`,
      [key],
    );
    // Nothing signs in as the platform account. A session naming it is treated like an expired one.
    if (result.rowCount === 1 && !isPlatformAccount({ id: result.rows[0].id, authType: result.rows[0].auth_type })) {
      const row = result.rows[0];
      return { user: databaseUser(this.config, row), session: databaseSession(row) };
    }
    if (purgeInvalid) await this.database.query(`DELETE FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions WHERE id_hash = $1`, [key]);
    return null;
  }

  async login(username, password, req, res) {
    await this.loadUsers();
    const id = safeId(username, "username");
    const user = await this.userById(id);
    // The platform account has no password and the same answer a wrong one gets: nothing says it exists.
    if (!user || isPlatformAccount(user) || !verifyPassword(password, user.passwordHash)) {
      throw new HttpError(401, "invalid_credentials", "Invalid username or password.");
    }
    const session = await this.createSession(user, req, res);
    return { user: this.publicUser(user), csrfToken: session.csrfToken };
  }

  /**
   * The user a live login session belongs to, by its stored reference, or null.
   * @param {string} reference
   */
  async sessionUserId(reference) {
    if (typeof reference !== "string" || !/^[0-9a-f]{64}$/.test(reference)) return null;
    const result = await this.database.query(
      `SELECT user_id FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions WHERE id_hash = $1 AND expires_at > now()`,
      [reference],
    );
    return result.rows[0]?.user_id ?? null;
  }

  async logout(req) {
    const cookies = parseCookies(req.headers.cookie ?? "");
    const sessionId = cookies.get(this.config.sessionCookieName);
    if (sessionId) {
      await this.database.query(
        `DELETE FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions WHERE id_hash = $1`,
        [sessionKey(sessionId)],
      );
    }
  }

  async createSession(user, req, res, { evimedCredential = /** @type {any} */ (undefined) } = {}) {
    if (isPlatformAccount(user)) throw platformAccountProtected();
    const prepared = prepareDatabaseSession(this.config, user, evimedCredential);
    await insertDatabaseSession(this.database, prepared);
    return publishDatabaseSession(this, user, req, res, prepared);
  }

  /** Existing, unchanged EviMed accounts need no user-row write on sign-in.
   * A read-only generation check and a SHARE lock keep deletion and profile changes out until session insertion commits.
   * @param {string} userId @param {string} name @param {string} evimedUserId @param {any} req @param {any} res
   * @param {unknown} evimedCredential @param {(() => void) | undefined} onCreate */
  async createExistingEvimedSession(userId, name, evimedUserId, req, res, evimedCredential, onCreate) {
    const id = safeId(userId, "evimed user id");
    if (isReservedAccountIdentity(id, null)) throw platformAccountReserved();
    const subject = evimedSubject(evimedUserId);
    if (!subject) return null;
    const displayName = externalDisplayName(name);
    const values = [id, displayName, subject];
    const matched = await this.database.query(`SELECT created_at::text AS generation FROM ${CONTROL_PLANE_SCHEMA}.users u
      WHERE u.id=$1 AND u.name=$2 AND u.auth_type='evimed' AND u.evimed_user_id=$3
        AND NOT EXISTS (SELECT 1 FROM ${CONTROL_PLANE_SCHEMA}.deleted_users d WHERE d.id=u.id)`, values);
    if (!matched.rows[0]) return null;
    const outcome = await this.database.transaction(async client => {
      const { rows } = await client.query(`SELECT u.id,u.name,u.password_hash,u.auth_type,u.created_at::text AS account_created_at
        FROM ${CONTROL_PLANE_SCHEMA}.users u WHERE u.id=$1 AND u.name=$2 AND u.auth_type='evimed' AND u.evimed_user_id=$3
          AND u.created_at=$4::timestamptz AND NOT EXISTS (SELECT 1 FROM ${CONTROL_PLANE_SCHEMA}.deleted_users d WHERE d.id=u.id)
        FOR SHARE OF u`, [...values, matched.rows[0].generation]);
      if (!rows[0]) throw new HttpError(409, "evimed_identity_changed", "The account changed during sign-in. Please retry.");
      const user = databaseUser(this.config, rows[0]);
      if (!user || isPlatformAccount(user)) throw platformAccountProtected();
      await ensureUserRoot(this.config, user.rootDir);
      onCreate?.();
      const prepared = prepareDatabaseSession(this.config, user, evimedCredential);
      await insertDatabaseSession(client, prepared);
      return { user, prepared };
    });
    return { user: outcome.user, session: publishDatabaseSession(this, outcome.user, req, res, outcome.prepared) };
  }

  async evimedSearchSession(req, res) {
    const { user } = await this.ensureSessionUser(req, res, { allowDevAuth: false });
    const binding = sessionKey(parseCookies(req.headers.cookie ?? "").get(this.config.sessionCookieName) ?? "");
    const result = await this.database.query(
      `SELECT evimed_search_credential, expires_at FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions WHERE id_hash = $1 AND user_id = $2 AND expires_at > now()`,
      [binding, user.id],
    );
    const row = result.rows[0];
    const expiresAt = row ? new Date(row.expires_at).getTime() : 0;
    return { userId: user.id, binding, expiresAt, available: evimedSessionEncryptionAvailable(this.config),
      credential: openEvimedSessionCredential(this.config, binding, user.id, expiresAt, row?.evimed_search_credential) };
  }

  async clearEvimedSearchCredential(req) {
    const binding = sessionKey(parseCookies(req.headers.cookie ?? "").get(this.config.sessionCookieName) ?? "");
    await this.database.query(`UPDATE ${CONTROL_PLANE_SCHEMA}.auth_sessions SET evimed_search_credential = NULL WHERE id_hash = $1`, [binding]);
  }

  async assertCsrf(req, pathname) {
    if (this.config.devAuth) return;
    if (deviceSessionOf(req)) return;
    const method = (req.method ?? "GET").toUpperCase();
    if (["GET", "HEAD", "OPTIONS"].includes(method)) return;
    if (SESSIONLESS_AUTH_PATHS.includes(pathname) || isEvimedAccountPath(pathname)) return;
    const cookies = parseCookies(req.headers.cookie ?? "");
    const sessionId = cookies.get(this.config.sessionCookieName);
    const key = sessionId ? sessionKey(sessionId) : null;
    const result = key
      ? await this.database.query(
          `SELECT csrf_token FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions WHERE id_hash = $1 AND expires_at > now()`,
          [key],
        )
      : { rowCount: 0, rows: [] };
    if (result.rowCount !== 1) {
      if (key) await this.database.query(`DELETE FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions WHERE id_hash = $1`, [key]);
      throw new HttpError(401, "unauthorized", "Authentication required.");
    }
    const header = req.headers["x-open-science-csrf"];
    const token = Array.isArray(header) ? header[0] : header;
    if (typeof token !== "string" || token !== result.rows[0].csrf_token) {
      throw new HttpError(403, "csrf_required", "A valid CSRF token is required.");
    }
  }

  async devUser() {
    const id = "dev";
    await this.database.transaction(async (client) => {
      await lockUserIdentity(client, id);
      await client.query(
        `INSERT INTO ${CONTROL_PLANE_SCHEMA}.users(id, name, password_hash, auth_type)
         VALUES ($1, $2, NULL, 'development') ON CONFLICT (id) DO NOTHING`,
        [id, "Development User"],
      );
    });
    return this.userById(id);
  }

  async createUser(username, password, name = username) {
    const id = safeId(username, "username");
    if (isReservedAccountIdentity(id, name)) throw platformAccountReserved();
    if (isEvimedDerivedAccountId(id)) throw accountNameReserved();
    if (!meetsPasswordMinimum(password)) {
      throw new HttpError(400, "weak_password", `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    const displayName = typeof name === "string" && name.trim() ? name.trim() : id;
    try {
      await this.database.transaction(async (client) => {
        await lockUserIdentity(client, id);
        await client.query(`DELETE FROM ${CONTROL_PLANE_SCHEMA}.deleted_users WHERE id = $1`, [id]);
        await client.query(
          `INSERT INTO ${CONTROL_PLANE_SCHEMA}.users(id, name, password_hash, auth_type)
           VALUES ($1, $2, $3, 'local')`,
          [id, displayName, hashPassword(password)],
        );
      });
    } catch (error) {
      throw databaseConflict(error, "user_exists", "User already exists.");
    }
    const user = await this.userById(id);
    return this.publicUser(user);
  }

  async changePassword(userId, currentPassword, nextPassword) {
    // Verify under the same row lock as the write: two changes proved with the
    // old password must not both succeed and silently overwrite one another.
    await this.database.transaction(async client => {
      const { rows } = await client.query(`SELECT id, name, password_hash, auth_type
        FROM ${CONTROL_PLANE_SCHEMA}.users WHERE id = $1 FOR UPDATE`, [userId]);
      const user = databaseUser(this.config, rows[0]);
      assertPasswordChange(user, currentPassword, nextPassword);
      await client.query(
        `UPDATE ${CONTROL_PLANE_SCHEMA}.users SET password_hash = $2, updated_at = now() WHERE id = $1 AND auth_type = 'local'`,
        [user.id, hashPassword(nextPassword)],
      );
    });
  }

  /** @param {string} userId @param {any} req @param {import('./authSessionRecords.mjs').AuthSessionPageOptions} options */
  async listAuthSessions(userId, req, { limit, before }) {
    const current = requestSessionKey(this.config, req);
    const { rows } = await this.database.query(`WITH owned AS (
      SELECT id_hash, created_at, expires_at,
        'login_' || encode(sha256(convert_to(id_hash, 'UTF8')), 'hex') AS id
      FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions WHERE user_id = $1 AND expires_at > now()
    ) SELECT id, created_at, expires_at, id_hash = $2 AS current FROM owned
      WHERE ($3::timestamptz IS NULL OR (date_trunc('milliseconds', created_at), id COLLATE "C") < ($3::timestamptz, $4::text COLLATE "C"))
      ORDER BY date_trunc('milliseconds', created_at) DESC, id COLLATE "C" DESC LIMIT $5`,
    [userId, current, before ? new Date(before.createdAt).toISOString() : null, before?.id ?? null, limit + 1]);
    return authSessionPage(rows.map(row => ({ id: row.id, createdAt: new Date(row.created_at).getTime(),
      expiresAt: new Date(row.expires_at).getTime(), current: row.current })), limit);
  }

  async revokeAuthSession(userId, req, id) {
    const current = requestSessionKey(this.config, req);
    const { rows } = await this.database.query(`DELETE FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions
      WHERE user_id = $1 AND expires_at > now()
        AND 'login_' || encode(sha256(convert_to(id_hash, 'UTF8')), 'hex') = $2
      RETURNING id_hash = $3 AS current`, [userId, id, current]);
    if (!rows[0]) throw new HttpError(404, "auth_session_not_found", "No such login session.");
    return { revoked: 1, current: rows[0].current };
  }

  async revokeOtherAuthSessions(userId, req) {
    const current = requestSessionKey(this.config, req);
    const result = await this.database.query(`DELETE FROM ${CONTROL_PLANE_SCHEMA}.auth_sessions
      WHERE user_id = $1 AND id_hash <> $2 AND expires_at > now()`, [userId, current]);
    return { revoked: Number(result.rowCount ?? 0), current: false };
  }

  /** @param {string} userId @param {string} name @param {"oidc" | "evimed"} authType
   *  @param {{ evimedUserId?: string | null }} [identity] */
  async upsertExternalUser(userId, name, authType, { evimedUserId = null } = {}) {
    const id = safeId(userId, `${authType} user id`);
    if (!EXTERNAL_AUTH_TYPES.includes(authType)) {
      throw new HttpError(400, "invalid_id", "Unknown external identity kind.");
    }
    if (isReservedAccountIdentity(id, null)) throw platformAccountReserved();
    const subject = authType === "evimed" ? evimedSubject(evimedUserId) : "";
    const displayName = externalDisplayName(name);
    return this.database.transaction(async (client) => {
      await lockUserIdentity(client, id);
      const existing = await client.query(
        `SELECT id, name, password_hash, auth_type FROM ${CONTROL_PLANE_SCHEMA}.users WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (existing.rowCount && existing.rows[0].auth_type !== authType) {
        throw new HttpError(409, "identity_collision", "External identity conflicts with an existing account.");
      }
      await client.query(`DELETE FROM ${CONTROL_PLANE_SCHEMA}.deleted_users WHERE id = $1`, [id]);
      // EviMed's own id is written when introspection reported one and kept
      // otherwise, so an OIDC sign-in never clears it and a changed one is
      // replaced. It is not returned: the user object travels everywhere.
      const result = await client.query(
        `INSERT INTO ${CONTROL_PLANE_SCHEMA}.users(id, name, password_hash, auth_type, evimed_user_id)
         VALUES ($1, $2, NULL, $3, $4)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name,
           evimed_user_id = COALESCE(EXCLUDED.evimed_user_id, ${CONTROL_PLANE_SCHEMA}.users.evimed_user_id),
           updated_at = now()
         RETURNING id, name, password_hash, auth_type`,
        [id, displayName, authType, subject || null],
      );
      const user = databaseUser(this.config, result.rows[0]);
      await ensureUserRoot(this.config, user.rootDir);
      return user;
    });
  }

  /** @param {string} userId @returns {Promise<string | null>} */
  async evimedUserIdOf(userId) {
    const result = await this.database.query(
      `SELECT evimed_user_id FROM ${CONTROL_PLANE_SCHEMA}.users WHERE id = $1 AND auth_type = 'evimed'`,
      [String(userId ?? "")],
    );
    return result.rows[0]?.evimed_user_id ?? null;
  }

  async userById(id) {
    const result = await this.database.query(
      `SELECT id, name, password_hash, auth_type, created_at::text AS account_created_at FROM ${CONTROL_PLANE_SCHEMA}.users WHERE id = $1`,
      [id],
    );
    const user = databaseUser(this.config, result.rows[0]);
    if (user) await ensureUserRoot(this.config, user.rootDir);
    return user;
  }

  async loginUserCount() {
    await this.loadUsers();
    const result = await this.database.query(
      `SELECT count(*)::integer AS count FROM ${CONTROL_PLANE_SCHEMA}.users WHERE password_hash IS NOT NULL`,
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  /** Deletion is deliberate and seeding refuses to undo it, so "deleted" is a
   *  third state and not a failure — but it has to be visible, because the
   *  deployment is then configured for an administrator who will never exist. */
  async bootstrapUserState() {
    const id = this.config.bootstrapUser;
    if (!id) return "unconfigured";
    await this.loadUsers();
    const present = await this.database.query(
      `SELECT 1 FROM ${CONTROL_PLANE_SCHEMA}.users WHERE id = $1`,
      [id],
    );
    if (present.rowCount) return "present";
    const removed = await this.database.query(
      `SELECT 1 FROM ${CONTROL_PLANE_SCHEMA}.deleted_users WHERE id = $1`,
      [id],
    );
    return removed.rowCount ? "deleted" : "absent";
  }

  async projectFromRow(user, row) {
    if (!row) return null;
    const archivedAt = row.archived_at == null ? null : new Date(row.archived_at).toISOString();
    const id = safeId(row.id, "project id");
    const projectsRoot = await ensureProjectsRoot(this.config, user);
    const projectRoot = path.join(projectsRoot, id);
    const workspaceRoot = path.join(projectRoot, "workspace");
    const runtimeDir = path.join(projectRoot, "runtime");
    const metaDir = path.join(projectRoot, ".openscience");
    await ensureScopedDir(projectsRoot, projectRoot);
    await ensureScopedDir(projectRoot, workspaceRoot);
    await ensureScopedDir(projectRoot, runtimeDir);
    await ensureScopedDir(projectRoot, metaDir);
    const activeWorkspace = this.isWorkspaceName(row.active_workspace) ? row.active_workspace : "";
    const workspaceDir = activeWorkspace ? path.join(workspaceRoot, activeWorkspace) : workspaceRoot;
    await ensureScopedDir(workspaceRoot, workspaceDir);
    const project = {
      id,
      name: row.name,
      ...(typeof row.account_created_at === "string" ? { accountCreatedAt: row.account_created_at } : {}),
      ...(typeof row.project_created_at === "string" ? { projectCreatedAt: row.project_created_at } : {}),
      tenantId: user.tenantId ?? user.id,
      userId: user.id,
      userRoot: user.rootDir,
      rootDir: projectRoot,
      workspaceDir,
      baseDir: workspaceRoot,
      runtimeDir,
      metaDir,
      activeWorkspace,
      maxBytes: Number(row.quota_bytes),
      archivedAt,
    };
    this.projects.set(`${user.id}:${id}`, project);
    return project;
  }

  async ensureDefaultProject(user) {
    await this.database.query(
      `INSERT INTO ${CONTROL_PLANE_SCHEMA}.projects(user_id, id, name, quota_bytes)
       VALUES ($1, 'default', $3, $2)
       ON CONFLICT (user_id, id) DO NOTHING`,
      [user.id, this.config.maxProjectBytes, DEFAULT_PROJECT_NAME],
    );
  }

  async listProjects(user) {
    await this.ensureDefaultProject(user);
    const result = await this.database.query(
      `SELECT id, name, archived_at, created_at FROM ${CONTROL_PLANE_SCHEMA}.projects WHERE user_id = $1 ORDER BY name, id`,
      [user.id],
    );
    return result.rows.map((row) => projectSummary(row));
  }

  /** @param {any} user @param {string} projectId @param {string} rawName */
  async renameProject(user, projectId, rawName) {
    const id = safeId(projectId, "project id");
    const name = projectDisplayName(rawName);
    if (id === "default") await this.ensureDefaultProject(user);
    const result = await this.database.query(
      `UPDATE ${CONTROL_PLANE_SCHEMA}.projects SET name = $3, updated_at = now()
        WHERE user_id = $1 AND id = $2 RETURNING id, name, archived_at, created_at`,
      [user.id, id, name],
    );
    if (result.rowCount !== 1) throw new HttpError(404, "project_not_found", "Project not found.");
    const cached = this.projects.get(`${user.id}:${id}`);
    if (cached) cached.name = name;
    return projectSummary(result.rows[0]);
  }

  /** @param {any} user @param {string} projectId @param {boolean} archived */
  async archiveProject(user, projectId, archived) {
    const id = safeId(projectId, "project id");
    if (id === "default") throw new HttpError(400, "default_project_protected", "The default project cannot be archived.");
    const result = await this.database.query(
      `UPDATE ${CONTROL_PLANE_SCHEMA}.projects
          SET archived_at = CASE WHEN $3::boolean THEN coalesce(archived_at, now()) ELSE NULL END, updated_at = now()
        WHERE user_id = $1 AND id = $2 RETURNING id, name, archived_at, created_at`,
      [user.id, id, archived === true],
    );
    if (result.rowCount !== 1) throw new HttpError(404, "project_not_found", "Project not found.");
    const summary = projectSummary(result.rows[0]);
    const cached = this.projects.get(`${user.id}:${id}`);
    if (cached) cached.archivedAt = summary.archivedAt;
    return summary;
  }

  async listStoredProjects() {
    return this.database.transaction(async (client) => {
      const result = await client.query(
        `SELECT p.id, p.name, p.active_workspace, p.quota_bytes, p.archived_at,
                u.id AS user_id, u.name AS user_name, u.password_hash, u.auth_type,
                u.created_at::text AS account_created_at, p.created_at::text AS project_created_at
           FROM ${CONTROL_PLANE_SCHEMA}.projects p
           JOIN ${CONTROL_PLANE_SCHEMA}.users u ON u.id = p.user_id
          ORDER BY p.user_id, p.id
          FOR SHARE OF p`,
      );
      const projects = [];
      for (const row of result.rows) {
        const user = databaseUser(this.config, {
          id: row.user_id,
          name: row.user_name,
          password_hash: row.password_hash,
          auth_type: row.auth_type,
          account_created_at: row.account_created_at,
        });
        await ensureUserRoot(this.config, user.rootDir);
        projects.push(await this.projectFromRow(user, row));
      }
      return projects;
    });
  }

  async createProject(user, rawId, name = rawId) {
    const id = safeId(rawId, "project id");
    const displayName = typeof name === "string" && name.trim() ? name.trim() : id;
    /** @type {{ created_at?: Date | string } | undefined} */
    let created;
    try {
      await this.database.transaction(async (client) => {
        const result = await client.query(
          `INSERT INTO ${CONTROL_PLANE_SCHEMA}.projects(user_id, id, name, quota_bytes)
           VALUES ($1, $2, $3, $4)
           RETURNING id, name, active_workspace, quota_bytes, archived_at, created_at,
             (SELECT created_at::text FROM ${CONTROL_PLANE_SCHEMA}.users WHERE id=$1) AS account_created_at`,
          [user.id, id, displayName, this.config.maxProjectBytes],
        );
        await this.projectFromRow(user, result.rows[0]);
        created = result.rows[0];
      });
    } catch (error) {
      throw databaseConflict(error, "project_exists", "Project already exists.");
    }
    return projectSummary({ id, name: displayName, archived_at: null, created_at: created?.created_at });
  }

  async defaultProject(user) {
    await this.ensureDefaultProject(user);
    return this.requireProject(user, "default");
  }

  async requireProject(user, projectId = "default") {
    const id = safeId(projectId, "project id");
    if (id === "default") await this.ensureDefaultProject(user);
    return this.database.transaction(async (client) => {
      const result = await client.query(
        `SELECT p.id, p.name, p.active_workspace, p.quota_bytes, p.archived_at,
                u.created_at::text AS account_created_at, p.created_at::text AS project_created_at
           FROM ${CONTROL_PLANE_SCHEMA}.projects p
           JOIN ${CONTROL_PLANE_SCHEMA}.users u ON u.id=p.user_id
          WHERE p.user_id = $1 AND p.id = $2 FOR SHARE OF p`,
        [user.id, id],
      );
      if (result.rowCount !== 1) throw new HttpError(404, "project_not_found", "Project not found.");
      return this.projectFromRow(user, result.rows[0]);
    });
  }

  async projectFor(user, projectId = "default", name = projectId) {
    const id = safeId(projectId, "project id");
    const displayName = typeof name === "string" && name.trim() ? name.trim() : id;
    return this.database.transaction(async (client) => {
      await client.query(
        `INSERT INTO ${CONTROL_PLANE_SCHEMA}.projects(user_id, id, name, quota_bytes)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, id) DO NOTHING`,
        [user.id, id, displayName, this.config.maxProjectBytes],
      );
      const result = await client.query(
        `SELECT p.id, p.name, p.active_workspace, p.quota_bytes, p.archived_at,
                u.created_at::text AS account_created_at, p.created_at::text AS project_created_at
           FROM ${CONTROL_PLANE_SCHEMA}.projects p
           JOIN ${CONTROL_PLANE_SCHEMA}.users u ON u.id=p.user_id
          WHERE p.user_id = $1 AND p.id = $2 FOR SHARE OF p`,
        [user.id, id],
      );
      if (result.rowCount !== 1) throw new HttpError(404, "project_not_found", "Project not found.");
      return this.projectFromRow(user, result.rows[0]);
    });
  }

  async deleteProject(user, projectId, { beforeDelete = null } = {}) {
    const id = safeId(projectId, "project id");
    if (id === "default") {
      throw new HttpError(400, "default_project_protected", "The default project cannot be deleted.");
    }
    await this.database.transaction(async (client) => {
      if (beforeDelete) await beforeDelete(client);
      const locked = await client.query(
        `SELECT id FROM ${CONTROL_PLANE_SCHEMA}.projects
          WHERE user_id = $1 AND id = $2 FOR UPDATE`,
        [user.id, id],
      );
      if (locked.rowCount !== 1) throw new HttpError(404, "project_not_found", "Project not found.");
      const projectsRoot = await ensureProjectsRoot(this.config, user);
      const projectRoot = path.join(projectsRoot, id);
      await assertNoSymlinkPath(projectsRoot, projectRoot, { allowMissingTail: true });
      await removeTree(projectRoot);
      await client.query(
        `DELETE FROM ${CONTROL_PLANE_SCHEMA}.projects WHERE user_id = $1 AND id = $2`,
        [user.id, id],
      );
    });
    this.projects.delete(`${user.id}:${id}`);
    return { id };
  }

  async setProjectWorkspace(project, name) {
    const activeWorkspace = name || "";
    if (activeWorkspace && !this.isWorkspaceName(activeWorkspace)) {
      throw new HttpError(400, "invalid_workspace", "workspace name contains unsupported characters.");
    }
    const workspaceDir = activeWorkspace ? path.join(project.baseDir, activeWorkspace) : project.baseDir;
    await this.database.transaction(async (client) => {
      const locked = await client.query(
        `SELECT id FROM ${CONTROL_PLANE_SCHEMA}.projects
          WHERE user_id = $1 AND id = $2 FOR UPDATE`,
        [project.userId, project.id],
      );
      if (locked.rowCount !== 1) throw new HttpError(404, "project_not_found", "Project not found.");
      await ensureScopedDir(project.baseDir, workspaceDir);
      await client.query(
        `UPDATE ${CONTROL_PLANE_SCHEMA}.projects
            SET active_workspace = $3, updated_at = now()
          WHERE user_id = $1 AND id = $2`,
        [project.userId, project.id, activeWorkspace],
      );
    });
    project.workspaceDir = workspaceDir;
    project.activeWorkspace = activeWorkspace;
    return project;
  }

  /** @param {any} user @param {{beforeLock?: ((userId: string, client: any) => Promise<void>) | null,beforeDelete?: ((userId: string, client: any) => Promise<void>) | null}} options */
  async deleteUser(user, { beforeLock = null, beforeDelete = null } = {}) {
    if (isPlatformAccount(user)) throw platformAccountProtected();
    const id = safeId(user.id, "user id");
    const root = usersRoot(this.config);
    const userRoot = path.join(root, id);
    const deleted = await this.database.transaction(async (client) => {
      if (beforeLock) await beforeLock(id, client);
      await lockUserIdentity(client, id);
      const locked = await client.query(
        `SELECT id FROM ${CONTROL_PLANE_SCHEMA}.users WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (locked.rowCount !== 1) return false;
      if (beforeDelete) await beforeDelete(id, client);
      await assertNoSymlinkPath(root, userRoot, { allowMissingTail: true });
      await removeTree(userRoot);
      const result = await client.query(`DELETE FROM ${CONTROL_PLANE_SCHEMA}.users WHERE id = $1`, [id]);
      if (result.rowCount !== 1) return false;
      await client.query(
        `INSERT INTO ${CONTROL_PLANE_SCHEMA}.deleted_users(id) VALUES ($1)
         ON CONFLICT (id) DO UPDATE SET deleted_at = now()`,
        [id],
      );
      return true;
    });
    if (!deleted) throw new HttpError(404, "user_not_found", "User not found.");
    for (const key of [...this.projects.keys()]) if (key.startsWith(`${id}:`)) this.projects.delete(key);
    this.users.delete(id);
    return { id };
  }

  async listResearchSessions(project) {
    const result = await this.database.query(
      `SELECT session_id, mode, agent_id, agent_version, runtime_agent, source_scope, origin_reference, created_at, updated_at
         FROM ${CONTROL_PLANE_SCHEMA}.research_sessions
        WHERE user_id = $1 AND project_id = $2 ORDER BY updated_at DESC`,
      [project.userId, project.id],
    );
    return result.rows.map(databaseResearchSession);
  }

  async getResearchSession(project, sessionId) {
    const result = await this.database.query(
      `SELECT session_id, mode, agent_id, agent_version, runtime_agent, source_scope, origin_reference, created_at, updated_at
         FROM ${CONTROL_PLANE_SCHEMA}.research_sessions
        WHERE user_id = $1 AND project_id = $2 AND session_id = $3`,
      [project.userId, project.id, sessionId],
    );
    return databaseResearchSession(result.rows[0]);
  }

  async putResearchSession(project, record, { maximum = 1_000 } = {}) {
    return this.database.transaction(async (client) => {
      const parent = await client.query(
        `SELECT 1 FROM ${CONTROL_PLANE_SCHEMA}.projects
          WHERE user_id = $1 AND id = $2 FOR UPDATE`,
        [project.userId, project.id],
      );
      if (parent.rowCount !== 1) throw new HttpError(404, "project_not_found", "Project not found.");
      const existing = await client.query(
        `SELECT mode, agent_id, agent_version, runtime_agent, created_at
           FROM ${CONTROL_PLANE_SCHEMA}.research_sessions
          WHERE user_id = $1 AND project_id = $2 AND session_id = $3 FOR UPDATE`,
        [project.userId, project.id, record.sessionId],
      );
      if (!existing.rowCount) {
        const count = await client.query(
          `SELECT count(*)::integer AS count FROM ${CONTROL_PLANE_SCHEMA}.research_sessions
            WHERE user_id = $1 AND project_id = $2`,
          [project.userId, project.id],
        );
        if (Number(count.rows[0]?.count ?? 0) >= maximum) {
          throw new HttpError(409, "research_session_limit_reached", "This project has reached its research session metadata limit.");
        }
      }
      const previous = existing.rows[0];
      if (previous && (
        previous.mode !== record.mode ||
        previous.agent_id !== record.agentId ||
        previous.agent_version !== record.agentVersion ||
        previous.runtime_agent !== record.runtimeAgent
      )) {
        throw new HttpError(409, "research_session_identity_conflict", "Research session identity cannot change after it is created.");
      }
      const result = await client.query(
        `INSERT INTO ${CONTROL_PLANE_SCHEMA}.research_sessions
           (user_id, project_id, session_id, mode, agent_id, agent_version, runtime_agent, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (user_id, project_id, session_id)
         DO UPDATE SET updated_at = EXCLUDED.updated_at
         RETURNING session_id, mode, agent_id, agent_version, runtime_agent, source_scope, origin_reference, created_at, updated_at`,
        [
          project.userId,
          project.id,
          record.sessionId,
          record.mode,
          record.agentId,
          record.agentVersion,
          record.runtimeAgent,
          record.createdAt,
          record.updatedAt,
        ],
      );
      return databaseResearchSession(result.rows[0]);
    });
  }

  /** Only the scope of a research session changes (`ResearchSessionStore.setSourceScope`); the row must exist. */
  async setResearchSessionOriginReference(project, sessionId, reference) {
    const result = await this.database.query(`UPDATE ${CONTROL_PLANE_SCHEMA}.research_sessions SET origin_reference = $4::jsonb, updated_at = now()
      WHERE user_id = $1 AND project_id = $2 AND session_id = $3
      RETURNING session_id, mode, agent_id, agent_version, runtime_agent, source_scope, origin_reference, created_at, updated_at`,
    [project.userId, project.id, sessionId, JSON.stringify(reference)]);
    if (!result.rowCount) throw new HttpError(404, "research_session_not_found", "Research session not found.");
    return databaseResearchSession(result.rows[0]);
  }

  async setResearchSessionSourceScope(project, sessionId, scope) {
    const result = await this.database.query(
      `UPDATE ${CONTROL_PLANE_SCHEMA}.research_sessions
          SET source_scope = $4::jsonb, updated_at = now()
        WHERE user_id = $1 AND project_id = $2 AND session_id = $3
        RETURNING session_id, mode, agent_id, agent_version, runtime_agent, source_scope, origin_reference, created_at, updated_at`,
      [project.userId, project.id, sessionId, scope ? JSON.stringify(scope) : null],
    );
    if (!result.rowCount) throw new HttpError(404, "research_session_not_found", "Research session not found.");
    return databaseResearchSession(result.rows[0]);
  }

  async close() {
    await this.database.close();
  }
}

export function createStore(config, options = {}) {
  if (config.stateStore === "file") return new InMemoryStore(config);
  if (config.stateStore === "postgres") return new PostgresStore(config, options);
  throw new HttpError(503, "state_store_invalid", "The control-plane state store must be file or postgres.");
}
