// UX-busy-codes-from-registry (E6 #12, P05): the conversation frame waits by itself for every code the domain's recovery table names a
// short hold (`preparing`), read from that table rather than a list kept beside the frame.
import { ALL_ERROR_CODES, runtimeStartRecovery } from "@evimed/domain";
import { describe, expect, it } from "vitest";
import { PREPARING_CODES, preparingLine } from "./RuntimeUiFrame";

describe("UX-busy-codes-from-registry", () => {
  it("waits for exactly the codes the registry says are a hold, and every admission-busy code is one", () => {
    const codes = ALL_ERROR_CODES as readonly string[];
    expect(codes.length).toBeGreaterThan(200);
    for (const code of codes) expect(PREPARING_CODES.has(code), code).toBe(runtimeStartRecovery(code) === "preparing");
    for (const code of ["plugin_apply_in_progress", "memory_source_cleanup_busy", "memory_context_publication_busy", "runtime_prompt_admission_busy"]) {
      expect(PREPARING_CODES.has(code), code).toBe(true);
    }
  });

  it("says a plain line for each, never an internal name", () => {
    expect(PREPARING_CODES.size).toBeGreaterThanOrEqual(4);
    for (const code of PREPARING_CODES) {
      const line = preparingLine(code);
      expect(line).toMatch(/^正在/);
      expect(line).not.toMatch(/[a-z_]{4,}/);
    }
  });
});
