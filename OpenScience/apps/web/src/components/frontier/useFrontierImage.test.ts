import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useFrontierImage } from "./useFrontierImage";

const photo = { id: "a".repeat(64), url: `/api/frontier/media/${"a".repeat(64)}`, width: 800, height: 600, alt: null };

it("retries an unavailable image once when content changes, never just because the component renders", () => {
  const { result, rerender } = renderHook(({ version }) => useFrontierImage(photo, [], version), { initialProps: { version: "1" } });
  act(() => result.current.onError());
  expect(result.current.picture).toBeNull();
  rerender({ version: "1" });
  expect(result.current.picture).toBeNull();
  rerender({ version: "2" });
  expect(result.current.picture).toEqual(photo);
  act(() => result.current.onError());
  rerender({ version: "2" });
  expect(result.current.picture).toBeNull();
});

it("uses a new candidate set without carrying over a previous set's failures", () => {
  const other = { ...photo, id: "b".repeat(64), url: `/api/frontier/media/${"b".repeat(64)}` };
  const { result, rerender } = renderHook(({ thumb }) => useFrontierImage(thumb), { initialProps: { thumb: photo } });
  act(() => result.current.onError());
  rerender({ thumb: other });
  expect(result.current.picture).toEqual(other);
  act(() => result.current.onError());
  expect(result.current.picture).toBeNull();
});
