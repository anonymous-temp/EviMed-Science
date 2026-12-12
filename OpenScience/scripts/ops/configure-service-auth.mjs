#!/usr/bin/env node
/**
 * `pnpm configure:service-auth`: the files unified service access reads
 * (apps/server/src/serviceAccess.mjs).
 *
 * Writes, once, into OPEN_SCIENCE_SERVICE_AUTH_SECRETS_DIR
 * (deploy/web/secrets/service-auth by default), every file mode 0600:
 *
 * - `service-token-signing-key.pem`  the control plane's Ed25519 signing key
 *   (OPEN_SCIENCE_SERVICE_TOKEN_SIGNING_KEY_FILE);
 * - `service-token-public-key.pem`   its public half, for services that verify
 *   from a file instead of fetching /api/service-auth/keys
 *   (EVIMED_AUTH_PUBLIC_KEY_FILE);
 * - `credential-<service>.txt`       each service's own secret
 *   (EVIMED_SERVICE_SECRET_FILE in that service);
 * - `service-clients.json`           the digests of those secrets
 *   (OPEN_SCIENCE_SERVICE_CLIENTS_FILE). The control plane never holds a
 *   service's secret, only its digest.
 *
 * Existing files are kept. `--rotate-key` replaces the signing key (every token
 * issued before stops verifying: clients fetch a new one), `--rotate <service>`
 * replaces one service's secret. `--check` changes nothing and fails when a file
 * is missing, not private, or does not match the others.
 */
import { createHash, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVICES = ["peer-review", "bibliometric", "mendelian-randomization", "topic-selection", "drug-safety", "meta-analysis"];
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const rotateKey = args.includes("--rotate-key");
const rotateIndex = args.indexOf("--rotate");
const rotateService = rotateIndex >= 0 ? args[rotateIndex + 1] : null;
if (rotateService !== null && !SERVICES.includes(rotateService)) {
  console.error(`--rotate takes one of: ${SERVICES.join(", ")}`);
  process.exit(2);
}
const dir = path.resolve(process.env.OPEN_SCIENCE_SERVICE_AUTH_SECRETS_DIR ?? path.join(repoRoot, "deploy/web/secrets/service-auth"));
const file = (/** @type {string} */ name) => path.join(dir, name);
const digest = (/** @type {string} */ secret) => `sha256:${createHash("sha256").update(secret, "utf8").digest("hex")}`;

/** @param {string} target */
function assertPrivate(target) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${target} must be a regular file`);
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) throw new Error(`${target} must be readable by its owner only (chmod 600)`);
}

/** @param {string} target @param {string} content */
function writePrivate(target, content) {
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
  fs.renameSync(temporary, target);
}

function check() {
  const problems = [];
  const required = ["service-token-signing-key.pem", "service-token-public-key.pem", "service-clients.json", ...SERVICES.map((s) => `credential-${s}.txt`)];
  for (const name of required) {
    try { assertPrivate(file(name)); } catch (error) { problems.push(String(/** @type {Error} */ (error).message)); }
  }
  if (!problems.length) {
    const key = fs.readFileSync(file("service-token-signing-key.pem"), "utf8");
    const publicPem = createPublicKey(key).export({ format: "pem", type: "spki" }).toString();
    if (publicPem.trim() !== fs.readFileSync(file("service-token-public-key.pem"), "utf8").trim()) problems.push("the public key does not belong to the signing key");
    const clients = JSON.parse(fs.readFileSync(file("service-clients.json"), "utf8"));
    for (const service of SERVICES) {
      const secret = fs.readFileSync(file(`credential-${service}.txt`), "utf8").trim();
      if (clients[service] !== digest(secret)) problems.push(`service-clients.json does not match credential-${service}.txt`);
    }
  }
  return problems;
}

if (checkOnly) {
  const problems = check();
  if (problems.length) {
    for (const problem of problems) console.error(`service auth: ${problem}`);
    process.exit(1);
  }
  console.log(`service auth files ok in ${dir}`);
  process.exit(0);
}

fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const keyFile = file("service-token-signing-key.pem");
if (rotateKey || !fs.existsSync(keyFile)) {
  const { privateKey } = generateKeyPairSync("ed25519");
  writePrivate(keyFile, privateKey.export({ format: "pem", type: "pkcs8" }).toString());
  console.log(`${rotateKey ? "rotated" : "wrote"} ${keyFile}`);
}
writePrivate(file("service-token-public-key.pem"), createPublicKey(fs.readFileSync(keyFile, "utf8")).export({ format: "pem", type: "spki" }).toString());

/** @type {Record<string, string>} */
const clients = {};
for (const service of SERVICES) {
  const credential = file(`credential-${service}.txt`);
  if (rotateService === service || !fs.existsSync(credential)) {
    writePrivate(credential, `${randomBytes(32).toString("base64url")}\n`);
    console.log(`${rotateService === service ? "rotated" : "wrote"} ${credential}`);
  }
  clients[service] = digest(fs.readFileSync(credential, "utf8").trim());
}
writePrivate(file("service-clients.json"), `${JSON.stringify(clients, null, 2)}\n`);

const problems = check();
if (problems.length) {
  for (const problem of problems) console.error(`service auth: ${problem}`);
  process.exit(1);
}
console.log(`
Control plane (deploy/web/.env):
  OPEN_SCIENCE_SERVICE_TOKEN_SIGNING_KEY_HOST_FILE=${keyFile}
  OPEN_SCIENCE_SERVICE_CLIENTS_HOST_FILE=${file("service-clients.json")}
Each service:
  EVIMED_SERVICE_ID=<service id>
  EVIMED_SERVICE_SECRET_FILE=${file("credential-<service id>.txt")}
  EVIMED_AUTH_PUBLIC_KEY_FILE=${file("service-token-public-key.pem")}   (or EVIMED_AUTH_JWKS_URL)
  EVIMED_AUTH_INTROSPECT_URL=http://open-science-web:8787/internal/service-auth/v1/introspect
  EVIMED_AUDIT_URL=http://open-science-web:8787/internal/service-audit/v1/events`);
