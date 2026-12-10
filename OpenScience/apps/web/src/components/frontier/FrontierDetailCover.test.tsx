import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FrontierDetailCover } from "./FrontierDetailCover";

describe("detail cover recovery", () => {
  it("uses the supplied photograph and removes the cover if it cannot load", () => {
    const { container } = render(<FrontierDetailCover identity="article" lane="guideline" thumb={{ id: "article-cover", url: "https://example.com/article.webp", width: 1200, height: 800, alt: "Article cover" }} />);
    const original = container.querySelector("img")!;
    expect(original).toHaveAttribute("src", "https://example.com/article.webp");
    expect(original).toHaveAttribute("alt", "");
    expect(screen.queryByText("主题配图")).toBeNull();
    fireEvent.error(original);
    expect(container).toBeEmptyDOMElement();
  });

  it("omits a cover when the API supplies no images", () => {
    const { container } = render(<FrontierDetailCover identity="article" lane="guideline" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("tries remaining API media once after a thumbnail fails, then removes the cover", () => {
    const thumb = { id: "thumb", url: "/api/frontier/media/thumb", width: 1200, height: 800, alt: null };
    const media = { id: "body", url: "/api/frontier/media/body", width: 800, height: 600, alt: null };
    const { container } = render(<FrontierDetailCover identity="article" thumb={thumb} media={[thumb, media]} />);
    expect(container.querySelector("img")).toHaveAttribute("src", thumb.url);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toHaveAttribute("src", media.url);
    fireEvent.error(container.querySelector("img")!);
    expect(container).toBeEmptyDOMElement();
  });

  it("tries a different source image when the reading route changes", () => {
    const { container, rerender } = render(<FrontierDetailCover identity="first" thumb={{ id: "first-cover", url: "https://example.com/first.webp", width: 1200, height: 800, alt: "First article cover" }} />);
    fireEvent.error(container.querySelector("img")!);
    rerender(<FrontierDetailCover identity="second" thumb={{ id: "second-cover", url: "https://example.com/second.webp", width: 1200, height: 800, alt: "Second article cover" }} />);
    expect(container.querySelector("img")).toHaveAttribute("src", "https://example.com/second.webp");
    expect(screen.queryByText("主题配图")).toBeNull();
  });

});
