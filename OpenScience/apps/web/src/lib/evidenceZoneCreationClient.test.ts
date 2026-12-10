import { beforeEach, expect, it, vi } from "vitest";
import { productRequest } from "./productClient";
import { createEvidenceZone, readEvidenceZoneCreation, retryEvidenceZonePublication, pendingEvidenceZoneCreation, rememberEvidenceZoneCreation } from "./evidenceZoneCreationClient";
import { WEB_SESSION_ENDED_EVENT } from "./sessionLifecycle";
import { topicDefinition, topicZone } from "@/components/frontier/__fixtures__/zoneDirectory";

vi.mock("./productClient", () => ({ productRequest: vi.fn() }));
const request = vi.mocked(productRequest);
const input = { requestId: "attempt_123", zone: { title: "心衰证据", definition: topicDefinition, seeds: { positive: [], negative: [] }, published: false } };
beforeEach(() => { request.mockReset(); sessionStorage.clear(); });

it("keeps partial creation distinct from a malformed successful topic response", async () => {
  request.mockResolvedValue({ requestId: "attempt_123", zone: null, link: null, publication: { state: "failed" } });
  expect((await createEvidenceZone(input)).zone).toBeNull();
  request.mockResolvedValue({ requestId: "attempt_123", zone: { title: "missing id" }, publication: { state: "complete" } });
  await expect(readEvidenceZoneCreation("attempt_123")).rejects.toMatchObject({ status: 502 });
});

it("rejects an old account's delayed creation result and clears its reload handle", async () => {
  let finish!: (value: unknown) => void;
  request.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  rememberEvidenceZoneCreation("attempt_123");
  const pending = createEvidenceZone(input);
  const rejected = expect(pending).rejects.toMatchObject({ name: "StaleSessionError" });
  window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT));
  finish({ requestId: "attempt_123", zone: topicZone(), link: null, publication: { state: "skipped" } });
  await rejected;
  expect(pendingEvidenceZoneCreation()).toBeNull();
});

it("corrects publication against an existing attempt without resending or replacing the native topic", async () => {
  request.mockResolvedValue({ requestId: "attempt_123", zone: topicZone(), link: null, publication: { state: "complete" } });
  const publication = { title: "心衰证据", describe: "修改后的简介" };
  await retryEvidenceZonePublication("attempt_123", publication);
  expect(request).toHaveBeenCalledWith("/evidence-zone-create/attempt_123/publication", "POST", { publication }, { signal: undefined });
  expect(sessionStorage.length).toBe(0);
});
