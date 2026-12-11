import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apiClient";

const mocks = vi.hoisted(() => ({
  putWebResearchSession: vi.fn(),
  getWebResearchSession: vi.fn(),
}));

vi.mock("@/lib/apiClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apiClient")>()),
  putWebResearchSession: mocks.putWebResearchSession,
  getWebResearchSession: mocks.getWebResearchSession,
}));

import { bindConversationCapability, conversationCapability, newResearchSessionId } from "./dispatch";

const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.putWebResearchSession.mockImplementation(async (sessionId: string, selection: object) => ({ sessionId, ...selection }));
});

describe("session ids", () => {
  it("are accepted by both the control plane and the frame, and never repeat", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newResearchSessionId()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(SAFE_ID);
      expect(id).toMatch(/^[A-Za-z0-9_-]{1,160}$/);
    }
  });
});

// UX-22: the shell no longer has a start path of its own; the conversation's composer is the only one.
describe("UX-22 the retired start path", () => {
  it("exports no dispatch helper", async () => {
    const module = await import("./dispatch");
    for (const name of ["dispatchResearch", "rerouteRun", "capabilityTarget"]) expect(name in module, name).toBe(false);
  });
});

describe("conversation binding", () => {
  it("keeps the conversation when it has no tool yet, and starts a fresh one when it already has another", async () => {
    mocks.getWebResearchSession.mockImplementation(async (sessionId: string) => (
      sessionId === "web-bound" ? { sessionId, mode: "specialist", agentId: "peer-review", agentVersion: "1.0.0" } : null));

    // An unbound conversation takes the tool where it is.
    const kept = await bindConversationCapability("web-blank", { agentId: "adr-analysis", agentVersion: "1.0.0" });
    expect(kept).toEqual({ sessionId: "web-blank", rebound: false });
    expect(mocks.putWebResearchSession).toHaveBeenCalledWith("web-blank", { mode: "specialist", agentId: "adr-analysis", agentVersion: "1.0.0" });

    // One that already runs another tool cannot be edited, so it is a new one.
    const moved = await bindConversationCapability("web-bound", { agentId: "adr-analysis", agentVersion: "1.0.0" });
    expect(moved.rebound).toBe(true);
    expect(moved.sessionId).not.toBe("web-bound");

    // Asking for the tool it already runs changes nothing.
    mocks.putWebResearchSession.mockClear();
    expect(await bindConversationCapability("web-bound", { agentId: "peer-review", agentVersion: "1.0.0" })).toEqual({ sessionId: "web-bound", rebound: false });
    expect(mocks.putWebResearchSession).not.toHaveBeenCalled();
  });

  it("clears a bound tool into a fresh unrecorded session so the next pick binds in-place", async () => {
    mocks.getWebResearchSession.mockResolvedValue({ sessionId: "web-bound", mode: "specialist", agentId: "peer-review", agentVersion: "1.0.0" });
    const cleared = await bindConversationCapability("web-bound", null);
    expect(cleared.rebound).toBe(true);
    expect(cleared.sessionId).not.toBe("web-bound");
    expect(mocks.putWebResearchSession).not.toHaveBeenCalled();
  });

  it("starts a clean conversation when the control plane refuses the change", async () => {
    mocks.getWebResearchSession.mockResolvedValue(null);
    mocks.putWebResearchSession
      .mockRejectedValueOnce(new WebApiError("conflict", { status: 409, code: "research_session_identity_conflict" }))
      .mockImplementation(async (sessionId: string, selection: object) => ({ sessionId, ...selection }));
    const result = await bindConversationCapability("web-old", { agentId: "adr-analysis", agentVersion: "1.0.0" });
    expect(result.rebound).toBe(true);
    expect(result.sessionId).not.toBe("web-old");
  });
});

// UX-6c / A3: a pick in a conversation whose binding the host already confirmed is one write.
describe("UX-6c a pick the host can place without reading", () => {
  it("issues exactly one PUT and reads nothing when the confirmed binding is handed over", async () => {
    const result = await bindConversationCapability("web-blank", { agentId: "peer-review", agentVersion: "1.0.0" }, { capabilityId: null });
    expect(result).toEqual({ sessionId: "web-blank", rebound: false });
    expect(mocks.putWebResearchSession).toHaveBeenCalledTimes(1);
    expect(mocks.getWebResearchSession).not.toHaveBeenCalled();
  });

  it("property: with a confirmed binding no read is ever made, whatever the pick", async () => {
    let seed = 20261211;
    const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
    for (let index = 0; index < 250; index += 1) {
      mocks.getWebResearchSession.mockClear();
      mocks.putWebResearchSession.mockClear();
      const tools = ["peer-review", "meta-analysis", "adr-analysis", null];
      const confirmed = tools[Math.floor(next() * tools.length)];
      const wanted = tools[Math.floor(next() * tools.length)];
      const session = next() < 0.2 ? null : `web-${Math.floor(next() * 1e6)}`;
      const result = await bindConversationCapability(session, wanted ? { agentId: wanted, agentVersion: "1.0.0" } : null, { capabilityId: confirmed });
      expect(mocks.getWebResearchSession, `case ${index}`).not.toHaveBeenCalled();
      expect(mocks.putWebResearchSession.mock.calls.length, `case ${index}`).toBeLessThanOrEqual(1);
      // Same tool as confirmed: the conversation stays; a different one on a used conversation is a new one.
      if (session && confirmed === wanted) expect(result, `case ${index}`).toEqual({ sessionId: session, rebound: false });
    }
  });
});

// UX-8: a conversation that could not be read is not a conversation without a tool.
describe("UX-8 reading one conversation's tool", () => {
  it("reads the one session and gives the tool of a bound one", async () => {
    mocks.getWebResearchSession.mockResolvedValue({ sessionId: "web-1", mode: "specialist", agentId: "peer-review", agentVersion: "1.0.0" });
    await expect(conversationCapability("web-1")).resolves.toBe("peer-review");
    mocks.getWebResearchSession.mockResolvedValue(null);
    await expect(conversationCapability("web-2")).resolves.toBeNull();
  });

  it("rejects when the read failed instead of answering 'no tool'", async () => {
    mocks.getWebResearchSession.mockRejectedValue(new WebApiError("down", { status: 503, code: null }));
    await expect(conversationCapability("web-1")).rejects.toBeInstanceOf(WebApiError);
  });
});
