import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useRead } from "./useRead";

describe("useRead (review R9)", () => {
  it("a new subject forgets the previous subject's answer, so a failed read never shows another subject's data", async () => {
    const answers: Record<string, () => Promise<string[]>> = {
      a: () => Promise.resolve(["a-delivery"]),
      b: () => Promise.reject(new Error("unreadable")),
    };
    const { result, rerender } = renderHook(({ subject }: { subject: string }) => useRead(answers[subject], [subject]), { initialProps: { subject: "a" } });
    await waitFor(() => expect(result.current.state.kind).toBe("data"));
    rerender({ subject: "b" });
    await waitFor(() => expect(result.current.state.kind).toBe("failed"));
    expect(result.current.state).toMatchObject({ kind: "failed" });
    expect((result.current.state as { previous?: unknown }).previous).toBeUndefined();
  });

  it("a retry of the same subject keeps what was read beside the failure; an empty answer is not kept", async () => {
    let next: () => Promise<string[]> = () => Promise.resolve(["kept"]);
    const { result } = renderHook(() => useRead(() => next(), ["same"]));
    await waitFor(() => expect(result.current.state.kind).toBe("data"));
    next = () => Promise.reject(new Error("offline"));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.state.kind).toBe("failed"));
    expect((result.current.state as { previous?: unknown }).previous).toEqual(["kept"]);
    next = () => Promise.resolve([]);
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.state.kind).toBe("empty"));
    next = () => Promise.reject(new Error("offline"));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.state.kind).toBe("failed"));
    expect((result.current.state as { previous?: unknown }).previous).toBeUndefined();
  });
});
