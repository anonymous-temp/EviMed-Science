import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import type { FrontierItem } from "@/lib/frontierClient";
import { frontierItem } from "./__fixtures__/frontierItems";
import { FeedList } from "./FrontierFeed";

const newerText = frontierItem({ id: "new-text", timelineAt: "2026-11-27T03:00:00Z" });
const olderText = frontierItem({ id: "old-text", timelineAt: "2026-11-24T03:00:00Z" });
const photo = (id: string, timelineAt: string, digit: string) =>
  frontierItem({ id, timelineAt, thumb: { id: digit.repeat(64), kind: "photo", width: 1200, height: 800 } });
const newerPhoto = photo("new-photo", "2026-11-27T01:00:00Z", "a");
const olderPhoto = photo("old-photo", "2026-11-25T01:00:00Z", "b");

function feed(items: FrontierItem[], overrides: Partial<ComponentProps<typeof FeedList>> = {}) {
  return <FeedList layout="discovery" view="selected" q="" filtered={false} fresh={0} firstRun={false}
    listing={{ key: "feed", items, nextCursor: null, version: "1", loadedAt: 0 }} error={null}
    refreshing={false} loadingMore={false} moreError={null} unread={{ pressed: false, onChange: vi.fn() }}
    onMore={vi.fn()} onAll={vi.fn()} onClear={vi.fn()} onFresh={vi.fn()} onRetry={vi.fn()}
    renderItem={(item, _grouped, layout) => <li key={item.id}>
      {layout === "discovery" && item.thumb && <div className="frontier-discovery-cover"><img alt="" src={item.thumb.url} /></div>}
      {item.id}
    </li>} {...overrides} />;
}

const order = () => screen.getAllByRole("listitem").map(row => row.textContent);

it("keeps the timeline chronological when an appended page contains newer stories", () => {
  render(feed([olderText, olderPhoto, newerText, newerPhoto], { layout: "list" }));
  expect(order()).toEqual([newerText.id, newerPhoto.id, olderPhoto.id, olderText.id]);
});

describe("the dated discovery feed", () => {
  it.each(["selected", "all"] as const)("keeps stories together by date in %s, including after loading more or a cover failure", view => {
    const firstPage = [newerText, newerPhoto];
    const { rerender } = render(feed(firstPage, { view,
      listing: { key: "feed", items: firstPage, nextCursor: "more", version: "1", loadedAt: 0 } }));
    expect(order()).toEqual([newerText.id, newerPhoto.id]);
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
    expect(screen.getByRole("list", { name: "图文报道" })).toContainElement(screen.getByText(newerText.id));
    rerender(feed([...firstPage, olderText, olderPhoto], { view }));
    expect(order()).toEqual([newerText.id, newerPhoto.id, olderPhoto.id, olderText.id]);
    const dates = screen.getAllByRole("heading", { level: 2 });
    expect(dates[0].textContent).toContain("11月27日");
    expect(dates[1].textContent).toContain("11月25日");
    expect(dates[2].textContent).toContain("11月24日");
    expect(new Set(dates.map(heading => heading.id)).size).toBe(dates.length);
    expect(dates.map(heading => heading.closest("section")?.getAttribute("data-sequence-continues"))).toEqual(["true", "true", null]);
    expect(screen.getAllByRole("list", { name: "图文报道" }).every(list => list.classList.contains("frontier-aligned-grid"))).toBe(true);
    expect(within(dates[0].parentElement!).getByRole("button", { name: "只看未读" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "只看有图" })).not.toBeInTheDocument();

    const failedCover = screen.getAllByRole("list", { name: "图文报道" })[1].querySelector("img")!;
    fireEvent.error(failedCover);
    expect(order()).toEqual([newerText.id, newerPhoto.id, olderPhoto.id, olderText.id]);
    expect(screen.getAllByRole("list", { name: "图文报道" })).toHaveLength(3);
  });

  it("keeps the supplied search ranking across images and dates", () => {
    render(feed([newerText, olderPhoto, olderText, newerPhoto], { q: "query" }));
    expect(order()).toEqual([newerText.id, olderPhoto.id, olderText.id, newerPhoto.id]);
    expect(screen.queryByRole("button", { name: "只看未读" })).not.toBeInTheDocument();
  });
});
