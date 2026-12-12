import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "./apiClient";
import { useToastStore } from "./toast";

const mocks = vi.hoisted(() => ({ starFrontierItem: vi.fn(), unstarFrontierItem: vi.fn() }));
vi.mock("./frontierClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./frontierClient")>()),
  starFrontierItem: mocks.starFrontierItem,
  unstarFrontierItem: mocks.unstarFrontierItem,
}));

import { toggleFrontierStar } from "./frontierStar";

const state = { starred: false, hidden: false, read: false } as never;

beforeEach(() => { vi.clearAllMocks(); useToastStore.setState({ toasts: [] }); });

describe("UX-frontier-star-one-behaviour", () => {
  it("fills the star before the server answers and shows the server's state after", async () => {
    let finish!: (value: unknown) => void;
    mocks.starFrontierItem.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const shown: unknown[] = [];
    const done = toggleFrontierStar({ id: "fi_1", state }, (next) => shown.push(next));
    expect(shown).toEqual([{ starred: true }]);
    finish({ starred: true, hidden: false, read: true });
    await done;
    expect(shown.at(-1)).toEqual({ starred: true, hidden: false, read: true });
  });

  it("empties the star again on a refusal, and keeps it on an unknown outcome", async () => {
    mocks.starFrontierItem.mockRejectedValueOnce(new WebApiError("no", { status: 403, code: "frontier_not_enabled" }));
    const refused: unknown[] = [];
    await toggleFrontierStar({ id: "fi_1", state }, (next) => refused.push(next));
    expect(refused).toEqual([{ starred: true }, { starred: false }]);
    mocks.starFrontierItem.mockRejectedValueOnce(new WebApiError("request_timeout", { status: 0, code: "request_timeout" }));
    const unknown: unknown[] = [];
    await toggleFrontierStar({ id: "fi_1", state }, (next) => unknown.push(next));
    expect(unknown).toEqual([{ starred: true }]);
    expect(useToastStore.getState().toasts.at(-1)?.message).toMatch(/^没有收到收藏的结果/);
  });

  it("is the only way any surface stars an item: no component calls the star route itself", () => {
    const root = join(__dirname, "..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path);
      }
    };
    walk(root);
    const callers = files.filter((file) => /\b(un)?starFrontierItem\(/.test(readFileSync(file, "utf8")));
    const users = files.filter((file) => /\btoggleFrontierStar\(/.test(readFileSync(file, "utf8")));
    expect(files.length).toBeGreaterThan(100);
    expect(callers.map((file) => file.slice(root.length + 1)).sort()).toEqual(["lib/frontierStar.ts"]);
    expect(users.length).toBeGreaterThanOrEqual(5);
  });
});
