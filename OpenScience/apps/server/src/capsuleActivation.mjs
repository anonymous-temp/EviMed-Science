/**
 * The account's list of capsules in force, as pure functions over its items — the one place that decides what goes in, what is
 * refused and which items every reader looks through.
 *
 * The rule (owner decisions of 2026-10-24, CLAUDE.md "the memory capsule"): the capsules in force are one list of at most eight, the
 * person's own capsule always has a place in it, and putting one's own capsule in force no longer clears the packs. The two meet
 * only when an account enabled eight packs before its own capsule existed: the own capsule is then added beside the eight and no
 * pack is dropped (2026-12-11, E7 C-21: `[own, …8 packs].slice(0, 8)` silently took the oldest pack out of force). Such a list holds
 * nine until the person turns a pack off; enabling another pack is refused while the list is at or past eight, as it always was.
 * So what holds by construction is: at most eight packs; at most eight in all except for that one own capsule; and no pack leaves
 * the list except by the person turning it off.
 *
 * @module capsuleActivation
 */

/** How many capsules are in force together, and how many packs at most. */
export const ACTIVE_CAPSULE_LIMIT = 8;

/** @typedef {{ capsuleId: string, mode: string, [key: string]: any }} ActivationItem */

/**
 * Each capsule once, first occurrence kept.
 * @template {{ capsuleId: string }} T @param {readonly T[]} items @returns {T[]}
 */
export function uniqueActivation(items) {
  const seen = new Set();
  return items.filter((item) => {
    const id = String(item?.capsuleId ?? "");
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * What every reader of the list looks through: the person's own capsule(s), then the first eight packs. A reader that took
 * `items.slice(0, 8)` would drop the last pack of a list the own capsule made nine long.
 * @template {{ capsuleId: string, mode: string }} T @param {readonly T[]} items @returns {T[]}
 */
export function inForceWindow(items) {
  const unique = uniqueActivation(items);
  return [...unique.filter((item) => item.mode === "own"), ...unique.filter((item) => item.mode !== "own").slice(0, ACTIVE_CAPSULE_LIMIT)];
}

/**
 * The list with `ownId` in force as the person's own capsule, first. Any other item of mode own is left out (only one capsule is
 * the person's); every pack stays, in its order.
 * @param {readonly ActivationItem[]} items @param {string} ownId @returns {ActivationItem[]}
 */
export function activationWithOwn(items, ownId) {
  return [{ capsuleId: ownId, mode: "own" }, ...uniqueActivation(items).filter((item) => item.capsuleId !== ownId && item.mode !== "own")];
}

/**
 * The list with a received pack put in force: after the own capsule, ahead of the packs enabled before it. `null` when it would not
 * fit — a list that grows past eight. A pack already in the list moves to the front of the packs, which never makes it longer.
 * The person's own capsule is never a pack: asked to put it in force as one, the list is answered as it is (R8). Before, its `own`
 * item became a `guest` — the person's own profile read as somebody else's — and beside eight packs the list held nine of them,
 * which the database's bound refuses (`capsule_activation_packs_at_most_eight`) as a server error.
 * @param {readonly ActivationItem[]} items @param {string} capsuleId @returns {ActivationItem[] | null}
 */
export function activationWithPack(items, capsuleId) {
  const current = uniqueActivation(items);
  if (current.some((item) => item.capsuleId === capsuleId && item.mode === "own")) return current;
  const others = current.filter((item) => item.capsuleId !== capsuleId);
  const next = [...others.filter((item) => item.mode === "own"), { capsuleId, mode: "guest" }, ...others.filter((item) => item.mode !== "own")];
  if (next.length > ACTIVE_CAPSULE_LIMIT && next.length > current.length) return null;
  return next;
}

/** The list without one capsule: the person turning a pack off. @param {readonly ActivationItem[]} items @param {string} capsuleId */
export function activationWithout(items, capsuleId) {
  return items.filter((item) => item.capsuleId !== capsuleId);
}
