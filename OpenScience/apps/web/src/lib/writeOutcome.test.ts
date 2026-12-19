import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BackendUnavailableError, WebApiError } from "./apiClient";
import { createRequestKey, performWrite, submitWrite, WRITE_GRADES, writeGrade, type GradedOperation } from "./writeOutcome";

/** A failure the server could answer with, and the outcome it must classify as. */
const failures = fc.oneof(
  fc.integer({ min: 400, max: 499 }).filter((status) => status !== 408).map((status) => ({ error: new WebApiError("refused", { status, code: "x" }), kind: "refused" as const })),
  fc.constantFrom(408, 500, 502, 503, 504).map((status) => ({ error: new WebApiError("server", { status, code: "x" }), kind: "unknown" as const })),
  fc.constant({ error: new WebApiError("request_timeout", { status: 0, code: "request_timeout" }), kind: "unknown" as const }),
  fc.constant({ error: new TypeError("Failed to fetch"), kind: "unknown" as const }),
  fc.constant({ error: new BackendUnavailableError("down"), kind: "refused" as const }),
);
const operations = fc.constantFrom(...(Object.keys(WRITE_GRADES) as GradedOperation[]));

describe("UX-write-three-outcomes", () => {
  it("classifies every failure as refused or unknown, and a timeout is never a refusal", async () => {
    let generated = 0;
    await fc.assert(fc.asyncProperty(failures, async ({ error, kind }) => {
      generated += 1;
      const outcome = await submitWrite(() => Promise.reject(error));
      expect(outcome.kind).toBe(kind);
    }), { numRuns: 200 });
    expect(generated).toBeGreaterThanOrEqual(200);
    expect((await submitWrite(async () => 7))).toEqual({ kind: "succeeded", value: 7 });
  });

  it("orders the page's change by grade: optimistic applies first and rolls back only on refusal; other grades apply only after success", async () => {
    let generated = 0;
    await fc.assert(fc.asyncProperty(operations, fc.option(failures, { nil: null }), async (operation, failure) => {
      generated += 1;
      const events: string[] = [];
      const outcome = await performWrite(operation, {
        write: async () => { events.push("write"); if (failure) throw failure.error; return true; },
        apply: () => events.push("apply"),
        rollback: () => events.push("rollback"),
      });
      if (writeGrade(operation) === "optimistic") {
        expect(events[0]).toBe("apply");
        expect(events.includes("rollback")).toBe(outcome.kind === "refused");
      } else {
        expect(events[0]).toBe("write");
        expect(events.includes("apply")).toBe(outcome.kind === "succeeded");
        expect(events).not.toContain("rollback");
      }
    }), { numRuns: 200 });
    expect(generated).toBeGreaterThanOrEqual(200);
  });

  it("grades the operations the owner named: irreversible waits, outward carries a key, reversible goes first", () => {
    expect(writeGrade("conversation.delete")).toBe("confirmFirst");
    expect(writeGrade("conversation.archive")).toBe("optimistic");
    expect(writeGrade("capsule.share.send")).toBe("keyed");
    expect(writeGrade("researchTeam.note")).toBe("optimistic");
    expect(Object.keys(WRITE_GRADES).length).toBeGreaterThanOrEqual(10);
  });

  it("grades every billed start as keyed: never optimistic, applied only after the server confirmed, one id across an unknown retry", async () => {
    const starts = ["dispatch.start", "engineJob.start", "researchCalculate.start"] as const;
    expect(starts.map(writeGrade)).toEqual(["keyed", "keyed", "keyed"]);
    // A positive control from the same table: a reversible write is applied before the server answers; a start must not be.
    expect(writeGrade("conversation.archive")).toBe("optimistic");
    for (const operation of starts) {
      const events: string[] = [];
      let release!: () => void;
      const pending = performWrite(operation, {
        write: () => new Promise<boolean>((resolve) => { events.push("write"); release = () => resolve(true); }),
        apply: () => events.push("apply"),
      });
      expect(events).toEqual(["write"]);
      release();
      expect((await pending).kind).toBe("succeeded");
      expect(events).toEqual(["write", "apply"]);
      const unknown = await performWrite(operation, { write: () => Promise.reject(new TypeError("Failed to fetch")), apply: () => events.push("late") });
      expect(unknown.kind).toBe("unknown");
      expect(events).not.toContain("late");
    }
    const key = createRequestKey();
    const id = key.current();
    key.settle(await submitWrite(() => Promise.reject(new TypeError("Failed to fetch"))));
    expect(key.current()).toBe(id);
  });

  it("keeps forgetting optimistic only while it is a restorable archive, and says so in the table", () => {
    expect(writeGrade("memory.forget")).toBe("optimistic");
    expect(writeGrade("memory.reject")).toBe("confirmFirst");
  });

  it("keeps one request id per intent until the write is confirmed or refused", async () => {
    const key = createRequestKey();
    const first = key.current();
    key.settle(await submitWrite(() => Promise.reject(new TypeError("Failed to fetch"))));
    expect(key.current()).toBe(first);
    key.settle(await submitWrite(async () => null));
    expect(key.current()).not.toBe(first);
    const second = key.current();
    key.settle(await submitWrite(() => Promise.reject(new WebApiError("no", { status: 422, code: "x" }))));
    expect(key.current()).not.toBe(second);
  });
});
