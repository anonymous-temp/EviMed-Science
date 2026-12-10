import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FrontierSourceAvatar } from "./FrontierSourceAvatar";

describe("publisher identity", () => {
  it.each(["自然 Nature", "Nature Mental Health"])("uses the site's own icon for %s", name => {
    const { container } = render(<FrontierSourceAvatar source={{ name }} />);
    expect(container.querySelector("img")).toHaveAttribute("src", "/images/sources/nature.png");
  });
  it("links the intact ANSM mark to the agency homepage and recovers if it fails", () => {
    const { container } = render(<FrontierSourceAvatar source={{ name: "法国 ANSM" }} />);
    const link = screen.getByRole("link", { name: "法国 ANSM 官网" });
    expect(link).toHaveAttribute("href", "https://ansm.sante.fr/");
    const icon = link.querySelector("img")!;
    expect(icon).toHaveAttribute("src", "/images/sources/ansm.png");
    fireEvent.error(icon);
    expect(container).toBeEmptyDOMElement();
  });
  it("uses only verified displayed brands and never guesses from a retrieval stream", () => {
    const source = { name: "Nature", id: "pubmed-cardiology", homepage: "https://pubmed.ncbi.nlm.nih.gov/" };
    const { container, rerender } = render(<FrontierSourceAvatar source={source} />);
    expect(container.querySelector("img")).toHaveAttribute("src", "/images/sources/nature.png");
    rerender(<FrontierSourceAvatar source={{ ...source, name: "Nature Medicine" }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<FrontierSourceAvatar source={{ name: "同花顺财经" }} name="独立作者" />);
    expect(container).toBeEmptyDOMElement();
  });
  it("removes the failed icon and can display a different source afterwards", () => {
    const { container, rerender } = render(<FrontierSourceAvatar source={{ name: "同花顺财经" }} />);
    fireEvent.error(container.querySelector("img")!);
    expect(container).toBeEmptyDOMElement();
    rerender(<FrontierSourceAvatar source={{ name: "WHO" }} />);
    expect(container.querySelector("img")).toHaveAttribute("src", "/images/sources/who.png");
  });
});
