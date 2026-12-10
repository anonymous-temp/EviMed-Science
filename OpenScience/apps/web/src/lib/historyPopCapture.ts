const listeners = new Set<() => void>();

// Import before router construction. The router can unmount the outgoing view
// synchronously during popstate, before a listener registered by that view runs.
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    for (const listener of listeners) listener();
  }, true);
}

export function subscribeBeforeHistoryPop(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
