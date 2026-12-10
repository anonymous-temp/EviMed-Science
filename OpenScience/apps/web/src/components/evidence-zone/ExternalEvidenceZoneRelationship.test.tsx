import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { ExternalEvidenceZoneContent } from "./ExternalEvidenceZoneContent";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: request }));
const info = { id: "source", title: "Source zone", describe: "Readable introduction" };
const cards = { list: [{ id: "card", name: "Readable evidence", card: "证据卡片" }] };
const mount = () => render(<MemoryRouter><ExternalEvidenceZoneContent id="source" onCard={vi.fn()} /></MemoryRouter>);
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => {
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  request.mockReset();
});

it.each([{}, { isFollow: 0 }])("keeps authoritative followed membership when info reports %j", async followFlags => {
  const followed = deferred<unknown[]>();
  request.mockImplementation(async operation => operation === "info" ? { ...info, ...followFlags } : operation === "cards" ? cards : operation === "following" ? followed.promise : []);
  mount();
  await screen.findByText("Readable introduction");
  expect(screen.queryByRole("button", { name: "关注Source zone" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "关注状态" })).toHaveAttribute("aria-disabled", "true");
  await act(async () => followed.resolve([{ id: "source" }]));
  expect(await screen.findByRole("button", { name: "取消关注Source zone" })).toHaveTextContent("已关注");
  expect(screen.queryByRole("button", { name: "关注Source zone" })).not.toBeInTheDocument();
  expect(request.mock.calls.some(([operation]) => operation === "follow" || operation === "unfollow")).toBe(false);
});

it("uses authoritative ownership instead of offering a self-follow action", async () => {
  request.mockImplementation(async operation => operation === "info" ? { ...info, isMyTopic: 0, isFollow: 0 } : operation === "cards" ? cards : operation === "mine" ? [{ id: "source" }] : []);
  mount();
  expect(await screen.findByText("我创建的")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /关注Source zone/ })).not.toBeInTheDocument();
});

it("keeps readable content after membership failure and retries only the relationship", async () => {
  let fail = true;
  request.mockImplementation(async operation => {
    if (operation === "info") return info;
    if (operation === "cards") return cards;
    if (operation === "following") { if (fail) throw new Error("Membership unavailable"); return [{ id: "source" }]; }
    return [];
  });
  mount();
  await screen.findByRole("button", { name: "重新加载" });
  expect(screen.getByText("Readable introduction")).toBeVisible();
  expect(await screen.findByRole("button", { name: "Readable evidence" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "关注Source zone" })).not.toBeInTheDocument();
  fail = false;
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await screen.findByRole("button", { name: "取消关注Source zone" })).toBeInTheDocument();
  expect(request.mock.calls.filter(([operation]) => operation === "info")).toHaveLength(1);
  expect(request.mock.calls.filter(([operation]) => operation === "cards")).toHaveLength(1);
});

it("locks a confirmed mutation until membership refresh settles and ignores stale info flags", async () => {
  const refresh = deferred<unknown[]>();
  let followed = false;
  request.mockImplementation(async operation => {
    if (operation === "info") return { ...info, isFollow: 0 };
    if (operation === "cards") return cards;
    if (operation === "follow") { followed = true; return {}; }
    if (operation === "following") return followed ? refresh.promise : [];
    return [];
  });
  mount();
  await userEvent.click(await screen.findByRole("button", { name: "关注Source zone" }));
  await waitFor(() => expect(request.mock.calls.filter(([operation]) => operation === "following")).toHaveLength(2));
  expect(screen.getByRole("button", { name: "关注Source zone" })).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(screen.getByRole("button", { name: "关注Source zone" }));
  expect(request.mock.calls.filter(([operation]) => operation === "follow")).toHaveLength(1);
  await act(async () => refresh.resolve([{ id: "source" }]));
  expect(await screen.findByRole("button", { name: "取消关注Source zone" })).toBeEnabled();
});

it("ignores late membership from a previous account", async () => {
  const previous = deferred<unknown[]>(), current = deferred<unknown[]>();
  let accountChanged = false;
  request.mockImplementation(async operation => operation === "info" ? { ...info, title: accountChanged ? "Current zone" : "Previous zone" }
    : operation === "cards" ? cards : operation === "following" ? accountChanged ? current.promise : previous.promise : []);
  mount();
  await waitFor(() => expect(request.mock.calls.filter(([operation]) => operation === "following")).toHaveLength(1));
  const previousSignal = request.mock.calls.find(([operation]) => operation === "following")?.[2] as AbortSignal;
  accountChanged = true;
  act(() => window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)));
  expect(previousSignal.aborted).toBe(true);
  await act(async () => previous.resolve([{ id: "source" }]));
  expect(screen.queryByRole("button", { name: /取消关注/ })).not.toBeInTheDocument();
  await act(async () => current.resolve([]));
  expect(await screen.findByRole("button", { name: "关注Current zone" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: /Previous zone/ })).not.toBeInTheDocument();
});
