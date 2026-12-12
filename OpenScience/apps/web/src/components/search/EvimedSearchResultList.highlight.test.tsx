// UX-search-highlight: the medical search marks the words searched for in each result's title and preview.
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import type { EvimedSearchItem } from "@/lib/evimedSearchClient";
import { EvimedSearchResultList } from "./EvimedSearchResultList";

const item: EvimedSearchItem = {
  id: "r1", title: "阿司匹林用于心血管一级预防", subtitle: "", summary: "ASPREE 研究评估了阿司匹林在老年人中的获益。", source: "中华医学杂志",
  publishedAt: "2024-01-01", authors: [], url: null, doi: null, detailRef: null, tags: [],
};

it("marks the query's words in the title and the preview, and nothing without a query", () => {
  const { container, unmount } = render(<MemoryRouter><EvimedSearchResultList items={[item]} query="阿司匹林 aspree" /></MemoryRouter>);
  const marked = [...container.querySelectorAll("mark")].map((mark) => mark.textContent);
  expect(marked).toEqual(["阿司匹林", "ASPREE", "阿司匹林"]);
  unmount();
  const plain = render(<MemoryRouter><EvimedSearchResultList items={[item]} /></MemoryRouter>);
  expect(plain.container.querySelector("mark")).toBeNull();
});
