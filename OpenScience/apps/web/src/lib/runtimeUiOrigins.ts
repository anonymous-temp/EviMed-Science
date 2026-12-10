/** Only canonical HTTPS origins from the deployment are eligible chat entry points. */
export function httpsOrigin(value: unknown): URL | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.origin === value || url.origin + "/" === value) ? url : null;
  } catch { return null; }
}

/** A hosted page needs its own hostname on another port before it can use a warm runtime. */
export function canWarmRuntimeOnHost(frameOrigin: string): boolean {
  if (window.location.protocol !== "https:") return true;
  const frame = httpsOrigin(frameOrigin);
  return frame !== null && frame.hostname === window.location.hostname && frame.origin !== window.location.origin;
}
