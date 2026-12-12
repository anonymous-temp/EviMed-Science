// E2 D4 (2026-12-11): external backup mode was green on two configuration acknowledgements. Where the data is in PostgreSQL,
// readiness now asks for the evidence — the host receipt of the last successful backup and restore drill, age-checked — and an
// external deployment without one is red by name. The flags stay as what they are (a declaration of where backups go).
import assert from "node:assert/strict";
import test from "node:test";

import { readinessBackup } from "../src/server.mjs";

const external = { production: true, backupMode: "external", backupExternalAck: true, restoreDrillAck: true };

test("E2-D4 external backup mode: two acknowledgements are not evidence; no receipt of a recent backup and drill is red", async () => {
  await assert.rejects(readinessBackup({ ...external, stateStore: "postgres", postgresBackupStateFile: "" }, null),
    (error) => /** @type {any} */ (error).code === "backup_external_unverified");
  // A receipt that is configured is verified for age (postgres_backup_stale and friends), never waved through on the flags.
  await assert.rejects(readinessBackup({ ...external, stateStore: "postgres", postgresBackupStateFile: "/nonexistent-evimed-receipt/state.json" }, null),
    (error) => String(/** @type {any} */ (error).code).startsWith("postgres_backup_"));
  // With no PostgreSQL state there is no receipt to read, and the declaration is all there is, as before.
  const answer = await readinessBackup({ ...external, stateStore: "file" }, null);
  assert.equal(answer.external, true);
  // The flags themselves are still required.
  await assert.rejects(readinessBackup({ ...external, backupExternalAck: false, stateStore: "postgres" }, null),
    (error) => /** @type {any} */ (error).code === "backup_external_unconfirmed");
});
