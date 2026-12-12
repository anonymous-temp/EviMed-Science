import { beforeEach, expect, it, vi } from "vitest";
import { createZonePackage, fetchZonePackage, fetchZonePackageMaterials, fetchZonePackages } from "./evidenceZonePackageClient";
import { productRequest } from "./productClient";
import { WEB_SESSION_STARTED_EVENT } from "./sessionLifecycle";

vi.mock("./productClient", () => ({ productRequest: vi.fn() }));
beforeEach(() => { vi.resetAllMocks(); window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)); });

it("uses zone-scoped encoded routes and posts only the supplied explicit selection", async () => {
  vi.mocked(productRequest).mockResolvedValue({});
  const selection = { purpose: "Compare", scope: "Defined", itemIds: ["one"], cardIds: ["supplier:17"] };
  await fetchZonePackageMaterials("zone/id");
  await fetchZonePackages("zone/id");
  await createZonePackage("zone/id", selection);
  await fetchZonePackage("zone/id", "package/id");
  expect(vi.mocked(productRequest).mock.calls.map(call => call.slice(0, 3))).toEqual([
    ["/frontier/zones/zone%2Fid/package-materials", "GET", undefined],
    ["/frontier/zones/zone%2Fid/packages", "GET", undefined],
    ["/frontier/zones/zone%2Fid/packages", "POST", selection],
    ["/frontier/zones/zone%2Fid/packages/package%2Fid", "GET", undefined],
  ]);
});

it("rejects responses arriving after the signed-in account changes", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(productRequest).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const pending = expect(fetchZonePackage("zone", "package")).rejects.toMatchObject({ name: "StaleSessionError" });
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  finish({ package: { id: "private" } });
  await pending;
});
