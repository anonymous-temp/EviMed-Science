import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { capabilityTitle } from "./researchAgentUi";

// The run ledger names a capability by id only; a capability without a Chinese title would print its id.
// This walks the real package directory so a new capability cannot ship unnamed.
const capabilitiesDir = path.resolve(__dirname, "../../../../capabilities");

function publicCapabilityIds(): string[] {
  const ids: string[] = [];
  for (const entry of readdirSync(capabilitiesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = readFileSync(path.join(capabilitiesDir, entry.name, "capability.yaml"), "utf8");
    const id = manifest.match(/^id:\s*(\S+)\s*$/m)?.[1];
    if (!id) throw new Error(`${entry.name}/capability.yaml has no id`);
    if (/^visibility:\s*internal\s*$/m.test(manifest)) continue;
    ids.push(id);
  }
  return ids.sort();
}

describe("capabilityTitle", () => {
  it("names every public capability in Chinese", () => {
    const ids = publicCapabilityIds();
    // Prove the walk walked: a broken path would yield [] and pass vacuously.
    expect(ids.length).toBeGreaterThanOrEqual(15);
    expect(ids).toContain("adr-analysis");
    expect(ids.filter((id) => !/[一-鿿]/.test(capabilityTitle(id) ?? ""))).toEqual([]);
  });

  it("has no name for an unknown id, so the caller decides how to show it", () => {
    expect(capabilityTitle("not-a-capability")).toBeNull();
    expect(capabilityTitle(null)).toBeNull();
  });
});
