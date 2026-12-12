import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { EvidenceZoneAvatar } from "./EvidenceZoneAvatar";

it("loads a same-origin provider image without repeating the adjacent title for assistive technology", () => {
  const { container } = render(<EvidenceZoneAvatar title="心血管研究" logo="/api/evimed-evidence-zone/logo/c2lnbmVkX3JlZg" />);
  const image = container.querySelector("img")!;
  expect(image).toHaveAttribute("src", "/api/evimed-evidence-zone/logo/c2lnbmVkX3JlZg");
  expect(image).toHaveAttribute("alt", "");
  expect(image).toHaveAttribute("loading", "lazy");
  expect(image).toHaveAttribute("decoding", "async");
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});

it("falls back after an image error and attempts a replacement source", () => {
  const { container, rerender } = render(<EvidenceZoneAvatar title="心血管研究" logo="/api/evimed-evidence-zone/logo/bWlzc2luZw" />);
  const slot = container.firstElementChild;
  fireEvent.error(container.querySelector("img")!);
  expect(container.querySelector("img")).toBeNull();
  expect(slot?.querySelector("svg")).toHaveAttribute("aria-label", "EviMed Science");
  expect(container.firstElementChild).toBe(slot);

  rerender(<EvidenceZoneAvatar title="心血管研究" logo="/api/evimed-evidence-zone/logo/cmVwbGFjZW1lbnQ" />);
  expect(container.querySelector("img")).toHaveAttribute("src", "/api/evimed-evidence-zone/logo/cmVwbGFjZW1lbnQ");
  expect(container.firstElementChild).toBe(slot);
});

it("loads a same-origin frontier zone logo proxy image", () => {
  const { container } = render(<EvidenceZoneAvatar title="心血管研究" logo="/api/frontier/zones/ez_abc123/logo" />);
  const image = container.querySelector("img")!;
  expect(image).toHaveAttribute("src", "/api/frontier/zones/ez_abc123/logo");
});

it.each([
  "", "javascript:alert(1)", "data:image/svg+xml,<svg/>", "https://images.example.org/logo.png",
  "//images.example.org/logo.png", "/uploads/logo.png", "/api/evimed-evidence-zone/logo/../logout",
  "/api/evimed-evidence-zone/logo/ref?url=https://example.org/logo.png",
  "/api/frontier/zones/../logout/logo", "/api/frontier/zones/ez_1/logo?x=1",
])("keeps the EviMed mark for a missing or unsupported source: %s", logo => {
  const { container } = render(<EvidenceZoneAvatar title="临床证据" logo={logo} />);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("svg")).toHaveAttribute("aria-label", "EviMed Science");
});

it("keeps an icon when both image and title are missing", () => {
  const { container } = render(<EvidenceZoneAvatar title=" " logo="" />);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("svg")).not.toBeNull();
});
