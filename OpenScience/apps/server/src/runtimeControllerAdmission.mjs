import { backgroundRuntimeLimit } from "./internalProjects.mjs";

/**
 * Whether the controller admits one more runtime start, as a pure decision over the runtimes it can see (B2-4).
 *
 * The same three counts in both capacity modes, in this order: the researcher's own ceiling, the global ceiling, the background
 * share. Fixed mode has a global count (`limits.maxGlobal`); adaptive mode has none — the host's headroom, reserved before this is
 * asked, replaces it — and the background share is then taken of the runtimes there are plus the starts the host still has room for.
 *
 * @param {{ limits: { maxGlobal: number | null, maxPerUser: number },
 *   owners: Array<{ userId: string, projectId: string }>,
 *   project: { userId: string, id: string },
 *   isBackground: (userId: string, projectId: string) => boolean,
 *   headroomStarts?: number }} input
 * @returns {null | { code: "runtime_limit_exceeded" | "runtime_capacity_full", message: string, retryAfterSeconds: number }} null when admitted
 */
export function decideRuntimeAdmission({ limits, owners, project, isBackground, headroomStarts = 0 }) {
  const background = isBackground(project.userId, project.id);
  // The researcher's own ceiling first, as the control plane asks it (`RuntimeManager.enforceRuntimeCapacity`): a start held by it
  // must not be told to wait for a slot it could not take once one was free.
  //
  // The platform's own background projects (learning, document understanding, the paired evaluation) never take one of a
  // researcher's slots — the control plane has not counted them since 2026-09-21, and this count disagreeing refused every upload's
  // understanding run for an account whose learning and evaluation were running (reproduced live). The global ceiling below still
  // counts every container.
  const userCount = background ? 0 : owners.filter((owner) => owner.userId === project.userId && !isBackground(owner.userId, owner.projectId)).length;
  if (userCount >= limits.maxPerUser) {
    return { code: "runtime_limit_exceeded", message: `Too many running runtimes for this user; limit is ${limits.maxPerUser}.`, retryAfterSeconds: 5 };
  }
  if (limits.maxGlobal !== null && owners.length >= limits.maxGlobal) {
    // Every slot of the host is taken: a place in line for the caller (`RUNTIME_ROOM_WAIT_CODES`), unlike the researcher's own ceiling above.
    return { code: "runtime_capacity_full", message: `Every runtime slot of the server is taken; limit is ${limits.maxGlobal}.`, retryAfterSeconds: 5 };
  }
  // Background work holds at most its share of the deployment, the same number the control plane computes (`backgroundRuntimeLimit`).
  if (background) {
    const held = owners.filter((owner) => isBackground(owner.userId, owner.projectId)).length;
    const maxBackground = backgroundRuntimeLimit(limits.maxGlobal ?? owners.length + Math.max(0, headroomStarts), limits.maxPerUser);
    if (maxBackground != null && held >= maxBackground) {
      return { code: "runtime_capacity_full", message: `Background work is holding its share of runtimes (${maxBackground}); it waits so researchers keep theirs.`, retryAfterSeconds: 60 };
    }
  }
  return null;
}
