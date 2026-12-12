import { expect, it, vi } from "vitest";
import { fetchWithWebAuth } from "./apiClient";
import { readEvimedSearchTopics } from "./evimedSearchTopicsClient";

vi.mock("./apiClient", async (importOriginal) => ({
  ...await importOriginal<typeof import("./apiClient")>(),
  webApiBase: "https://science.example/api",
  fetchWithWebAuth: vi.fn(),
}));

it("uses the authenticated control-plane project route, with a bounded topic count and cancellation", async () => {
  const response = { schemaVersion: 1, category: "guidelines", topics: [], count: 0 };
  vi.mocked(fetchWithWebAuth).mockResolvedValue(new Response(JSON.stringify({ data: response })));
  const controller = new AbortController();
  expect(await readEvimedSearchTopics("project/with space", "guidelines", controller.signal)).toEqual(response);
  expect(fetchWithWebAuth).toHaveBeenCalledWith("https://science.example/api/projects/project%2Fwith%20space/evimed-search/topics?category=guidelines&limit=3", { method: "GET", signal: controller.signal });
});
