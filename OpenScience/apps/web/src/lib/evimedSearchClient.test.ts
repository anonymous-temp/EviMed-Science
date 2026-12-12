import { Blob as NodeBlob, Buffer } from "node:buffer";
import { createCipheriv, createHash, randomBytes, webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WEB_SESSION_ENDED_EVENT } from "./sessionLifecycle";
import { addEvimedCollectionToLibrary, downloadEvimedFullText, exportEvimedSearchRecords, readEvimedCollections, readEvimedFullTextOffer, readEvimedFullTextStatus, readEvimedSearchCitations, readEvimedSearchDetail, readEvimedSearchFacets, requestEvimedFullText, searchEvimed, setEvimedSearchCollection, type EvimedDownloadProgress, type EvimedFullTextOffer } from "./evimedSearchClient";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/productClient", () => ({ productRequest: request }));
vi.mock("@/lib/apiClient", async (original) => ({ ...await original<typeof import("@/lib/apiClient")>(),
  fetchWithWebAuth: (input: RequestInfo | URL, init: RequestInit) => fetch(input, init),
}));
beforeEach(() => { request.mockReset(); vi.stubGlobal("crypto", webcrypto); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("keeps search and detail requests without a signal compatible", () => {
  const input = { query: "diabetes", page: 1, pageSize: 10, filters: {} };
  searchEvimed("literature", input);
  expect(request).toHaveBeenLastCalledWith("/evimed-search/literature/search", "POST", input);
  readEvimedSearchDetail("guidelines", "opaque-reference");
  expect(request).toHaveBeenLastCalledWith("/evimed-search/guidelines/detail", "POST", { detailRef: "opaque-reference" });
  const filters = { query: "diabetes", filters: { articleType: ["2"], startYear: 2020 } };
  readEvimedSearchFacets("literature", filters);
  expect(request).toHaveBeenLastCalledWith("/evimed-search/literature/facets", "POST", filters);
});

it("forwards each caller's cancellation signal for search and detail", () => {
  const search = new AbortController();
  const detail = new AbortController();
  const input = { query: "diabetes", page: 2, pageSize: 10, filters: {} };
  searchEvimed("trials", input, search.signal);
  expect(request).toHaveBeenLastCalledWith("/evimed-search/trials/search", "POST", input, { signal: search.signal });
  readEvimedSearchDetail("drugs", "opaque-reference", detail.signal);
  expect(request).toHaveBeenLastCalledWith("/evimed-search/drugs/detail", "POST", { detailRef: "opaque-reference" }, { signal: detail.signal });
  const facets = new AbortController();
  readEvimedSearchFacets("guidelines", { query: "diabetes", filters: { sType: ["0"] } }, facets.signal);
  expect(request).toHaveBeenLastCalledWith("/evimed-search/guidelines/facets", "POST", { query: "diabetes", filters: { sType: ["0"] } }, { signal: facets.signal });
});

it.each(["literature", "guidelines", "drugs"] as const)("reads %s collections independently of a search query and forwards cancellation", async category => {
  const input = { page: 2, pageSize: 10 };
  const saved = { category, query: "", ...input, total: 1, items: [{ id: "saved", collected: true, detailRef: "sealed-detail", actionRef: "sealed-action" }] };
  request.mockResolvedValue(saved);
  await expect(readEvimedCollections(category, input)).resolves.toBe(saved);
  expect(request).toHaveBeenLastCalledWith(`/evimed-search/${category}/collections`, "POST", input);
  const controller = new AbortController();
  await expect(readEvimedCollections(category, input, controller.signal)).resolves.toBe(saved);
  expect(request).toHaveBeenLastCalledWith(`/evimed-search/${category}/collections`, "POST", input, { signal: controller.signal });
});

it("adds a signed collection detail to the library through its category route with caller cancellation", async () => {
  const signal = new AbortController().signal;
  const saved = { source: { id: "src_synthetic" }, reused: false, changed: true };
  request.mockResolvedValue(saved);
  await expect(addEvimedCollectionToLibrary("guidelines", "sealed-detail", signal)).resolves.toBe(saved);
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith("/evimed-search/guidelines/library", "POST", { detailRef: "sealed-detail" }, { signal });
});

it("does not translate a cancelled product request into a search failure", async () => {
  const cancelled = new DOMException("The operation was aborted.", "AbortError");
  request.mockRejectedValue(cancelled);
  await expect(searchEvimed("literature", { query: "study", page: 1, pageSize: 10, filters: {} }, new AbortController().signal)).rejects.toBe(cancelled);
  await expect(readEvimedSearchDetail("literature", "opaque-reference", new AbortController().signal)).rejects.toBe(cancelled);
  await expect(readEvimedSearchFacets("literature", { query: "study", filters: {} }, new AbortController().signal)).rejects.toBe(cancelled);
  await expect(readEvimedCollections("literature", { page: 1, pageSize: 10 }, new AbortController().signal)).rejects.toBe(cancelled);
});

it("uses signed action references and forwards cancellation for collection, citations, export and full text", () => {
  const controller = new AbortController();
  setEvimedSearchCollection("guidelines", "opaque-action", true, controller.signal);
  expect(request).toHaveBeenLastCalledWith("/evimed-search/guidelines/collection", "POST", { actionRef: "opaque-action", collected: true }, { signal: controller.signal });
  readEvimedSearchCitations("literature", ["opaque-action"], 5);
  expect(request).toHaveBeenLastCalledWith("/evimed-search/literature/citations", "POST", { actionRefs: ["opaque-action"], format: 5 });
  exportEvimedSearchRecords("literature", ["opaque-action"], 1);
  expect(request).toHaveBeenLastCalledWith("/evimed-search/literature/export", "POST", { actionRefs: ["opaque-action"], format: 1 });
  readEvimedFullTextStatus("drugs", "opaque-action");
  expect(request).toHaveBeenLastCalledWith("/evimed-search/drugs/fulltext-status", "POST", { actionRef: "opaque-action" });
  readEvimedFullTextOffer("drugs", "opaque-action");
  expect(request).toHaveBeenLastCalledWith("/evimed-search/drugs/fulltext-offer", "POST", { actionRef: "opaque-action" });
  requestEvimedFullText("drugs", "opaque-action");
  expect(request).toHaveBeenLastCalledWith("/evimed-search/drugs/fulltext-request", "POST", { actionRef: "opaque-action" });
});

const offer: EvimedFullTextOffer = { offerRef: "sealed-offer", filename: "study.pdf", status: 2, url: null, canRequest: false, canDownload: true, daily: 1, permanent: 0, unlimited: false, kind: "free", amount: 0 };

const pdf = "%PDF-1.7\nSynthetic original\n%%EOF\n";
const key = randomBytes(32);
const iv = randomBytes(12);
const cipher = createCipheriv("aes-256-gcm", key, iv);
const staged = Uint8Array.from(Buffer.concat([iv, cipher.update(pdf), cipher.final(), cipher.getAuthTag()]));
const fileRef = "sealed-file";
const fileSha256 = createHash("sha256").update(staged).digest("hex");
const approved = { approved: true, fileKey: key.toString("base64") };

function stagedResponse(body: BodyInit = staged, values: HeadersInit = {}) {
  const headers = new Headers(values);
  headers.set("Content-Type", "application/octet-stream");
  headers.set("X-EviMed-File-Ref", fileRef);
  return new Response(body, { headers });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it("reads the signed offer from the authenticated file endpoint before confirming the disclosed allowance", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  const fetchFile = vi.fn(async () => {
    expect(request).not.toHaveBeenCalled();
    return stagedResponse();
  });
  vi.stubGlobal("fetch", fetchFile);
  request.mockResolvedValue(approved);
  const file = await downloadEvimedFullText("literature", offer);
  expect(fetchFile).toHaveBeenCalledWith(expect.stringMatching(/\/api\/evimed-search\/literature\/fulltext-file$/), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ offerRef: "sealed-offer" }), redirect: "error", signal: expect.any(AbortSignal),
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("/evimed-search/literature/fulltext-confirm", "POST", { offerRef: "sealed-offer", fileRef, fileSha256 });
  expect(await file.blob.text()).toBe(pdf);
  expect(file.filename).toBe("study.pdf"); expect(file.blob.type).toBe("application/pdf");
});

it("preserves the file endpoint's structured refusal without confirming an allowance", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ code: "evimed_search_download_too_large", error: "Too large" }), {
    status: 413, headers: { "content-type": "application/json" },
  })));
  await expect(downloadEvimedFullText("literature", offer)).rejects.toMatchObject({ status: 413, code: "evimed_search_download_too_large" });
  expect(request).not.toHaveBeenCalled();
});

it("does not confirm a file after the account session changes during transfer", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("fetch", vi.fn(async () => stagedResponse()));
  await expect(downloadEvimedFullText("literature", offer, undefined, progress => {
    if (progress.phase === "verifying") window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT));
  })).rejects.toMatchObject({ name: "StaleSessionError" });
  expect(request).not.toHaveBeenCalled();
});

it("reports real incremental bytes before verification and allowance confirmation, without claiming browser save completion", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  const first = staged.slice(0, 12);
  const second = staged.slice(12);
  const totalBytes = first.byteLength + second.byteLength;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  vi.stubGlobal("fetch", vi.fn(async () => stagedResponse(body, { "content-length": String(totalBytes) })));
  const firstReceived = deferred<void>();
  const headersReceived = deferred<void>();
  const confirming = deferred<void>();
  const approval = deferred<typeof approved>();
  request.mockReturnValue(approval.promise);
  const progress: EvimedDownloadProgress[] = [];
  const pending = downloadEvimedFullText("literature", offer, undefined, update => {
    progress.push(update);
    if (update.phase === "receiving" && update.receivedBytes === 0) headersReceived.resolve();
    if (update.phase === "receiving" && update.receivedBytes === first.byteLength) firstReceived.resolve();
    if (update.phase === "confirming") confirming.resolve();
  });
  expect(progress).toEqual([{ phase: "connecting", receivedBytes: 0 }]);
  await headersReceived.promise;
  stream.enqueue(first);
  await firstReceived.promise;
  expect(progress.at(-1)).toEqual({ phase: "receiving", receivedBytes: first.byteLength, totalBytes });
  expect(request).not.toHaveBeenCalled();

  stream.enqueue(second);
  stream.close();
  await confirming.promise;
  expect(progress.at(-3)).toEqual({ phase: "receiving", receivedBytes: totalBytes, totalBytes });
  expect(progress.at(-2)).toEqual({ phase: "verifying", receivedBytes: totalBytes, totalBytes });
  expect(progress.at(-1)).toEqual({ phase: "confirming", receivedBytes: totalBytes, totalBytes });
  expect(request).toHaveBeenCalledOnce();
  approval.resolve(approved);
  const file = await pending;
  expect(file.blob.size).toBe(totalBytes - 28);
  expect(progress.at(-1)?.phase).toBe("confirming");
});

it.each([
  { name: "missing", headers: {} },
  { name: "zero", headers: { "content-length": "0" } },
  { name: "negative", headers: { "content-length": "-1" } },
  { name: "fractional", headers: { "content-length": "15.5" } },
  { name: "exponent", headers: { "content-length": "1e2" } },
  { name: "malformed", headers: { "content-length": "unknown" } },
  { name: "compressed", headers: { "content-length": "10", "content-encoding": "gzip" } },
  { name: "other encoding", headers: { "content-length": "10", "content-encoding": "br" } },
])("keeps progress indeterminate for a $name response length", async ({ headers }) => {
  vi.stubGlobal("Blob", NodeBlob);
  const source = staged;
  vi.stubGlobal("fetch", vi.fn(async () => stagedResponse(source, headers as HeadersInit)));
  request.mockResolvedValue(approved);
  const progress: EvimedDownloadProgress[] = [];
  await downloadEvimedFullText("literature", offer, undefined, update => progress.push(update));
  expect(progress.every(update => update.totalBytes === undefined)).toBe(true);
  expect(progress.some(update => update.phase === "receiving" && update.receivedBytes === source.length)).toBe(true);
  expect(progress.at(-1)).toEqual({ phase: "confirming", receivedBytes: source.length });
});

it("uses an identity-encoded response length as a byte denominator", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  const source = staged;
  vi.stubGlobal("fetch", vi.fn(async () => stagedResponse(source, { "content-length": String(source.length), "content-encoding": "identity" })));
  request.mockResolvedValue(approved);
  const progress: EvimedDownloadProgress[] = [];
  await downloadEvimedFullText("literature", offer, undefined, update => progress.push(update));
  expect(progress.at(-1)).toEqual({ phase: "confirming", receivedBytes: source.length, totalBytes: source.length });
});

it.each([false, true])("only uses a CORS length when identity encoding is explicitly exposed (exposed=%s)", async exposed => {
  vi.stubGlobal("Blob", NodeBlob);
  const source = staged;
  const response = stagedResponse(source, { "content-length": String(source.length), ...(exposed ? { "content-encoding": "identity" } : {}) });
  Object.defineProperty(response, "type", { value: "cors" });
  vi.stubGlobal("fetch", vi.fn(async () => response));
  request.mockResolvedValue(approved);
  const progress: EvimedDownloadProgress[] = [];
  await downloadEvimedFullText("literature", offer, undefined, update => progress.push(update));
  if (exposed) expect(progress.at(-1)?.totalBytes).toBe(source.length);
  else expect(progress.every(update => update.totalBytes === undefined)).toBe(true);
  expect(progress.at(-1)?.receivedBytes).toBe(source.length);
});

it.each([-1, 1])("withdraws the denominator when the received file differs from its declared length by %i bytes", async difference => {
  vi.stubGlobal("Blob", NodeBlob);
  const source = staged;
  const declared = source.length + difference;
  vi.stubGlobal("fetch", vi.fn(async () => stagedResponse(source, { "content-length": String(declared) })));
  request.mockResolvedValue(approved);
  const progress: EvimedDownloadProgress[] = [];
  await downloadEvimedFullText("literature", offer, undefined, update => progress.push(update));
  expect(progress).toContainEqual({ phase: "receiving", receivedBytes: 0, totalBytes: declared });
  expect(progress.filter(update => update.phase === "verifying" || update.phase === "confirming"))
    .toEqual([{ phase: "verifying", receivedBytes: source.length }, { phase: "confirming", receivedBytes: source.length }]);
  expect(progress.every(update => update.totalBytes === undefined || update.receivedBytes <= update.totalBytes)).toBe(true);
});

it.each(["connecting", "receiving", "verifying"] as const)("can cancel from %s progress without confirming an allowance", async phase => {
  vi.stubGlobal("Blob", NodeBlob);
  const controller = new AbortController();
  const fetchFile = vi.fn(async () => stagedResponse());
  vi.stubGlobal("fetch", fetchFile);
  const progress: EvimedDownloadProgress[] = [];
  await expect(downloadEvimedFullText("literature", offer, controller.signal, update => {
    progress.push(update);
    if (update.phase === phase && (phase !== "receiving" || update.receivedBytes > 0)) controller.abort();
  })).rejects.toMatchObject({ name: "AbortError" });
  expect(request).not.toHaveBeenCalled();
  expect(progress.some(update => update.phase === "confirming")).toBe(false);
  if (phase === "connecting") expect(fetchFile).not.toHaveBeenCalled();
});

it("does not consume an allowance for HTML, oversized files or cancelled downloads", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>error %PDF-1.7</html>")));
  await expect(downloadEvimedFullText("literature", offer)).rejects.toMatchObject({ code: "evimed_search_download_unavailable" });
  expect(request).not.toHaveBeenCalled();
  const cancel = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async () => stagedResponse(new ReadableStream({ cancel }), { "content-length": String(50 * 1024 * 1024 + 29) })));
  await expect(downloadEvimedFullText("literature", offer)).rejects.toMatchObject({ code: "evimed_search_download_too_large" });
  expect(cancel).toHaveBeenCalledOnce(); expect(request).not.toHaveBeenCalled();
  const controller = new AbortController(); controller.abort();
  await expect(downloadEvimedFullText("literature", offer, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(request).not.toHaveBeenCalled();
});

it("never returns a savable file if allowance confirmation is refused or fails", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("fetch", vi.fn(async () => stagedResponse()));
  request.mockResolvedValueOnce({ approved: false });
  await expect(downloadEvimedFullText("literature", offer)).rejects.toMatchObject({ code: "evimed_search_download_unavailable" });
  request.mockRejectedValueOnce(new Error("Unknown confirmation outcome"));
  await expect(downloadEvimedFullText("literature", offer)).rejects.toThrow("Unknown confirmation outcome");
  expect(request).toHaveBeenCalledTimes(2);
});

it("does not return the file with a missing key or a key for another transfer", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("fetch", vi.fn(async () => stagedResponse()));
  request.mockResolvedValueOnce({ approved: true }).mockResolvedValueOnce({
    approved: true, fileKey: randomBytes(32).toString("base64"),
  });
  for (let i = 0; i < 2; i++) {
    await expect(downloadEvimedFullText("literature", offer)).rejects.toMatchObject({ code: "evimed_search_download_unavailable" });
  }
});

it("discards a confirmed key delivered after the session changes", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("fetch", vi.fn(async () => stagedResponse()));
  request.mockImplementationOnce(async () => {
    window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT));
    return approved;
  });
  await expect(downloadEvimedFullText("literature", offer)).rejects.toMatchObject({ name: "StaleSessionError" });
});

it.each(["headers", "body"])("times out a stalled public PDF %s after 120 seconds without confirming an allowance", async phase => {
  vi.useFakeTimers();
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("fetch", vi.fn((_url, options: RequestInit) => {
    const downloadSignal = options.signal!;
    if (phase === "headers") return new Promise((_resolve, reject) => downloadSignal.addEventListener("abort", () => reject(new DOMException("The fetch was aborted.", "AbortError")), { once: true }));
    return Promise.resolve(stagedResponse(new ReadableStream({ start(stream) {
      stream.enqueue(new TextEncoder().encode("%PDF-1.7\n"));
      downloadSignal.addEventListener("abort", () => stream.error(new DOMException("The body was aborted.", "AbortError")), { once: true });
    } })));
  }));
  const pending = expect(downloadEvimedFullText("literature", offer)).rejects.toMatchObject({ code: "evimed_search_timeout", status: 504 });
  await vi.advanceTimersByTimeAsync(120_000);
  await pending;
  expect(request).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("forwards user cancellation during download and removes its timer and listener", async () => {
  vi.useFakeTimers();
  const external = new AbortController();
  const remove = vi.spyOn(external.signal, "removeEventListener");
  vi.stubGlobal("fetch", vi.fn((_url, options: RequestInit) => new Promise((_resolve, reject) => options.signal!.addEventListener("abort", () => reject(options.signal!.reason), { once: true }))));
  const pending = expect(downloadEvimedFullText("literature", offer, external.signal)).rejects.toMatchObject({ name: "AbortError" });
  external.abort();
  await pending;
  expect(request).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});

it("clears the download timer before allowance confirmation", async () => {
  vi.useFakeTimers(); vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("fetch", vi.fn(async () => stagedResponse()));
  request.mockImplementation(async () => {
    expect(vi.getTimerCount()).toBe(0);
    return approved;
  });
  await downloadEvimedFullText("literature", offer);
  expect(vi.getTimerCount()).toBe(0);
});
