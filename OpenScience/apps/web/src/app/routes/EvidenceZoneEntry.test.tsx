import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { EvidenceZoneEntry } from "./EvidenceZoneEntry";

const mocks = vi.hoisted(() => ({ feature: vi.fn(), links: vi.fn() }));
vi.mock("@/lib/frontierFeature", () => ({ useFrontierFeature: mocks.feature }));
vi.mock("@/lib/evidenceZoneLinkClient", () => ({ fetchEvidenceZoneLinks: mocks.links }));
vi.mock("./EvidenceZonePage", () => ({
  EvidenceZonePage: () => <p>Original source reader</p>,
  EvidenceZonePageSkeleton: () => <div role="status" aria-label="专区页面加载中" />,
}));
function Destination() {
  const location = useLocation();
  return <output aria-label="destination" data-state={JSON.stringify(location.state)}>{location.pathname + location.search}<span>{location.state?.evidenceFrom?.to}</span></output>;
}
function mount(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/app/evidence-zone" element={<EvidenceZoneEntry />} /><Route path="*" element={<Destination />} />
  </Routes></MemoryRouter>);
}
beforeEach(() => {
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  mocks.feature.mockReset().mockReturnValue("on");
  mocks.links.mockReset().mockResolvedValue({ links: [] });
});
it.each(["feature", "association"])("keeps the shared route loading frame while %s is unresolved", pending => {
  if (pending === "feature") mocks.feature.mockReturnValue("loading");
  else mocks.links.mockReturnValue(new Promise(() => {}));
  mount("/app/evidence-zone?zone=source-7");
  expect(screen.getByRole("status", { name: "专区页面加载中" })).toBeInTheDocument();
  expect(screen.queryByText("Original source reader")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("destination")).not.toBeInTheDocument();
});
it("resolves legacy owned directory links into the personal destination", async () => {
  mount("/app/evidence-zone?view=mine&rank=score&q=heart&unknown=value");
  expect(await screen.findByLabelText("destination")).toHaveTextContent("/app/frontier?view=zones&scope=mine&q=heart");
  expect(screen.getByLabelText("destination")).not.toHaveTextContent("unknown");
  expect(mocks.links).not.toHaveBeenCalled();
});
it.each(["", "scope=library&", "scope=community&", "scope=recommended&"])("merges the %s public directory into one evidence destination with its search and ranking", async query => {
  mount(`/app/evidence-zone?${query}rank=score&q=heart&classification=old&unknown=value`);
  expect(await screen.findByLabelText("destination")).toHaveTextContent("/app/frontier?view=zones&scope=recommended&rank=score&q=heart");
  expect(screen.getByLabelText("destination")).not.toHaveTextContent("classification");
  expect(screen.getByLabelText("destination")).not.toHaveTextContent("unknown");
  expect(mocks.links).not.toHaveBeenCalled();
});
it.each(["mine", "following"])("keeps the legacy libraryView=%s in the personal destination", async view => {
  mount(`/app/evidence-zone?scope=library&libraryView=${view}&rank=score&q=heart`);
  expect(await screen.findByLabelText("destination")).toHaveTextContent("/app/frontier?view=zones&scope=mine&q=heart");
  expect(screen.getByLabelText("destination")).not.toHaveTextContent("rank");
});
it.each(["zone", "topicId", "id"])("resolves the %s alias by exact source id and preserves the card kind", async key => {
  mocks.links.mockResolvedValue({ links: [{ zoneId: "native-1", topicId: "source-7", zoneTitle: "Topic", topicTitle: "Source", updatedAt: "today" }] });
  mount(`/app/evidence-zone?${key}=source-7&cardId=card-9&cardType=academic&rank=score`);
  expect(await screen.findByLabelText("destination")).toHaveTextContent("/app/frontier/zones/native-1?tab=cards&cardId=card-9&cardType=academic");
  expect(screen.getByLabelText("destination")).toHaveTextContent("/app/frontier?view=zones&scope=recommended&rank=score");
});
it.each(["owned", "mine", "following"])("preserves the %s personal directory when resolving a linked source reader", async scope => {
  mocks.links.mockResolvedValue({ links: [{ zoneId: "native-1", topicId: "source-7", zoneTitle: "Topic", topicTitle: "Source", updatedAt: "today" }] });
  mount(`/app/evidence-zone?view=zones&scope=${scope}&q=heart&zoneSpecialty=cardiology&zone=source-7`);
  const destination = await screen.findByLabelText("destination");
  expect(destination).toHaveTextContent("/app/frontier/zones/native-1?tab=cards");
  expect(destination).toHaveTextContent("/app/frontier?view=zones&scope=mine&q=heart");
  expect(destination).not.toHaveTextContent("zoneSpecialty");
});
it("keeps an unassociated source readable without treating its id as a native zone", async () => {
  mount("/app/evidence-zone?zone=source-7");
  expect(await screen.findByText("Original source reader")).toBeInTheDocument();
  expect(screen.queryByLabelText("destination")).not.toBeInTheDocument();
});
it("keeps a card-only legacy deep link readable without inventing a topic association", () => {
  mount("/app/evidence-zone?cardId=card-9&cardType=knowledge");
  expect(screen.getByText("Original source reader")).toBeInTheDocument();
  expect(mocks.links).not.toHaveBeenCalled();
});
it("makes a failed association lookup retryable and allows reading the original", async () => {
  mocks.links.mockRejectedValue(new Error("offline"));
  mount("/app/evidence-zone?zone=source-7");
  fireEvent.click(await screen.findByRole("button", { name: "查看原专区" }));
  expect(screen.getByText("Original source reader")).toBeInTheDocument();
});
it("does not remove source access when native frontier is unavailable", async () => {
  mocks.feature.mockReturnValue("off");
  mount("/app/evidence-zone?zone=source-7");
  expect(screen.getByText("Original source reader")).toBeInTheDocument();
  expect(mocks.links).not.toHaveBeenCalled();
});

it("preserves the evidence return destination without copying legacy conversation payloads", async () => {
  mocks.links.mockResolvedValue({ links: [{ zoneId: "native-1", topicId: "source-7", zoneTitle: "Topic", topicTitle: "Source", updatedAt: "today" }] });
  const evidenceFrom = { to: "/app/frontier?view=zones&scope=owned", label: "证据专区" };
  render(<MemoryRouter initialEntries={[{ pathname: "/app/evidence-zone", search: "?zone=source-7", state: {
    evidenceFrom, runtimeUiIntent: { draft: "Private legacy conversation contents" },
  } }]}><Routes>
    <Route path="/app/evidence-zone" element={<EvidenceZoneEntry />} /><Route path="*" element={<Destination />} />
  </Routes></MemoryRouter>);
  const destination = await screen.findByLabelText("destination");
  expect(destination).toHaveTextContent("/app/frontier/zones/native-1?tab=cards");
  expect(JSON.parse(destination.getAttribute("data-state")!)).toEqual({ evidenceFrom });
});
