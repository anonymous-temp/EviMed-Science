import { afterEach, expect, it, vi } from "vitest";
import { peekEvidenceCardReturn, saveEvidenceCardReturn, takeEvidenceCardReturn, type EvidenceCardReturnSnapshot } from "./evidenceCardReturnCache";
import { WEB_SESSION_ENDED_EVENT } from "./sessionLifecycle";

const snapshot = { taskId: "task-1", card: { id: "card-1" }, detail: { id: "card-1" }, style: "wechat", imageIndex: 1, scrollTop: 300 } as EvidenceCardReturnSnapshot;
afterEach(() => { window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)); vi.useRealTimers(); });
it("restores only the matching card once, survives long reading, and clears at session boundaries", () => {
  vi.useFakeTimers();
  saveEvidenceCardReturn(snapshot);
  expect(peekEvidenceCardReturn("other")).toBeNull();
  expect(takeEvidenceCardReturn("task-1", "other")).toBeNull();
  expect(takeEvidenceCardReturn("task-1", "card-1")).toEqual(snapshot);
  expect(peekEvidenceCardReturn("task-1")).toBeNull();
  saveEvidenceCardReturn(snapshot);
  vi.advanceTimersByTime(5 * 60_000);
  expect(peekEvidenceCardReturn("task-1")).toEqual(snapshot);
  window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT));
  expect(peekEvidenceCardReturn("task-1")).toBeNull();
});
