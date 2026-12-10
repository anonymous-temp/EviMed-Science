/** Supply UUID v4 using browser CSPRNG when randomUUID is unavailable on HTTP LAN. */
export function installRandomUUID(source: Crypto | undefined = globalThis.crypto): void {
  if (!source || typeof source.randomUUID === "function" || typeof source.getRandomValues !== "function") return;
  Object.defineProperty(source, "randomUUID", { configurable: true, writable: true, value: () => {
    const bytes = source.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  } });
}
installRandomUUID();

// Polyfills for the macOS WKWebView, which lags Chrome/Edge on newer JS.
// pdf.js 6 calls Promise.withResolvers() (Safari 17.4+); macOS < 14.4 ships an
// older Safari, so provide it. Harmless where the engine already has it.
if (typeof (Promise as { withResolvers?: unknown }).withResolvers !== "function") {
  (Promise as unknown as { withResolvers: <T>() => {
    promise: Promise<T>;
    resolve: (value: T | PromiseLike<T>) => void;
    reject: (reason?: unknown) => void;
  } }).withResolvers = function <T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}
