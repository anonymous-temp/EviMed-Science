import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { EvidenceZoneBackground } from "./EvidenceZoneBackground";

it("opens the cited source with its actual excerpt and safe provenance link", async () => {
  render(<EvidenceZoneBackground background={{ title: "领域背景", lead: "A source-backed overview [1].", sections: [], references: [{ num: 1, title: "Source title", journal: "Journal", year: 2026, abstract: "The preserved abstract.", url: "https://example.com/source" }] }} />);
  expect(screen.getByText(/A source-backed overview/)).toBeVisible();
  expect(screen.getByRole("button", { name: "1. Source title" })).toBeVisible();
  const citation = screen.getByRole("button", { name: "查看参考资料 1" });
  expect(citation.querySelector("[data-citation-number]")).toHaveAttribute("data-citation-number", "1");
  expect(citation.closest("sup")).toHaveTextContent("[1]");
  await userEvent.tab();
  expect(citation).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(screen.getByRole("dialog", { name: "参考资料" })).toHaveTextContent("The preserved abstract.");
  expect(screen.getByRole("dialog", { name: "参考资料" })).toHaveClass("!max-w-read");
  expect(screen.getByText("The preserved abstract.").closest(".max-w-measure-body")).not.toBeNull();
  expect(screen.getByRole("link", { name: "打开来源" })).toHaveAttribute("href", "https://example.com/source");
  await userEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "查看参考资料 1" })).toHaveFocus();
});

it("retains reference-only backgrounds and parses source metadata and keywords without requiring expansion", async () => {
  render(<EvidenceZoneBackground background={{ title: "领域背景", lead: "", sections: [], references: [{ num: 2, title: "完整来源", author: '["研究者甲","研究者乙"]', belong: '["PubMed","期刊官网"]', keywords: '循证,心血管；临床', abstract: "保留的摘要", question: "研究问题原文", answer: "证据结论原文", nrjs: "内容简介原文", block: "引用内容原文" }] }} />);
  await userEvent.click(screen.getByRole("button", { name: "2. 完整来源" }));
  const dialog = screen.getByRole("dialog", { name: "参考资料" });
  expect(dialog).toHaveTextContent("研究者甲、研究者乙");
  expect(dialog).toHaveTextContent("PubMed、期刊官网");
  expect(dialog).toHaveTextContent("循证、心血管、临床");
  for (const text of ["保留的摘要", "研究问题原文", "证据结论原文", "内容简介原文", "引用内容原文"]) expect(dialog).toHaveTextContent(text);
});

it("uses the same number markers in expanded background and leaves unavailable references literal", async () => {
  render(<EvidenceZoneBackground background={{ title: "领域背景", lead: "Overview [12].", sections: [{ title: "研究维度", text: "Extended context [12] and unresolved [99]." }], references: [{ num: 12, title: "Shared source", abstract: "Preserved source content." }] }} />);
  await userEvent.click(screen.getByText("查看完整领域背景"));
  const markers = screen.getAllByRole("button", { name: "查看参考资料 12" });
  expect(markers).toHaveLength(2);
  for (const marker of markers) expect(marker.closest("sup")).toHaveTextContent("[12]");
  expect(screen.getByText(/unresolved \[99\]/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "查看参考资料 99" })).toBeNull();
  await userEvent.click(markers[1]);
  expect(screen.getByRole("dialog")).toHaveTextContent("Preserved source content.");
});

it("expands all background dimensions while source reading remains visible when its cached tab is hidden", async () => {
  const background = { title: "领域背景", lead: "始终可见的背景", sections: [{ title: "研究维度", text: "完整维度内容" }], references: [{ num: 1, title: "来源" }] };
  const tree = (hidden: boolean) => <div hidden={hidden}><EvidenceZoneBackground background={background} /></div>;
  const { rerender } = render(tree(false));
  expect(screen.getByText("始终可见的背景")).toBeVisible();
  expect(screen.getByRole("heading", { name: "领域背景" })).toHaveClass("text-body", "font-semibold");
  expect(screen.getByRole("heading", { name: "参考资料" })).toHaveClass("text-body", "font-semibold");
  expect(screen.getByText("完整维度内容")).not.toBeVisible();
  await userEvent.click(screen.getByText("查看完整领域背景"));
  expect(screen.getByText("完整维度内容")).toBeVisible();
  expect(screen.getByRole("heading", { name: "研究维度" })).toHaveClass("text-body", "font-semibold");
  await userEvent.click(screen.getByRole("button", { name: "1. 来源" }));
  rerender(tree(true));
  expect(screen.getByRole("dialog", { name: "参考资料" })).toBeVisible();
});
