/**
 * The name a run takes from the kernel's own session title (N6, 2026-12-11).
 *
 * The kernel's title row names each conversation once, with its lowest reasoning setting and a general instruction, and
 * announces it as `session/title` (`dshRuntimeAdapter.mjs`: first the prompt's own words as a `fallback`, then the
 * title a model made as `provider`). The control plane used to make a second model call for every run, worded for
 * medical research whatever the task was. The run the title arrives in — the conversation's first — takes the kernel's
 * name; a later run of the same conversation keeps its question-derived title, which is what tells the runs of one
 * conversation apart; a researcher's own title is never overwritten (`AgentRunStore.recordRunLabels`).
 *
 * @module kernelRunTitle
 */

import { normalizeRunTitle } from "./agentRuns.mjs";

/**
 * The title to record for a run event, or null when the event names none.
 * @param {{ child?: boolean, replay?: boolean, event?: { type?: string, title?: unknown, source?: unknown } }} observed
 * @returns {string | null}
 */
export function kernelRunTitle(observed) {
  const event = observed?.event;
  if (event?.type !== "session/title" || event.source !== "provider" || observed.child || observed.replay) return null;
  return typeof event.title === "string" ? normalizeRunTitle(event.title) : null;
}
