// B2-4 (2026-12-11): adaptive capacity replaces only the global count by the host's headroom; the researcher's ceiling and the
// background share hold in both modes, and fixed mode decides exactly as it did before.
import assert from "node:assert/strict";
import test from "node:test";
import { backgroundRuntimeLimit } from "../src/internalProjects.mjs";
import { decideRuntimeAdmission } from "../src/runtimeControllerAdmission.mjs";

/** A small deterministic PRNG (mulberry32): a failing case is replayed from its seed. @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const isBackground = (/** @type {string} */ _user, /** @type {string} */ projectId) => projectId.startsWith("bg-");
const USERS = ["alice", "bob", "carol"];

/** The admission as the controller decided it before B2-4 (fixed mode only), copied from `reserveRuntimeCapacity`. */
function previousFixedDecision({ limits, owners, project }) {
  const background = isBackground(project.userId, project.id);
  const userCount = background ? 0 : owners.filter((owner) => owner.userId === project.userId && !isBackground(owner.userId, owner.projectId)).length;
  if (userCount >= limits.maxPerUser) return "runtime_limit_exceeded";
  if (owners.length >= limits.maxGlobal) return "runtime_capacity_full";
  if (background) {
    const held = owners.filter((owner) => isBackground(owner.userId, owner.projectId)).length;
    const maxBackground = backgroundRuntimeLimit(limits.maxGlobal, limits.maxPerUser);
    if (maxBackground != null && held >= maxBackground) return "runtime_capacity_full";
  }
  return null;
}

function scenario(/** @type {() => number} */ next) {
  const maxPerUser = 1 + Math.floor(next() * 4);
  const owners = Array.from({ length: Math.floor(next() * 12) }, () => ({ userId: USERS[Math.floor(next() * 3)], projectId: `${next() < 0.3 ? "bg-" : "p"}${Math.floor(next() * 50)}` }));
  const project = { userId: USERS[Math.floor(next() * 3)], id: `${next() < 0.3 ? "bg-" : "p"}${100 + Math.floor(next() * 50)}` };
  return { maxPerUser, owners, project };
}

test("B2-4 pinned: in adaptive mode one account holding its ceiling is refused, whatever the host's headroom", () => {
  const owners = [{ userId: "alice", projectId: "p1" }, { userId: "alice", projectId: "p2" }];
  const refusal = decideRuntimeAdmission({ limits: { maxGlobal: null, maxPerUser: 2 }, owners, project: { userId: "alice", id: "p3" }, isBackground, headroomStarts: 50 });
  assert.equal(refusal?.code, "runtime_limit_exceeded");
  assert.equal(decideRuntimeAdmission({ limits: { maxGlobal: null, maxPerUser: 2 }, owners, project: { userId: "bob", id: "p3" }, isBackground, headroomStarts: 50 }), null);
});

test("B2-4 property: fixed mode decides exactly as before the change", () => {
  for (let seed = 1; seed <= 400; seed += 1) {
    const next = prng(seed);
    const { maxPerUser, owners, project } = scenario(next);
    const maxGlobal = maxPerUser + Math.floor(next() * 8);
    const limits = { maxGlobal, maxPerUser };
    assert.equal(decideRuntimeAdmission({ limits, owners, project, isBackground })?.code ?? null, previousFixedDecision({ limits, owners, project }), `seed ${seed}`);
  }
});

test("B2-4 property: adaptive mode keeps the per-user ceiling and the background share, and has no global count of its own", () => {
  for (let seed = 1; seed <= 400; seed += 1) {
    const next = prng(seed);
    const { maxPerUser, owners, project } = scenario(next);
    const headroomStarts = Math.floor(next() * 10);
    const refusal = decideRuntimeAdmission({ limits: { maxGlobal: null, maxPerUser }, owners, project, isBackground, headroomStarts });
    const background = isBackground(project.userId, project.id);
    const own = owners.filter((owner) => owner.userId === project.userId && !isBackground(owner.userId, owner.projectId)).length;
    if (!background && own >= maxPerUser) {
      assert.equal(refusal?.code, "runtime_limit_exceeded", `seed ${seed}: the researcher's ceiling`);
    } else if (!background) {
      assert.equal(refusal, null, `seed ${seed}: a researcher under their ceiling is admitted (the host reservation is the global gate)`);
    } else {
      const held = owners.filter((owner) => isBackground(owner.userId, owner.projectId)).length;
      const share = backgroundRuntimeLimit(owners.length + headroomStarts, maxPerUser);
      assert.equal(refusal !== null, share !== null && held >= share, `seed ${seed}: the background share is taken of the runtimes there are plus the headroom (none when there is no room at all)`);
      if (refusal) assert.equal(refusal.code, "runtime_capacity_full");
    }
  }
});
