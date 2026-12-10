import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { frontierItemDetail, frontierItem } from "./__fixtures__/frontierItems";
import { FrontierEditorialImage } from "./FrontierEditorialImage";

it("uses an article's real thumbnail without a theme label", () => {
  const item = frontierItem({ thumb: { id: "a".repeat(64), width: 1200, height: 800, alt: "Source illustration" } });
  const { container } = render(<FrontierEditorialImage item={item} />);
  expect(container.querySelector("img")).toHaveAttribute("src", item.thumb!.url);
  expect(container.querySelector("img")).toHaveAttribute("alt", "");
  expect(screen.queryByText("主题配图")).not.toBeInTheDocument();
});

it("omits an unavailable original without inserting a theme image", () => {
  const item = frontierItem({ thumb: { id: "b".repeat(64), width: 1200, height: 800 } });
  const { container } = render(<FrontierEditorialImage item={item} />);
  fireEvent.error(container.querySelector("img")!);
  expect(container).toBeEmptyDOMElement();
});

it("leaves no cover when no API image is available", () => {
  const { container } = render(<FrontierEditorialImage identity="issue" lane="guideline" />);
  expect(container).toBeEmptyDOMElement();
});

it("uses supplied article media when there is no thumbnail", () => {
  const item = frontierItemDetail({ media: [{ id: "c".repeat(64), width: 800, height: 600 }] });
  const { container } = render(<FrontierEditorialImage item={item} />);
  expect(container.querySelector("img")).toHaveAttribute("src", item.media[0].url);
});
