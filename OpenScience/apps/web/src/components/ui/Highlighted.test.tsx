// UX-search-highlight: each word of the query that occurs in the text is marked, whatever its case; no query marks nothing.
import { render } from "@testing-library/react";
import fc from "fast-check";
import { expect, it } from "vitest";
import { Highlighted } from "./Highlighted";

it("keeps the text whole and marks exactly the words searched for", () => {
  let generated = 0;
  fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 40 }), fc.stringMatching(/^[a-z]{2,6}$/), (text, word) => {
    generated += 1;
    const { container, unmount } = render(<p><Highlighted text={`${text}${word.toUpperCase()}${text}`} query={word} /></p>);
    expect(container.textContent).toBe(`${text}${word.toUpperCase()}${text}`);
    for (const mark of container.querySelectorAll("mark")) expect(mark.textContent?.toLowerCase()).toBe(word);
    expect(container.querySelectorAll("mark").length).toBeGreaterThanOrEqual(1);
    unmount();
  }), { numRuns: 200 });
  expect(generated).toBe(200);
  const { container } = render(<p><Highlighted text="阿司匹林" query="" /></p>);
  expect(container.querySelector("mark")).toBeNull();
});
