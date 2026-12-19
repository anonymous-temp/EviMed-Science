import { CAPABILITY_DISPLAY, capabilityBrief, capabilityListed, personAvailability } from "@evimed/domain";
import { withDeadline } from "./deadline.mjs";

/**
 * The capability cards the kernel's blank-session hero offers, and what each says about whether it can run here.
 *
 * Carried in the frame's bootstrap object rather than fetched by the frame: the hero renders on first paint, and a card grid that
 * arrives a round-trip later is a start screen that changes under the reader. It is also the only way the plugin can have them at
 * all - its body is serialized with `toString()` into a browser bundle that may import nothing, and it sits on an origin with no
 * session of ours.
 *
 * Names come from `@evimed/domain`'s display table, so the cards inside the frame and the 「科研能力」 page outside it say the same
 * words. A capability the table has no name for is left out rather than shown by its id: a start screen is the wrong place to meet
 * `dataset-research-scoping`. Each card also carries the display table's one-line description and the manifest's typical duration,
 * which the frame's `/能力` command shows beside the title (2026-09-18 plan, §7.3).
 *
 * Two facts ride with the cards (2026-12-10, UX-3 / UX-9 / W4-16a), each said as a label and never as a gate:
 *
 *   `catalogue`    `ok` - the registry's cards, cached; `partial` - the registry could not be read, so the cards are the display
 *                  table's alone (no minutes) and the registry is asked again after a minute; `unavailable` - nothing to show.
 *                  A failure is never cached as an empty list: that read as 「this platform has no tools」 until the next restart.
 *   `availability` per card, per request and per account: `{ label, text }` when the account is limited here (a data source it has no
 *                  key for, an engine that is not answering); `null` when that could not be told within the deadline - not known,
 *                  drawn as nothing and never as "available"; absent when nothing limits the tool.
 *
 * @param {{ agentRegistry?: Promise<any> | any, capabilityStates?: ((user: any) => Promise<Map<string, any>>) | null,
 *   now?: () => number, availabilityDeadlineMs?: number, retryAfterMs?: number }} options
 */
export function createCapabilityCatalogue({ agentRegistry = null, capabilityStates = null, now = Date.now, availabilityDeadlineMs = 1_500, retryAfterMs = 60_000 }) {
  /** @type {any[] | null} */
  let registryCards = null;
  let partialRetryAt = 0;

  /** @type {ReturnType<typeof readCards> | null} */
  let pendingCards = null;

  /** The static part of a card: what the display table says, with the registry's own minutes when the registry is there. @param {string} id @param {any} display @param {readonly number[]} minutes */
  const cardOf = (id, display, minutes) => ({
    id,
    title: display.title,
    category: display.category,
    brief: capabilityBrief(display.title, display.starterPrompts[0] ?? ""),
    summary: display.description,
    minutes,
    // What the tool's own page shows above the composer: the three example questions, what the run hands back, and whether it needs
    // material of the researcher's before it can start.
    starters: display.starterPrompts.slice(0, 3),
    outputs: (display.outputs ?? []).slice(0, 4),
    limits: (display.knownLimits ?? []).slice(0, 4),
    materials: typeof display.materials === "string" ? display.materials : "",
    materialsRequired: display.materialsRequired === true,
    // Kept in the catalogue so a session bound to it by id still shows its chip, and left out of the frame's tool list: the
    // 「循证 GEO」 capabilities are opened by their own module (`display.listed`).
    listed: capabilityListed(id),
  });
  const order = (/** @type {any} */ left, /** @type {any} */ right) => left.category.localeCompare(right.category, "zh") || left.title.localeCompare(right.title, "zh");

  function partialCatalogue() {
    const fromTable = Object.entries(CAPABILITY_DISPLAY).map(([id, display]) => cardOf(id, display, [])).sort(order);
    return { cards: fromTable, catalogue: /** @type {"partial" | "unavailable"} */ (fromTable.length > 0 ? "partial" : "unavailable") };
  }

  /** @returns {Promise<{ cards: any[], catalogue: "ok" | "partial" | "unavailable" }>} */
  async function cards() {
    if (!pendingCards) pendingCards = readCards().finally(() => { pendingCards = null; });
    return pendingCards;
  }

  /** @returns {ReturnType<typeof cards>} */
  async function readCards() {
    if (registryCards) return { cards: registryCards, catalogue: "ok" };
    if (partialRetryAt > now()) return partialCatalogue();
    try {
      if (!agentRegistry) throw new Error("no agent registry");
      const registry = await withDeadline(
        () => typeof agentRegistry === "function" ? agentRegistry() : agentRegistry,
        availabilityDeadlineMs, "catalogue_deadline",
      );
      const entries = registry.list()
        .map((/** @type {any} */ agent) => ({ agent, display: CAPABILITY_DISPLAY[agent.id] }))
        .filter((/** @type {any} */ entry) => entry.display)
        .map((/** @type {any} */ { agent, display }) => cardOf(agent.id, display, agent.estimatedMinutes))
        .sort(order);
      if (!entries.some((/** @type {any} */ card) => card.listed)) throw new Error("empty registry");
      registryCards = entries;
      return { cards: registryCards, catalogue: "ok" };
    } catch {
      partialRetryAt = now() + retryAfterMs;
      return partialCatalogue();
    }
  }

  /** What each tool says about whether it can run here for this account, or null: not known. @param {any} user */
  async function limitsFor(user) {
    if (!capabilityStates) return null;
    try {
      const states = await withDeadline(() => capabilityStates(user), availabilityDeadlineMs, "availability_deadline");
      /** @type {Map<string, { label: string, text: string }>} */
      const limits = new Map();
      for (const [id, entry] of states) {
        const said = personAvailability(entry, "capability");
        if (said) limits.set(id, said);
      }
      return limits;
    } catch {
      return null;
    }
  }

  return {
    /** The bootstrap fields for one request. @param {any} user */
    async bootstrap(user) {
      const [{ cards: list, catalogue }, limits] = await Promise.all([cards(), limitsFor(user)]);
      return {
        catalogue,
        availabilityKnown: catalogue === "ok" && limits !== null,
        capabilities: list.map((card) => {
          if (catalogue !== "ok" || limits === null) return { ...card, availability: null };
          const limit = limits.get(card.id);
          return limit ? { ...card, availability: { label: limit.label.slice(0, 12), text: limit.text.slice(0, 120) } } : card;
        }),
      };
    },
  };
}
