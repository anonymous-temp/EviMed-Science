import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EvimedSearchFilters } from "@/lib/evimedSearchClient";
import { EvimedSearchLanguageFilter } from "./EvimedSearchLanguageFilter";

afterEach(cleanup);

type Patch = Record<string, string | null>;

function SynchronizedControls({ onChange }: { onChange(patch: Patch): void }) {
  const [language, setLanguage] = useState<EvimedSearchFilters["language"]>("");
  const change = (patch: Patch) => {
    onChange(patch);
    setLanguage(patch.language === "zh" || patch.language === "en" ? patch.language : "");
  };
  return <>
    <EvimedSearchLanguageFilter filters={{ language }} onChange={change} />
    <EvimedSearchLanguageFilter filters={{ language }} onChange={change} label="完整筛选中的语言" />
  </>;
}

describe("catalogue language filter", () => {
  it("names all three language choices and makes only the selected radio tabbable", () => {
    render(<EvimedSearchLanguageFilter filters={{ language: "en" }} onChange={vi.fn()} />);
    const group = screen.getByRole("radiogroup", { name: "语言筛选" });
    expect(within(group).getAllByRole("radio")).toHaveLength(3);
    expect(within(group).getByRole("radio", { name: "不限" })).toHaveAttribute("aria-checked", "false");
    expect(within(group).getByRole("radio", { name: "中文" })).toHaveAttribute("aria-checked", "false");
    expect(within(group).getByRole("radio", { name: "英文" })).toHaveAttribute("aria-checked", "true");
    expect(within(group).getByRole("radio", { name: "英文" })).toHaveAttribute("tabindex", "0");
    expect(within(group).getByRole("radio", { name: "中文" })).toHaveAttribute("tabindex", "-1");
    expect(within(group).getByRole("radio", { name: "不限" })).toHaveAttribute("tabindex", "-1");
  });

  it("keeps both controls synchronized when keyboard or pointer selection changes the language", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<SynchronizedControls onChange={onChange} />);
    const quick = screen.getByRole("radiogroup", { name: "语言筛选" });
    const complete = screen.getByRole("radiogroup", { name: "完整筛选中的语言" });
    within(quick).getByRole("radio", { name: "不限" }).focus();

    await user.keyboard("{ArrowRight}");
    expect(onChange).toHaveBeenLastCalledWith({ language: "zh", page: null, jcrPartition: null });
    expect(within(quick).getByRole("radio", { name: "中文" })).toHaveFocus();
    expect(within(complete).getByRole("radio", { name: "中文" })).toHaveAttribute("aria-checked", "true");

    await user.keyboard("{ArrowRight}");
    expect(onChange).toHaveBeenLastCalledWith({ language: "en", page: null });
    expect(within(quick).getByRole("radio", { name: "英文" })).toHaveFocus();
    expect(within(complete).getByRole("radio", { name: "英文" })).toHaveAttribute("aria-checked", "true");

    await user.click(within(complete).getByRole("radio", { name: "不限" }));
    expect(onChange).toHaveBeenLastCalledWith({ language: null, page: null, jcrPartition: null });
    expect(within(quick).getByRole("radio", { name: "不限" })).toHaveAttribute("aria-checked", "true");
    expect(within(complete).getByRole("radio", { name: "不限" })).toHaveFocus();
  });

  it("does not request an update for an already selected choice or a keyboard jump to it", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<EvimedSearchLanguageFilter filters={{ language: "zh" }} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "中文" }));
    expect(onChange).not.toHaveBeenCalled();

    rerender(<EvimedSearchLanguageFilter filters={{}} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "不限" }));
    fireEvent.keyDown(screen.getByRole("radiogroup", { name: "语言筛选" }), { key: "Home" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each(["impact-high", "impact-low"] as const)("clears the English-only partition and %s sort together", async (sort) => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<EvimedSearchLanguageFilter filters={{ language: "en", sort }} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "中文" }));
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith({ language: "zh", page: null, jcrPartition: null, sort: null });
  });

  it.each(["comprehensive", "relevance", "newest", "oldest"] as const)("preserves the valid %s sort and unrelated filters when leaving English", async (sort) => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    const filters: EvimedSearchFilters = { language: "en", sort, words: "insulin", startYear: 2020, endYear: 2025,
      smallJcr: 5, bidJcr: 15, jcrPartition: ["Q1"], articleType: ["Review"] };
    render(<EvimedSearchLanguageFilter filters={filters} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "不限" }));
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith({ language: null, page: null, jcrPartition: null });
    expect(filters).toEqual({ language: "en", sort, words: "insulin", startYear: 2020, endYear: 2025,
      smallJcr: 5, bidJcr: 15, jcrPartition: ["Q1"], articleType: ["Review"] });
  });

  it("switches to English without clearing unrelated filters or the current sort", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<EvimedSearchLanguageFilter filters={{ language: "zh", sort: "newest" }} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "英文" }));
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith({ language: "en", page: null });
  });

  it("reflects committed history changes without issuing a new update", () => {
    const onChange = vi.fn();
    const { rerender } = render(<EvimedSearchLanguageFilter filters={{ language: "en" }} onChange={onChange} />);
    rerender(<EvimedSearchLanguageFilter filters={{ language: "zh" }} onChange={onChange} />);
    expect(screen.getByRole("radio", { name: "中文" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "英文" })).toHaveAttribute("aria-checked", "false");
    rerender(<EvimedSearchLanguageFilter filters={{ language: "" }} onChange={onChange} />);
    expect(screen.getByRole("radio", { name: "不限" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "中文" })).toHaveAttribute("aria-checked", "false");
    expect(onChange).not.toHaveBeenCalled();
  });
});
