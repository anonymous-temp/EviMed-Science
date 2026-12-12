/** The optional control-plane connection to the existing public evidence-card store. */
import { readEvidenceCardMysqlSecret, validateEvidenceCardMysqlConfig } from "./config.mjs";
import { createEvidenceMysqlCards } from "./evidenceMysqlCards.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/**
 * A missing supplier never prevents the rest of the frontier from starting. Credentials stay here; errors contain only fixed codes.
 * Supports either a 0600 JSON credentials file (`evidenceCardMysqlCredentialsFile`) or direct env fields (`evidenceCardMysqlHost/User/Password/Database`).
 * @param {{
 *   evidenceCardProvider?: string,
 *   evidenceCardMysqlCredentialsFile?: string,
 *   evidenceCardMysqlHost?: string,
 *   evidenceCardMysqlPort?: number | string,
 *   evidenceCardMysqlUser?: string,
 *   evidenceCardMysqlPassword?: string,
 *   evidenceCardMysqlDatabase?: string,
 * }} config
 * @param {{ poolFactory?: (options: import('mysql2/promise').PoolOptions) => import('mysql2/promise').Pool }} [options]
 */
export function createEvidenceMysqlProvider(config, { poolFactory } = {}) {
  if (config.evidenceCardProvider !== "external") return { adapter: null, error: null };
  let loaded;
  if (config.evidenceCardMysqlCredentialsFile) {
    loaded = readEvidenceCardMysqlSecret(config.evidenceCardMysqlCredentialsFile);
  } else if (config.evidenceCardMysqlHost || config.evidenceCardMysqlUser || config.evidenceCardMysqlPassword || config.evidenceCardMysqlDatabase) {
    loaded = validateEvidenceCardMysqlConfig({
      host: config.evidenceCardMysqlHost,
      port: config.evidenceCardMysqlPort,
      user: config.evidenceCardMysqlUser,
      password: config.evidenceCardMysqlPassword,
      database: config.evidenceCardMysqlDatabase,
    });
  } else {
    return { adapter: null, error: null };
  }
  if (!loaded.value) return { adapter: null, error: loaded.error };
  try {
    const factory = poolFactory ?? require("mysql2/promise").createPool;
    const pool = factory({ ...loaded.value, connectionLimit: 2, maxIdle: 2, idleTimeout: 30_000,
      waitForConnections: true, queueLimit: 20, connectTimeout: 5_000, enableKeepAlive: true,
      multipleStatements: false, supportBigNumbers: true, bigNumberStrings: true, dateStrings: true,
      charset: "utf8mb4" });
    return { adapter: createEvidenceMysqlCards({ pool }), error: null };
  } catch {
    return { adapter: null, error: "evidence_card_mysql_unavailable" };
  }
}
