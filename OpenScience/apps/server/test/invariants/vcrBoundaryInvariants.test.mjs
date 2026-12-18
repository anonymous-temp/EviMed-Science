// VCR boundary and seal invariants (Wave 2 — E7-O5, E7-B2, L10).
// Every property here was first run as a failing witness against the unfixed code, then verified green after the fix.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import fc from "fast-check";

import { assertDataPlaneRoot, VcrDataPlane, VCR_DATA_PLANE_CODES } from "../../src/vcrDataPlane.mjs";
import { createVcrSeal } from "../../src/vcrSeal.mjs";
import { dockerRuntimeMount, dockerWorkspaceMount } from "../../src/dockerMounts.mjs";
import { capsuleMethodsHostDir } from "../../src/runtimeManager.mjs";
import { patientMatchingGenerationRoot } from "../../src/patientMatchingLifecycleArtifacts.mjs";
import { extensionGenerationRoot } from "../../src/extensionGenerationService.mjs";
import { personalGenerationRoot } from "../../src/personalSkillGenerationService.mjs";

const STUDY_ID = "std_11111111-1111-4111-8111-111111111111";
const SNAPSHOT_ID = "snp_22222222-2222-4222-8222-222222222222";

/** Minimal in-memory study store for driving `VcrDataPlane.resolveSnapshotInputs` across generated field maps & grants. */
function makeDataPlaneFixture({ root, tableFile, entries, tableColumns, allowedFields, recordAccess }) {
  const study = {
    id: STUDY_ID,
    userId: "usr_inv",
    intendedUse: "exploratory",
    outcomeSeal: {},
  };
  const snapshot = {
    id: SNAPSHOT_ID,
    studyId: STUDY_ID,
    sealedFields: [],
    sealedUntil: null,
    valueSource: "observed",
    fileHashes: [],
    profile: { tables: [] },
    notes: null,
  };
  const table = {
    id: "tbl_1",
    studyId: STUDY_ID,
    snapshotId: SNAPSHOT_ID,
    shape: "subject",
    location: tableFile,
    sha256: "a".repeat(64),
    valueSource: "observed",
    outcomeBearing: entries.some((entry) => entry.outcome === true),
    columns: ["USUBJID", ...tableColumns.map((col) => col.name)],
    derivedFrom: { columns: tableColumns },
  };
  const store = {
    async studyForAccess(id) { return id === STUDY_ID ? study : null; },
    async getSnapshot(id) { return id === SNAPSHOT_ID ? snapshot : null; },
    async listFieldMaps() { return entries; },
    async listAnalysisTables() { return [table]; },
  };
  const access = {
    async require({ fields = [] }) {
      const allowed = fields.filter((field) => allowedFields.has(field));
      const denied = fields.filter((field) => !allowedFields.has(field)).map((field) => ({ field, code: "vcr_field_not_granted" }));
      return { grantId: "grt_1", fields: { allowed, denied } };
    },
  };
  const seal = {
    async recordOutcomeAccess(payload) { recordAccess.push(payload); },
  };
  return new VcrDataPlane({ store, access, seal, config: { vcrDataPlaneDir: root } });
}

test("E7-O5 every exposed outcome column — including partial subject-table views — records outcomeFirstReadAt before inputs return (fast-check)", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "evimed-inv-o5-"));
  try {
    const relTable = `studies/${STUDY_ID}/tables/${SNAPSHOT_ID}/subject.csv`;
    const absTable = path.join(root, relTable);
    await mkdir(path.dirname(absTable), { recursive: true });
    await writeFile(absTable, "USUBJID,AGE,SEX,OUTCOME_A,OUTCOME_B\nS1,55,F,1,0\nS2,62,M,0,1\n", "utf8");

    const allCols = [
      { source: "AGE", name: "AGE", outcome: false, role: "covariate" },
      { source: "SEX", name: "SEX", outcome: false, role: "covariate" },
      { source: "OUTCOME_A", name: "OUTCOME_A", outcome: true, role: "outcome_event" },
      { source: "OUTCOME_B", name: "OUTCOME_B", outcome: true, role: "measurement" },
    ];
    const entries = allCols.map((col, idx) => ({
      id: `fm_${idx}`,
      snapshotId: SNAPSHOT_ID,
      tableName: "cohort.csv",
      columnName: col.source,
      role: col.role,
      outcome: col.outcome,
      unit: null,
      identifier: false,
    }));
    const tableColumns = allCols.map((col) => ({ source: col.source, name: col.name }));

    let partialOutcomeCases = 0;
    let totalCases = 0;
    await fc.assert(fc.asyncProperty(
      fc.subarray(allCols.map((col) => col.source), { minLength: 1 }),
      async (grantedList) => {
        totalCases += 1;
        const allowedFields = new Set(grantedList);
        const expectedOutcomeRead = allCols
          .filter((col) => col.outcome && allowedFields.has(col.source))
          .map((col) => col.source)
          .sort();
        const isPartial = allowedFields.size < allCols.length;
        if (isPartial && expectedOutcomeRead.length > 0) partialOutcomeCases += 1;

        const recorded = [];
        const plane = makeDataPlaneFixture({ root, tableFile: relTable, entries, tableColumns, allowedFields, recordAccess: recorded });
        const resolved = await plane.resolveSnapshotInputs({
          studyId: STUDY_ID,
          snapshotId: SNAPSHOT_ID,
          principal: "usr_inv",
          include: ["subject"],
        });

        assert.equal(resolved.inputs.length, 1);
        assert.deepEqual(resolved.outcomeFieldsRead, expectedOutcomeRead,
          `granted=${JSON.stringify(grantedList)} partial=${isPartial} must record exposed outcomes`);
        if (expectedOutcomeRead.length > 0) {
          assert.equal(recorded.length, 1, `seal.recordOutcomeAccess must fire before return (granted=${JSON.stringify(grantedList)})`);
          assert.deepEqual(recorded[0].fields, expectedOutcomeRead);
        } else {
          assert.equal(recorded.length, 0, "non-outcome grants must not mark outcomeFirstReadAt");
        }
      },
    ), { numRuns: 40 });
    assert.ok(totalCases >= 40 && partialOutcomeCases >= 5, `exercised ${partialOutcomeCases} partial outcome cases`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("E7-O5 concurrent outcome reads are linearizable to the chronologically earliest timestamp regardless of commit order (fast-check)", async () => {
  let cases = 0;
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 }),
    fc.integer({ min: 1, max: 600_000 }),
    async (t1Ms, deltaMs) => {
      cases += 1;
      const t1 = new Date(t1Ms).toISOString();
      const t2 = new Date(t1Ms + deltaMs).toISOString();
      // Simulate B (t2) reading and committing BEFORE A (t1 < t2) reaches mutateSeal's transaction.
      let storedSeal = {};
      let releaseA;
      const aPaused = new Promise((resolve) => { releaseA = resolve; });
      const clock = [new Date(t1), new Date(t2)];
      let txCall = 0;
      const sealApi = createVcrSeal({
        store: {
          schema: "evimed_vcr",
          async audit() {},
          async transaction(work) {
            const currentCall = ++txCall;
            if (currentCall === 1) await aPaused;
            const client = {
              async query(sql, params) {
                if (sql.includes("SELECT id, user_id")) {
                  return { rows: [{ id: STUDY_ID, user_id: "u1", intended_use: "specified_analysis", outcome_seal: structuredClone(storedSeal) }] };
                }
                if (sql.includes("UPDATE ")) {
                  storedSeal = JSON.parse(params[1]);
                  return { rowCount: 1, rows: [] };
                }
                return { rows: [] };
              },
            };
            return work(client);
          },
        },
        now: () => clock.shift() ?? new Date(t2),
      });

      const readA = sealApi.recordOutcomeAccess({ studyId: STUDY_ID, fields: ["OS_EVENT"], actor: "u1", reason: "job A" });
      const readB = sealApi.recordOutcomeAccess({ studyId: STUDY_ID, fields: ["PFS_EVENT"], actor: "u1", reason: "job B" });
      await readB;
      releaseA();
      const finalState = await readA;

      assert.equal(finalState?.outcomeFirstReadAt, t1, `earlier read ${t1} must win over later-timestamp commit ${t2}`);
      assert.deepEqual(finalState?.outcomeFieldsRead, ["OS_EVENT", "PFS_EVENT"]);
    },
  ), { numRuns: 50 });
  assert.equal(cases, 50);
});

test("E7-B2 VCR data plane root is strictly disjoint from every runtime mount source across generated projects and configs (fast-check)", () => {
  const hex64 = "a".repeat(64);
  const ref = { ownerHash: hex64, projectHash: hex64, generationHash: hex64 };
  const extractMountSrc = (mountSpec) => {
    const match = /(?:^|,)src=([^,]+)/.exec(mountSpec);
    return match ? path.resolve(match[1]) : null;
  };
  const pathsOverlap = (a, b) => a === b || a.startsWith(`${b}${path.sep}`) || b.startsWith(`${a}${path.sep}`);

  // Concrete counterexamples that the old segment-only blacklist accepted:
  for (const dangerous of [
    "/srv/data/users/u1/projects/p1/runtime/container-runtime/vcr",
    "/srv/data/.runtime-sockets/abc/vcr",
    "/srv/data/users/u1/projects/p1/runtime/capsule-methods/vcr",
  ]) {
    assert.throws(() => assertDataPlaneRoot(dangerous), (error) => error.code === VCR_DATA_PLANE_CODES.locationRuntimeReadable,
      `dangerous runtime-mounted path ${dangerous} must be refused even without dataDir`);
  }

  let checked = 0;
  fc.assert(fc.property(
    fc.stringMatching(/^[a-z0-9_-]{2,12}$/),
    fc.stringMatching(/^[a-z0-9_-]{2,12}$/),
    fc.stringMatching(/^[a-z0-9_-]{2,12}$/),
    (dataSub, userId, projectId) => {
      checked += 1;
      const dataDir = path.resolve("/srv/evimed", dataSub);
      const projectRoot = path.join(dataDir, "users", userId, "projects", projectId);
      const project = {
        userId,
        id: projectId,
        rootDir: projectRoot,
        workspaceDir: path.join(projectRoot, "workspace"),
        runtimeDir: path.join(projectRoot, "runtime"),
      };
      const config = { dataDir, runtimeDataVolume: "" };
      const mountSpecs = [
        dockerWorkspaceMount(config, project),
        dockerRuntimeMount(config, path.join(project.runtimeDir, "container-runtime")),
        dockerRuntimeMount(config, capsuleMethodsHostDir(project), "/opt/evimed/capsule-methods"),
        dockerRuntimeMount(config, path.join(patientMatchingGenerationRoot(config, ref), "selected"), "/opt/evimed/patient-matching"),
        dockerRuntimeMount(config, path.join(extensionGenerationRoot(config, ref), "selected"), "/opt/evimed/extensions"),
        dockerRuntimeMount(config, path.join(personalGenerationRoot(config, ref), "skills"), "/opt/evimed/personal-skills"),
        dockerRuntimeMount(config, path.join(dataDir, ".openscience", "search-topics"), "/opt/evimed/search-topics"),
        dockerRuntimeMount(config, path.join(dataDir, ".runtime-sockets", "sock123"), "/runtime-control"),
      ];
      const mountRoots = mountSpecs.map(extractMountSrc).filter(Boolean);
      assert.equal(mountRoots.length, mountSpecs.length);

      // Every runtime mount source (and dataDir itself) MUST be refused when checked with `{ dataDir }`.
      for (const mountSrc of [...mountRoots, dataDir, path.join(dataDir, "users", userId, "vcr")]) {
        assert.throws(() => assertDataPlaneRoot(mountSrc, { dataDir }),
          (error) => error.code === VCR_DATA_PLANE_CODES.locationRuntimeReadable,
          `mount root ${mountSrc} must be rejected against dataDir ${dataDir}`);
      }

      // A disjoint sibling data plane MUST be accepted and proven disjoint from every runtime mount.
      const safePlane = path.resolve("/srv/vcr-plane", dataSub);
      const accepted = assertDataPlaneRoot(safePlane, { dataDir });
      assert.equal(accepted, safePlane);
      for (const mountSrc of mountRoots) {
        assert.equal(pathsOverlap(accepted, /** @type {string} */ (mountSrc)), false,
          `accepted plane ${accepted} overlapped mount ${mountSrc}`);
      }
    },
  ), { numRuns: 50 });
  assert.equal(checked, 50);
});
