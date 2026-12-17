import assert from "node:assert/strict";
import { mkdtemp, writeFile, chmod, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readEvidenceCardMysqlSecret } from "../src/config.mjs";
import { createEvidenceMysqlProvider } from "../src/evidenceMysqlProvider.mjs";

test("the optional supplier accepts only a protected connection file and whitelisted connection fields", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "evimed-card-connection-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const file = path.join(dir, "connection.json");
  const connection = { host: "db.example.test", port: 3306, user: "reader", password: "test-only", database: "evidence", multipleStatements: true };
  await writeFile(file, JSON.stringify(connection), { mode: 0o600 });
  assert.deepEqual(readEvidenceCardMysqlSecret(file).value, { host: connection.host, port: 3306, user: "reader", password: "test-only", database: "evidence" });
  const linked = path.join(dir, "linked"); await symlink(file, linked);
  assert.equal(readEvidenceCardMysqlSecret(linked).error, "evidence_card_mysql_file_symlink");
  await chmod(file, 0o644);
  assert.equal(readEvidenceCardMysqlSecret(file).error, "evidence_card_mysql_file_permissions");
  await chmod(file, 0o600);
  for (const value of ["{not json", JSON.stringify({ ...connection, port: 0 }), JSON.stringify({ ...connection, database: "evidence; DROP TABLE x" })]) {
    await writeFile(file, value);
    assert.deepEqual(readEvidenceCardMysqlSecret(file), { value: null, error: "evidence_card_mysql_file_invalid" });
  }
});

test("provider config is opt-in and the driver gets bounded non-multiple-statement options", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "evimed-card-provider-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const file = path.join(dir, "connection.json");
  await writeFile(file, JSON.stringify({ host: "db.example.test", user: "reader", password: "test-only", database: "evidence" }), { mode: 0o600 });
  let asked = null, ended = false;
  const poolFactory = options => { asked = options; return { end: async () => { ended = true; }, getConnection: async () => { throw new Error("not used at startup"); } }; };
  assert.deepEqual(await createEvidenceMysqlProvider({ evidenceCardProvider: "none", evidenceCardMysqlCredentialsFile: file }, { poolFactory }), { adapter: null, error: null });
  assert.equal(asked, null);
  const provider = await createEvidenceMysqlProvider({ evidenceCardProvider: "external", evidenceCardMysqlCredentialsFile: file }, { poolFactory });
  assert.ok(provider.adapter);
  assert.equal(provider.error, null);
  assert.equal(asked.multipleStatements, false);
  assert.equal(asked.connectionLimit, 2);
  assert.equal(asked.bigNumberStrings, true);
  assert.equal(asked.connectTimeout, 5000);
  await provider.adapter.close(); assert.equal(ended, true);
  const failed = await createEvidenceMysqlProvider({ evidenceCardProvider: "external", evidenceCardMysqlCredentialsFile: file }, { poolFactory() { throw new Error("sensitive upstream detail"); } });
  assert.deepEqual(failed, { adapter: null, error: "evidence_card_mysql_unavailable" });
});

test("provider also accepts direct env/config fields when no credentials file is given", async () => {
  let asked = null;
  const poolFactory = options => { asked = options; return { end: async () => {}, getConnection: async () => { throw new Error("not used"); } }; };
  const ok = createEvidenceMysqlProvider({
    evidenceCardProvider: "external",
    evidenceCardMysqlHost: "192.168.20.251",
    evidenceCardMysqlPort: 3306,
    evidenceCardMysqlUser: "reader",
    evidenceCardMysqlPassword: "test-only",
    evidenceCardMysqlDatabase: "sentum_evimed_v4",
  }, { poolFactory });
  assert.ok(ok.adapter);
  assert.equal(ok.error, null);
  assert.equal(asked.host, "192.168.20.251");
  assert.equal(asked.database, "sentum_evimed_v4");
  assert.equal(asked.multipleStatements, false);

  const bad = createEvidenceMysqlProvider({
    evidenceCardProvider: "external",
    evidenceCardMysqlHost: "192.168.20.251",
    evidenceCardMysqlUser: "reader",
    evidenceCardMysqlPassword: "test-only",
    evidenceCardMysqlDatabase: "bad; DROP TABLE x",
  }, { poolFactory });
  assert.equal(bad.adapter, null);
  assert.equal(bad.error, "evidence_card_mysql_config_invalid");
});
