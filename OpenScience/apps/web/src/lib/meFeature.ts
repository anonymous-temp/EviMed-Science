/**
 * Whether `/api/me` offers this account an optional module (`features.<name>`), and the hook a component asks before it calls the module.
 *
 * A component of an optional module does not find out that the module is off by calling it and reading the 404: that refusal is a failed
 * request on every page that draws it (the walk counts it, the browser logs it), and the server has already said so in `/api/me`. Ask
 * first; call only when the answer is yes. Presentation only: the module's routes keep refusing by name, so a browser that flips this
 * gains a control that says so, never the data.
 */
import { useEffect, useState } from "react";
import { fetchWebMe, type WebMe } from "./apiClient";

/** The names `/api/me` answers under `features` (server.mjs, `GET /api/me`). */
export type MeFeatureName = "frontier" | "review" | "knowledgePages" | "capsuleShare" | "agentMemoryApi" | "zoneSubscription" | "geo" | "vcr" | "memoryMap" | "openList" | "evimedSearch";

/** Whether `/api/me` offers the module. A missing `features` is off. */
export function featureOffered(me: WebMe | null, name: MeFeatureName): boolean {
  const features = (me as (WebMe & { features?: unknown }) | null)?.features;
  return Boolean(features && typeof features === "object" && !Array.isArray(features)
    && (features as Record<string, unknown>)[name] === true);
}

/**
 * `error`: `/api/me` could not be read, which is not the same as being told no.
 *
 * One hook for every module's offer (前沿动态, 虚拟临床研究, 循证 GEO and the rest), where the sidebar's three had their own copies that
 * read once per mount: one failed `/api/me` at start hid the module rows until a full reload (E1 §G, E8 §23). A failed read is read again
 * by itself — after 5, 15 and 45 seconds, when the browser comes back online or the window regains focus, and whenever a page asks
 * (`rereadFeatures`, the sidebar's 「重新读取」) — and every hook on the page shares the answer (`fetchWebMe` keeps one request in flight
 * and drops a failed one from its cache).
 */
export type MeFeature = "loading" | "on" | "off" | "error";

/** Retry delays after a failed read, in ms: three bounded attempts, then only on online, focus or an explicit re-read. */
export const FEATURE_REREAD_DELAYS_MS = [5_000, 15_000, 45_000] as const;
const REREAD_EVENT = "evimed:features-reread";

/** Ask every feature hook on the page to read `/api/me` again. */
export function rereadFeatures(): void {
  window.dispatchEvent(new Event(REREAD_EVENT));
}

/** The account's answer for one module: a `features` name, or the module's own reading of `/api/me`. */
export function useMeFeature(module: MeFeatureName | ((me: WebMe | null) => boolean)): MeFeature {
  const offered = typeof module === "function" ? module : (me: WebMe | null) => featureOffered(me, module);
  const [feature, setFeature] = useState<MeFeature>("loading");
  useEffect(() => {
    let active = true;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let reading = false;
    const read = () => {
      if (!active || reading) return;
      reading = true;
      if (timer) { clearTimeout(timer); timer = null; }
      // Through a promise even for a synchronous throw, so one failure path.
      Promise.resolve()
        .then(() => fetchWebMe())
        .then(
          (me) => { reading = false; if (!active) return; failures = 0; setFeature(offered(me) ? "on" : "off"); },
          () => {
            reading = false;
            if (!active) return;
            setFeature("error");
            const delay = FEATURE_REREAD_DELAYS_MS[failures];
            failures += 1;
            if (delay !== undefined) timer = setTimeout(read, delay);
          },
        );
    };
    // Only a read that failed is worth repeating on these: an answered one stands.
    const again = () => { if (failures > 0) read(); };
    const asked = () => read();
    read();
    window.addEventListener("online", again);
    window.addEventListener("focus", again);
    window.addEventListener(REREAD_EVENT, asked);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      window.removeEventListener("online", again);
      window.removeEventListener("focus", again);
      window.removeEventListener(REREAD_EVENT, asked);
    };
    // A name is read again when it changes; a function is each caller's module-level reader, whose identity does not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeof module === "string" ? module : null]);
  return feature;
}
