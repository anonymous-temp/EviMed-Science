import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { ZonePackageWorkbench } from "./ZonePackageWorkbench";
import { frontierItem } from "@/components/frontier/__fixtures__/frontierItems";
import type { ZonePackageHeader, ZonePackageMaterials, ZonePackageResult } from "@/lib/evidenceZonePackageClient";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";

const api = vi.hoisted(() => ({ fetchZonePackageMaterials: vi.fn(), fetchZonePackages: vi.fn(), createZonePackage: vi.fn(), fetchZonePackage: vi.fn(), downloadInlineArtifact: vi.fn() }));
vi.mock("@/lib/evidenceZonePackageClient", async original => ({ ...await original<typeof import("@/lib/evidenceZonePackageClient")>(), ...api }));
vi.mock("@/lib/artifactFile", () => ({ downloadInlineArtifact: api.downloadInlineArtifact }));
const card = { provider: "supplier", id: "17", title: "Card one", conclusion: "Card summary", version: "2", updatedAt: null, status: "current" as const, certainty: null, producer: { name: "Evidence supplier", kind: "external" }, sourceCount: 1, detail: { kind: "inline" as const, href: "/app/frontier/zones/zone_one/cards/supplier/17" } };
const materials: ZonePackageMaterials = { zone: { id: "zone_one", title: "Diabetes zone" }, items: [frontierItem({ id: "one", title: "Report one" }), frontierItem({ id: "two", title: "Report two" })], cards: [card, { ...card, provider: "other", title: "Card two" }], coverage: { dataCutoff: "2026-11-18T12:00:00Z", itemHasMore: false, cardHasMore: false } };
function result(id = "ezpkg_saved", purpose = "Saved purpose"): ZonePackageResult {
  const header: ZonePackageHeader = { id, version: "version-one", zoneId: "zone_one", zoneTitle: "Diabetes zone", purpose, scope: "Defined scope", generatedAt: "2026-11-18T12:00:00Z", dataCutoff: "2026-11-18T11:59:00Z", itemCount: 1, cardCount: 1, truncated: false };
  return { package: { schemaVersion: 1, id, version: "version-one", generatedAt: header.generatedAt, dataCutoff: header.dataCutoff,
    zone: { id: "zone_one", title: "Diabetes zone", slug: null, readerHref: "/app/frontier/zones/zone_one" }, purpose, scope: header.scope,
    coverage: { basis: "authorized-zone-collection", window: "all", truncated: false, items: { available: 2, selected: 1, limit: 100, total: 2, hasMore: false }, cards: { available: 2, selected: 1, limit: 50, hasMore: false } },
    selection: { itemIds: ["one"], cardIds: ["supplier:17"], excludedItemIds: ["two"], excludedCardIds: ["other:17"] },
    items: [{ id: "one", title: "Saved report", summary: "Saved summary", readerHref: "/app/frontier/items/one", source: { id: "source", name: "Journal", url: null } }],
    cards: [{ key: "supplier:17", provider: "supplier", id: "17", title: "Saved card", summary: "Saved card summary", readerHref: card.detail.href, url: null }],
  }, versions: [header], nextCursor: null, exports: { markdown: "# Saved package\n", json: '{"snapshot":"saved"}' } };
}
function mount(zoneId = "zone_one") { return render(<MemoryRouter><ZonePackageWorkbench zoneId={zoneId} /></MemoryRouter>); }
async function selectMaterials() {
  await userEvent.click(await screen.findByRole("checkbox", { name: "Report one" }));
  await userEvent.click(within(screen.getByRole("group", { name: "材料类型" })).getByRole("button", { name: /证据卡片/ }));
  await userEvent.click(screen.getByRole("checkbox", { name: "Card one" }));
  await userEvent.click(within(screen.getByRole("group", { name: "材料类型" })).getByRole("button", { name: /资讯/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "用途" }), { target: { value: "  Compare evidence  " } });
  fireEvent.change(screen.getByRole("textbox", { name: "纳入范围" }), { target: { value: "  Diabetes treatment  " } });
}
beforeEach(() => {
  vi.resetAllMocks();
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  api.fetchZonePackageMaterials.mockResolvedValue(structuredClone(materials));
  api.fetchZonePackages.mockResolvedValue({ zoneId: "zone_one", versions: [], nextCursor: null });
  api.createZonePackage.mockResolvedValue(result());
  api.fetchZonePackage.mockResolvedValue(result());
});

it("requires a real selection and scope, sends exactly the selected provider-qualified identities and downloads the saved exports", async () => {
  mount();
  await screen.findByRole("checkbox", { name: "Report one" });
  const create = screen.getByRole("button", { name: "创建证据包" });
  expect(create).toBeEnabled();
  expect(screen.getAllByRole("checkbox").every(box => !(box as HTMLInputElement).checked)).toBe(true);
  await userEvent.click(create);
  expect(screen.getByText("请填写用途。")).toBeInTheDocument();
  expect(screen.getByText("请填写纳入范围。")).toBeInTheDocument();
  expect(screen.getByText("请至少选择一条资讯或一张证据卡片。")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "用途" })).toHaveFocus();
  expect(api.createZonePackage).not.toHaveBeenCalled();
  await selectMaterials();
  expect(create).toBeEnabled();
  await userEvent.click(create);
  expect(api.createZonePackage).toHaveBeenCalledOnce();
  expect(api.createZonePackage).toHaveBeenCalledWith("zone_one", { purpose: "Compare evidence", scope: "Diabetes treatment", itemIds: ["one"], cardIds: ["supplier:17"] });
  await userEvent.click(await screen.findByRole("button", { name: "下载 Markdown" }));
  expect(api.downloadInlineArtifact).toHaveBeenCalledWith(result().exports.markdown, "ezpkg_saved.md");
  await userEvent.click(screen.getByRole("button", { name: "下载 JSON" }));
  expect(api.downloadInlineArtifact).toHaveBeenCalledWith(result().exports.json, "ezpkg_saved.json");
  expect(within(screen.getByRole("list", { name: "证据包材料" })).getByText("Saved report")).toBeInTheDocument();
});

it("opens an older persisted version without replacing its content with current collection rows", async () => {
  const old = result("ezpkg_old", "Previous purpose");
  api.fetchZonePackages.mockResolvedValue({ zoneId: "zone_one", versions: old.versions, nextCursor: null });
  api.fetchZonePackage.mockResolvedValue(old);
  mount();
  await userEvent.click(await screen.findByRole("button", { name: "Previous purpose" }));
  await screen.findByRole("button", { name: "下载 JSON" });
  expect(api.fetchZonePackage).toHaveBeenCalledWith("zone_one", "ezpkg_old", expect.any(AbortSignal));
  const saved = within(screen.getByRole("list", { name: "证据包材料" }));
  expect(saved.getByText("Saved report")).toBeInTheDocument();
  expect(saved.queryByText("Report two")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "下载 JSON" }));
  expect(api.downloadInlineArtifact).toHaveBeenCalledWith(old.exports.json, "ezpkg_old.json");
});

it("retains selected materials on a failed creation and prevents duplicate submits while busy", async () => {
  let reject!: (reason: unknown) => void;
  api.createZonePackage.mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
  mount(); await selectMaterials();
  const button = screen.getByRole("button", { name: "创建证据包" });
  fireEvent.click(button); fireEvent.click(button);
  expect(api.createZonePackage).toHaveBeenCalledTimes(1);
  await act(async () => reject(new Error("Saving unavailable")));
  expect(await screen.findByRole("button", { name: "重新加载" })).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Report one" })).toBeChecked();
  expect(screen.getByRole("textbox", { name: "用途" })).toHaveValue("  Compare evidence  ");
  expect(screen.queryByRole("button", { name: "下载 JSON" })).not.toBeInTheDocument();
});

it("keeps saved versions available when the current material collection fails", async () => {
  api.fetchZonePackageMaterials.mockRejectedValue(new Error("Materials unavailable"));
  api.fetchZonePackages.mockResolvedValue({ zoneId: "zone_one", versions: result().versions, nextCursor: null });
  mount();
  await userEvent.click(await screen.findByRole("button", { name: "Saved purpose" }));
  expect(await screen.findByRole("button", { name: "下载 Markdown" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "创建证据包" })).not.toBeInTheDocument();
});

it("clears selection, drafts and late private package responses at an account boundary", async () => {
  let finish!: (value: ZonePackageResult) => void;
  api.createZonePackage.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  mount(); await selectMaterials();
  await userEvent.click(screen.getByRole("button", { name: "创建证据包" }));
  act(() => window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)));
  await screen.findByRole("checkbox", { name: "Report one" });
  expect(screen.getByRole("textbox", { name: "用途" })).toHaveValue("");
  expect(screen.getByRole("checkbox", { name: "Report one" })).not.toBeChecked();
  await act(async () => finish(result("ezpkg_private", "Previous account package")));
  expect(screen.queryByRole("button", { name: "Previous account package" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "下载 JSON" })).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "创建证据包" })).toBeEnabled());
});
