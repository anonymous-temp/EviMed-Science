/**
 * Unified access for the platform's own services (the specialist agents' HTTP
 * and WebSocket APIs): one sign-in, one token, one permission policy.
 *
 * The browser signs in to this control plane as it always has (an HttpOnly
 * session cookie). A signed-in client then asks for a short-lived access token
 * (`POST /api/service-auth/token`) and presents it to any service as
 * `Authorization: Bearer <token>`. The token is an Ed25519-signed JWT that names
 * the user, their roles and the permissions those roles grant; services verify it
 * locally against the public key served at `/api/service-auth/keys`, so a token
 * check needs no round trip.
 *
 * The token is bound to the login session that minted it. Its `sid` claim is the
 * session reference sealed with AES-256-GCM under a key derived from the signing
 * key, opaque to services. `POST /internal/service-auth/v1/introspect` (service
 * credential required) opens it and answers whether that session still exists, so
 * a sign-out or a revoked login ends every token minted from it within the
 * services' introspection cache window, and returns the user's current
 * permissions (a role taken away takes effect at the next introspection).
 *
 * Services authenticate themselves to the control plane with a per-service
 * secret (`Authorization: Bearer <secret>` + `X-EviMed-Service: <id>`); the
 * control plane stores only SHA-256 digests of those secrets.
 *
 * @module serviceAccess
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
} from "node:crypto";

import { isPlatformAccount } from "./platformAccount.mjs";
import { HttpError } from "./security.mjs";

export const SERVICE_TOKEN_ISSUER = "evimed-control-plane";
export const SERVICE_TOKEN_AUDIENCE = "evimed-services";
export const SERVICE_TOKEN_DEFAULT_TTL_SECONDS = 900;
export const SERVICE_TOKEN_MIN_TTL_SECONDS = 60;
export const SERVICE_TOKEN_MAX_TTL_SECONDS = 3600;
/** Clock skew tolerated on `nbf` / `iat`, in seconds. */
export const SERVICE_TOKEN_SKEW_SECONDS = 60;
const MAX_TOKEN_LENGTH = 8192;
const SID_AAD = Buffer.from("evimed-service-token-sid-v1", "utf8");

/**
 * The services that take part, and what each lets a caller do. Closed on
 * purpose: a permission a policy file invents is refused at load time rather
 * than silently granting nothing.
 */
export const SERVICE_PERMISSIONS = Object.freeze({
  "peer-review": Object.freeze(["peer-review.submit", "peer-review.read", "peer-review.delete"]),
  bibliometric: Object.freeze(["bibliometric.run", "bibliometric.read"]),
  "mendelian-randomization": Object.freeze(["mendelian-randomization.run", "mendelian-randomization.read"]),
  "topic-selection": Object.freeze(["topic-selection.run", "topic-selection.read"]),
  "drug-safety": Object.freeze(["drug-safety.analyze", "drug-safety.read"]),
  "meta-analysis": Object.freeze(["meta-analysis.read", "meta-analysis.adjudicate"]),
});

/** Permissions that are not one service's: reading the audit trail, and acting on another user's jobs. */
export const PLATFORM_PERMISSIONS = Object.freeze([
  "audit.read.own",
  "audit.read.all",
  "jobs.read.any",
  "jobs.delete.any",
]);

/** Every service id that may hold a service credential or write audit events. */
export const SERVICE_IDS = Object.freeze(Object.keys(SERVICE_PERMISSIONS));

/** The whole permission vocabulary, in a stable order. */
export const PERMISSION_CATALOG = Object.freeze([
  ...Object.values(SERVICE_PERMISSIONS).flat(),
  ...PLATFORM_PERMISSIONS,
]);

const ROLE_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const USER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;

/** A canonical, positive EviMed sys_user BIGINT, kept as a decimal string. @param {unknown} value */
function validEvimedUserId(value) {
  return typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

/**
 * The policy a deployment gets when it writes none: every signed-in person is a
 * `researcher` and may use every service on their own work and read their own
 * audit trail; the deployment's operators (`OPEN_SCIENCE_OPERATOR_USERS`) are
 * `operator`s and may do everything, including other users' jobs and the whole
 * audit trail.
 */
export const DEFAULT_SERVICE_POLICY = Object.freeze({
  defaultRoles: Object.freeze(["researcher"]),
  roles: Object.freeze({
    researcher: Object.freeze([...Object.values(SERVICE_PERMISSIONS).flat(), "audit.read.own"]),
    operator: Object.freeze(["*"]),
  }),
  userRoles: Object.freeze({}),
});

/** @param {Buffer | string} value */
function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

/** @param {string} value */
function fromBase64url(value) {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error("not base64url");
  return Buffer.from(value, "base64url");
}

/** @param {unknown} reason */
function invalidToken(reason) {
  const error = new HttpError(401, "service_token_invalid", "The access token is invalid or expired.");
  /** @type {any} */ (error).reason = String(reason);
  return error;
}

/**
 * Validate a policy document (the JSON a deployment may supply in
 * `OPEN_SCIENCE_SERVICE_POLICY_FILE`) and return a frozen copy.
 * @param {unknown} input
 * @returns {{ defaultRoles: readonly string[], roles: Readonly<Record<string, readonly string[]>>, userRoles: Readonly<Record<string, readonly string[]>> }}
 */
export function parseServicePolicy(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("service policy must be an object");
  const value = /** @type {Record<string, any>} */ (input);
  const unknownKeys = Object.keys(value).filter((key) => !["defaultRoles", "roles", "userRoles"].includes(key));
  if (unknownKeys.length) throw new Error(`service policy has unknown keys: ${unknownKeys.join(", ")}`);
  const rolesInput = value.roles ?? DEFAULT_SERVICE_POLICY.roles;
  if (!rolesInput || typeof rolesInput !== "object" || Array.isArray(rolesInput)) throw new Error("service policy roles must be an object");
  /** @type {Record<string, readonly string[]>} */
  const roles = {};
  for (const [role, permissions] of Object.entries(rolesInput)) {
    if (!ROLE_PATTERN.test(role)) throw new Error(`service policy role name is invalid: ${role}`);
    if (!Array.isArray(permissions)) throw new Error(`service policy role ${role} must list permissions`);
    for (const permission of permissions) {
      if (permission !== "*" && !PERMISSION_CATALOG.includes(permission)) {
        throw new Error(`service policy role ${role} names an unknown permission: ${permission}`);
      }
    }
    roles[role] = Object.freeze([...new Set(permissions)]);
  }
  const defaultRoles = value.defaultRoles ?? DEFAULT_SERVICE_POLICY.defaultRoles;
  if (!Array.isArray(defaultRoles) || defaultRoles.some((role) => !Object.hasOwn(roles, role))) {
    throw new Error("service policy defaultRoles must name defined roles");
  }
  const userRolesInput = value.userRoles ?? {};
  if (!userRolesInput || typeof userRolesInput !== "object" || Array.isArray(userRolesInput)) {
    throw new Error("service policy userRoles must be an object");
  }
  /** @type {Record<string, readonly string[]>} */
  const userRoles = {};
  for (const [userId, assigned] of Object.entries(userRolesInput)) {
    if (!USER_ID_PATTERN.test(userId)) throw new Error(`service policy user id is invalid: ${userId}`);
    if (!Array.isArray(assigned) || assigned.some((role) => !Object.hasOwn(roles, role))) {
      throw new Error(`service policy userRoles.${userId} must name defined roles`);
    }
    userRoles[userId] = Object.freeze([...new Set(assigned)]);
  }
  return Object.freeze({ defaultRoles: Object.freeze([...new Set(defaultRoles)]), roles: Object.freeze(roles), userRoles: Object.freeze(userRoles) });
}

/**
 * The roles a user holds and the permissions those roles grant.
 * @param {ReturnType<typeof parseServicePolicy>} policy
 * @param {{ id: string }} user
 * @param {readonly string[]} [operatorUsers]
 * @returns {{ roles: string[], scope: string[] }}
 */
export function resolveServiceAccess(policy, user, operatorUsers = []) {
  const roles = new Set(policy.defaultRoles);
  for (const role of policy.userRoles[user.id] ?? []) roles.add(role);
  if (operatorUsers.includes(user.id) && Object.hasOwn(policy.roles, "operator")) roles.add("operator");
  const granted = new Set();
  for (const role of roles) {
    for (const permission of policy.roles[role] ?? []) {
      if (permission === "*") PERMISSION_CATALOG.forEach((item) => granted.add(item));
      else granted.add(permission);
    }
  }
  return { roles: [...roles].sort(), scope: PERMISSION_CATALOG.filter((permission) => granted.has(permission)) };
}

/**
 * Load the Ed25519 signing key (PEM, or base64 PKCS#8 DER) and derive what the
 * module needs from it: the public key, its key id, and the key that seals the
 * session reference inside each token.
 * @param {string} material
 */
export function loadServiceSigningKey(material) {
  const text = String(material ?? "").trim();
  if (!text) throw new Error("service token signing key is empty");
  const privateKey = text.includes("-----BEGIN")
    ? createPrivateKey({ key: text, format: "pem" })
    : createPrivateKey({ key: Buffer.from(text, "base64"), format: "der", type: "pkcs8" });
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("service token signing key must be Ed25519");
  // Node accepts a private KeyObject here even though some @types/node releases
  // omit that overload. Keep the key object in memory rather than re-encoding it.
  const publicKey = createPublicKey(/** @type {any} */ (privateKey));
  const jwk = /** @type {{ x: string }} */ (publicKey.export({ format: "jwk" }));
  const kid = createHash("sha256").update(jwk.x, "utf8").digest("base64url").slice(0, 16);
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  const sidKey = Buffer.from(hkdfSync("sha256", der, Buffer.from("evimed-service-token", "utf8"), Buffer.from("session-reference-v1", "utf8"), 32));
  return Object.freeze({ privateKey, publicKey, kid, x: jwk.x, sidKey });
}

/** @typedef {ReturnType<typeof loadServiceSigningKey>} ServiceSigningKey */

/** @param {ServiceSigningKey} key */
export function serviceKeySet(key) {
  return { keys: [{ kty: "OKP", crv: "Ed25519", x: key.x, kid: key.kid, use: "sig", alg: "EdDSA" }] };
}

/** @param {ServiceSigningKey} key @param {string} reference */
export function sealSessionReference(key, reference) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key.sidKey, iv);
  cipher.setAAD(SID_AAD);
  const body = Buffer.concat([cipher.update(reference, "utf8"), cipher.final()]);
  return base64url(Buffer.concat([iv, body, cipher.getAuthTag()]));
}

/** @param {ServiceSigningKey} key @param {unknown} sealed @returns {string | null} */
export function openSessionReference(key, sealed) {
  try {
    if (typeof sealed !== "string" || sealed.length > 512) return null;
    const bytes = fromBase64url(sealed);
    if (bytes.length < 12 + 16 + 1) return null;
    const decipher = createDecipheriv("aes-256-gcm", key.sidKey, bytes.subarray(0, 12));
    decipher.setAAD(SID_AAD);
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    return Buffer.concat([decipher.update(bytes.subarray(12, bytes.length - 16)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Sign a token. `claims` are written as given after the registered ones.
 * @param {ServiceSigningKey} key @param {Record<string, unknown>} claims
 */
export function signServiceToken(key, claims) {
  const header = base64url(JSON.stringify({ alg: "EdDSA", typ: "JWT", kid: key.kid }));
  const payload = base64url(JSON.stringify(claims));
  const signature = sign(null, Buffer.from(`${header}.${payload}`, "ascii"), key.privateKey);
  return `${header}.${payload}.${base64url(signature)}`;
}

/**
 * Verify a token's signature and registered claims. Throws a 401
 * `service_token_invalid` HttpError with a `reason` on any failure.
 * @param {ServiceSigningKey} key @param {unknown} token @param {{ now?: number }} [options]
 * @returns {Record<string, any>}
 */
export function verifyServiceToken(key, token, { now = Date.now() } = {}) {
  if (typeof token !== "string" || !token || token.length > MAX_TOKEN_LENGTH) throw invalidToken("malformed");
  const parts = token.split(".");
  if (parts.length !== 3) throw invalidToken("malformed");
  /** @type {any} */ let header;
  /** @type {any} */ let claims;
  try {
    header = JSON.parse(fromBase64url(parts[0]).toString("utf8"));
    claims = JSON.parse(fromBase64url(parts[1]).toString("utf8"));
  } catch {
    throw invalidToken("malformed");
  }
  if (!header || header.alg !== "EdDSA" || header.typ !== "JWT" || header.kid !== key.kid) throw invalidToken("header");
  let signature;
  try { signature = fromBase64url(parts[2]); } catch { throw invalidToken("malformed"); }
  if (signature.length !== 64 || !verify(null, Buffer.from(`${parts[0]}.${parts[1]}`, "ascii"), key.publicKey, signature)) {
    throw invalidToken("signature");
  }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) throw invalidToken("claims");
  const seconds = Math.floor(now / 1000);
  if (claims.iss !== SERVICE_TOKEN_ISSUER || claims.aud !== SERVICE_TOKEN_AUDIENCE) throw invalidToken("audience");
  if (!Number.isSafeInteger(claims.exp) || claims.exp <= seconds) throw invalidToken("expired");
  if (!Number.isSafeInteger(claims.iat) || claims.iat > seconds + SERVICE_TOKEN_SKEW_SECONDS) throw invalidToken("issued_in_future");
  if (Number.isSafeInteger(claims.nbf) && claims.nbf > seconds + SERVICE_TOKEN_SKEW_SECONDS) throw invalidToken("not_yet_valid");
  if (typeof claims.sub !== "string" || !claims.sub || typeof claims.jti !== "string" || typeof claims.scope !== "string") {
    throw invalidToken("claims");
  }
  if (Object.hasOwn(claims, "evimed_user_id") && !validEvimedUserId(claims.evimed_user_id)) throw invalidToken("claims");
  return claims;
}

/** @param {string} secret */
export function serviceSecretDigest(secret) {
  return `sha256:${createHash("sha256").update(String(secret), "utf8").digest("hex")}`;
}

/**
 * Parse the service-credential document: `{ "<service id>": "sha256:<hex>" }`.
 * Plain secrets are refused so the file can be read by whoever deploys it
 * without handing out the services' credentials.
 * @param {string} text
 * @returns {Readonly<Record<string, string>>}
 */
export function parseServiceClients(text) {
  const value = JSON.parse(String(text));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("service clients must be an object");
  /** @type {Record<string, string>} */
  const clients = {};
  for (const [service, digest] of Object.entries(value)) {
    if (!SERVICE_IDS.includes(service)) throw new Error(`unknown service id: ${service}`);
    if (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
      throw new Error(`service ${service} must be given as sha256:<64 hex digits>`);
    }
    clients[service] = digest;
  }
  return Object.freeze(clients);
}

/** @param {any} req @param {string} name */
function headerValue(req, name) {
  const value = req.headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

/** @param {any} req */
export function bearerToken(req) {
  const value = headerValue(req, "authorization");
  if (typeof value !== "string") return null;
  const match = /^Bearer\s+([^\s]+)\s*$/i.exec(value);
  return match ? match[1] : null;
}

/**
 * The service-access authority: issues and verifies tokens, resolves
 * permissions, authenticates service clients.
 */
export class ServiceAccess {
  /**
   * @param {{
   *   signingKey?: string, signingKeyError?: string | null,
   *   clients?: string, clientsError?: string | null,
   *   policy?: unknown, policyError?: string | null,
   *   ttlSeconds?: number, operatorUsers?: readonly string[],
   *   store: any, now?: () => number,
   * }} options
   */
  constructor({ signingKey = "", signingKeyError = null, clients = "", clientsError = null, policy = undefined, policyError = null,
    ttlSeconds = SERVICE_TOKEN_DEFAULT_TTL_SECONDS, operatorUsers = [], store, now = () => Date.now() }) {
    this.store = store;
    this.now = now;
    this.operatorUsers = Object.freeze([...operatorUsers]);
    this.ttlSeconds = Math.min(SERVICE_TOKEN_MAX_TTL_SECONDS, Math.max(SERVICE_TOKEN_MIN_TTL_SECONDS,
      Number.isSafeInteger(ttlSeconds) ? ttlSeconds : SERVICE_TOKEN_DEFAULT_TTL_SECONDS));
    /** @type {string[]} */
    this.problems = [];
    /** @type {ServiceSigningKey | null} */
    this.key = null;
    if (signingKeyError) this.problems.push(signingKeyError);
    else if (signingKey) {
      try { this.key = loadServiceSigningKey(signingKey); } catch { this.problems.push("service_token_signing_key_invalid"); }
    }
    /** @type {Readonly<Record<string, string>>} */
    this.clients = Object.freeze({});
    if (clientsError) this.problems.push(clientsError);
    else if (clients) {
      try { this.clients = parseServiceClients(clients); } catch { this.problems.push("service_clients_invalid"); }
    }
    this.policy = DEFAULT_SERVICE_POLICY;
    if (policyError) this.problems.push(policyError);
    else if (policy !== undefined) {
      try { this.policy = parseServicePolicy(policy); } catch { this.problems.push("service_policy_invalid"); }
    }
  }

  /** Whether tokens can be issued and verified at all. */
  get enabled() {
    return this.key !== null && this.problems.length === 0;
  }

  /** @returns {{ enabled: boolean, problems: string[], services: string[], ttlSeconds: number }} */
  status() {
    return { enabled: this.enabled, problems: [...this.problems], services: Object.keys(this.clients), ttlSeconds: this.ttlSeconds };
  }

  #requireEnabled() {
    if (!this.enabled || !this.key) {
      throw new HttpError(503, "service_auth_unconfigured", "Service access is not configured on this deployment.");
    }
    return this.key;
  }

  /** @param {{ id: string }} user */
  access(user) {
    return resolveServiceAccess(this.policy, user, this.operatorUsers);
  }

  keySet() {
    return serviceKeySet(this.#requireEnabled());
  }

  /**
   * Mint a token for a signed-in user.
   * @param {{ id: string, name?: string }} user
   * @param {{ sessionReference: string | null, requestedScope?: unknown, evimedUserId?: string | null }} options
   */
  issue(user, { sessionReference, requestedScope = undefined, evimedUserId = null }) {
    const key = this.#requireEnabled();
    if (evimedUserId !== null && !validEvimedUserId(evimedUserId)) {
      throw new HttpError(503, "service_evimed_identity_invalid", "The account identity could not be verified.");
    }
    const { roles, scope } = this.access(user);
    let granted = scope;
    if (requestedScope !== undefined) {
      if (!Array.isArray(requestedScope) || requestedScope.length > PERMISSION_CATALOG.length
        || requestedScope.some((item) => typeof item !== "string" || !PERMISSION_CATALOG.includes(item))) {
        throw new HttpError(400, "service_token_scope_invalid", "scope must list known permissions.");
      }
      const denied = requestedScope.filter((item) => !scope.includes(item));
      if (denied.length) throw new HttpError(403, "service_token_scope_denied", "The requested permissions are not granted to this account.");
      granted = PERMISSION_CATALOG.filter((item) => requestedScope.includes(item));
    }
    const issuedAt = Math.floor(this.now() / 1000);
    const expiresAt = issuedAt + this.ttlSeconds;
    const reference = sessionReference ? `s:${sessionReference}` : `u:${user.id}`;
    const jti = randomUUID();
    const token = signServiceToken(key, {
      iss: SERVICE_TOKEN_ISSUER,
      aud: SERVICE_TOKEN_AUDIENCE,
      sub: user.id,
      ...(evimedUserId === null ? {} : { evimed_user_id: evimedUserId }),
      sid: sealSessionReference(key, reference),
      roles,
      scope: granted.join(" "),
      iat: issuedAt,
      nbf: issuedAt,
      exp: expiresAt,
      jti,
    });
    return { token, tokenType: "Bearer", tokenId: jti, expiresAt: new Date(expiresAt * 1000).toISOString(), expiresIn: this.ttlSeconds, roles, scope: granted };
  }

  /**
   * Whether a token is still good: signature, expiry, and the login it was
   * minted from. Never throws for a bad token; answers `{ active: false }`.
   * @param {unknown} token
   */
  async introspect(token) {
    const key = this.#requireEnabled();
    /** @type {Record<string, any>} */
    let claims;
    try { claims = verifyServiceToken(key, token, { now: this.now() }); }
    catch { return { active: false }; }
    const reference = openSessionReference(key, claims.sid);
    if (!reference) return { active: false };
    let userId = null;
    if (reference.startsWith("s:")) userId = await this.store.sessionUserId(reference.slice(2));
    else if (reference.startsWith("u:")) userId = reference.slice(2);
    if (!userId || userId !== claims.sub) return { active: false };
    const user = await this.store.userById(userId);
    if (!user || isPlatformAccount(user)) return { active: false };
    // Invalidate tokens carrying an identity that has since changed or been removed.
    if (claims.evimed_user_id !== undefined) {
      const current = await this.store.evimedUserIdOf(userId);
      if (current !== claims.evimed_user_id) return { active: false };
    }
    const current = this.access(user);
    const issuedScope = String(claims.scope).split(" ").filter(Boolean);
    // A token never grows: its scope is what it was minted with, narrowed by what the user still holds.
    const scope = issuedScope.filter((permission) => current.scope.includes(permission));
    return { active: true, sub: userId, roles: current.roles, scope, exp: claims.exp, iat: claims.iat, jti: claims.jti };
  }

  /**
   * Authenticate a service calling the control plane. Returns its id.
   * @param {any} req
   */
  authenticateService(req) {
    const service = headerValue(req, "x-evimed-service");
    const secret = bearerToken(req);
    const refuse = () => new HttpError(401, "service_client_unauthorized", "A valid service credential is required.");
    if (typeof service !== "string" || !secret || !Object.hasOwn(this.clients, service)) throw refuse();
    const expected = Buffer.from(this.clients[service], "utf8");
    const actual = Buffer.from(serviceSecretDigest(secret), "utf8");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw refuse();
    return service;
  }
}
