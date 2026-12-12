import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invalidateEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { frontierItem } from "@/components/frontier/__fixtures__/frontierItems";
import { ZonePolicyWorkbench } from "./ZonePolicyWorkbench";

const api = vi.hoisted(() => ({ listFrontierItems: vi.fn(), fetchZoneItems: vi.fn() }));
vi.mock("@/lib/frontierClient", async original => ({ ...(await original<typeof import("@/lib/frontierClient")>()), listFrontierItems: api.listFrontierItems }));
vi.mock("@/lib/evidenceTopicClient", async original => ({ ...(await original<typeof import("@/lib/evidenceTopicClient")>()), fetchZoneItems: api.fetchZoneItems }));

const topic = frontierItem({ id: "topic-policy", title: "专区适用的支付公告", genre: "policy" });
const page = { items: [topic], total: 1, roleCounts: { policy: 1 }, nextCursor: "page-2" };
const empty = { items: [], total: 0, roleCounts: {}, nextCursor: null };

beforeEach(() => {
  vi.clearAllMocks();
  invalidateEvidenceZoneData("native-zones");
  api.fetchZoneItems.mockResolvedValue(page);
});
afterEach(cleanup);

function mount() {
  render(<MemoryRouter><ZonePolicyWorkbench zoneId="zone-1" from={{ to: "/zone", label: "本专区" }} /></MemoryRouter>);
}

it("requests policies for the current zone by default", async () => {
  mount();
  expect(await screen.findByRole("link", { name: topic.title })).toBeInTheDocument();
  expect(api.fetchZoneItems).toHaveBeenLastCalledWith("zone-1", expect.objectContaining({ role: "policy" }));
  expect(api.listFrontierItems).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "全站政策" })).not.toBeInTheDocument();
});

it("keeps an empty topic empty and never falls back to the global feed", async () => {
  api.fetchZoneItems.mockResolvedValue(empty);
  mount();
  expect(await screen.findByText("当前条件下没有收录资料")).toBeInTheDocument();
  expect(api.listFrontierItems).not.toHaveBeenCalled();
});

it("resets the cursor and keeps the topic scope when the user searches", async () => {
  mount();
  await userEvent.click(await screen.findByRole("button", { name: "下一页" }));
  await waitFor(() => expect(api.fetchZoneItems).toHaveBeenLastCalledWith("zone-1", expect.objectContaining({ cursor: "page-2", role: "policy" })));
  await userEvent.type(screen.getByRole("textbox", { name: "检索本专题已收录资料" }), "国家医保局");
  await userEvent.click(screen.getByRole("button", { name: "检索" }));
  await waitFor(() => expect(api.fetchZoneItems).toHaveBeenLastCalledWith("zone-1", expect.objectContaining({ cursor: undefined, q: "国家医保局", role: "policy" })));
});
