import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { ExternalEvidenceZoneHub } from "./ExternalEvidenceZoneHub";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: request }));

beforeEach(() => {
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  request.mockReset().mockImplementation(async operation => operation === "create-permission" ? 1 : []);
});

function mount(onCreate = vi.fn()) {
  render(<MemoryRouter><ExternalEvidenceZoneHub discoveryOnly onCreate={onCreate} /></MemoryRouter>);
  return onCreate;
}

it("keeps the unified creation action absent until permission resolves and checks it again before opening", async () => {
  let resolve!: (value: unknown) => void;
  request.mockImplementation(operation => operation === "create-permission" ? new Promise(done => { resolve = done; }) : Promise.resolve([]));
  const create = mount();
  expect(screen.queryByRole("button", { name: "新建专区" })).not.toBeInTheDocument();
  await act(async () => resolve(1));
  await userEvent.click(screen.getByRole("button", { name: "新建专区" }));
  expect(create).not.toHaveBeenCalled();
  await act(async () => resolve("1"));
  expect(create).toHaveBeenCalledOnce();
});

it.each([0, "0"])("hides unified creation for a denied account (%s) while the square remains usable", async value => {
  request.mockImplementation(async operation => operation === "create-permission" ? value : []);
  mount();
  await screen.findByText("暂无专区");
  expect(screen.queryByRole("button", { name: "新建专区" })).not.toBeInTheDocument();
  expect(screen.getByRole("searchbox", { name: "搜索专区" })).toBeEnabled();
});

it("does not bypass a revoked grant through the unified creator callback", async () => {
  let allowed = 1;
  request.mockImplementation(async operation => operation === "create-permission" ? allowed : []);
  const create = mount();
  const button = await screen.findByRole("button", { name: "新建专区" });
  allowed = 0;
  await userEvent.click(button);
  await waitFor(() => expect(screen.queryByRole("button", { name: "新建专区" })).not.toBeInTheDocument());
  expect(create).not.toHaveBeenCalled();
});

it("keeps creation hidden on read failure and recovers on permission retry", async () => {
  let failed = true;
  request.mockImplementation(async operation => {
    if (operation === "create-permission") {
      if (failed) throw new Error("Permission unavailable");
      return 1;
    }
    return [];
  });
  mount();
  const retry = await screen.findByRole("button", { name: "重新加载" });
  expect(screen.queryByRole("button", { name: "新建专区" })).not.toBeInTheDocument();
  failed = false;
  await userEvent.click(retry);
  expect(await screen.findByRole("button", { name: "新建专区" })).toBeEnabled();
});
