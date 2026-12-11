// UX-nav-vocabulary (2026-12-11, information scent): one label per destination, one destination per label, no label without an object,
// distinct labels within every tablist and across the module tablists — and every check finds what it scans.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { VCR_TAB_LABELS_ZH } from "@evimed/domain";
import { describe, expect, it } from "vitest";
import { FRONTIER_VIEWS } from "@/components/frontier/FrontierViews";
import { GEO_TABS } from "@/components/geo/geoTabs";
import { VCR_TAB_ITEMS } from "@/components/vcr/vcrTabs";
import { DESTINATIONS, NAV_GROUPS, VAGUE_LABELS } from "./navigationVocabulary";

describe("UX-nav-vocabulary", () => {
  it("names each destination once and each name one destination, never with a label that names no object", () => {
    expect(DESTINATIONS.length).toBeGreaterThanOrEqual(12);
    expect(new Set(DESTINATIONS.map((entry) => entry.label)).size).toBe(DESTINATIONS.length);
    expect(new Set(DESTINATIONS.map((entry) => entry.to)).size).toBe(DESTINATIONS.length);
    for (const entry of DESTINATIONS) expect(VAGUE_LABELS, entry.label).not.toContain(entry.label);
    // A group heading is not a destination's name: 「知识库」 is a destination, 「资料与记忆」 the group it sits in.
    for (const heading of Object.values(NAV_GROUPS)) expect(DESTINATIONS.map((entry) => entry.label)).not.toContain(heading);
    expect(DESTINATIONS.find((entry) => entry.id === "home")?.label).toBe("新对话");
    expect(DESTINATIONS.find((entry) => entry.id === "extensions")?.group).toBe("workbench");
  });

  it("gives every tab of a tablist its own label, and the two module tablists share none but 总览", () => {
    const lists = { geo: GEO_TABS.map((tab) => tab.label), vcr: VCR_TAB_ITEMS.map((tab) => tab.label), frontier: FRONTIER_VIEWS.map((tab) => tab.label) };
    for (const [name, labels] of Object.entries(lists)) {
      expect(labels.length, name).toBeGreaterThanOrEqual(6);
      expect(new Set(labels).size, name).toBe(labels.length);
      for (const label of labels) expect(VAGUE_LABELS, `${name}: ${label}`).not.toContain(label);
    }
    const vcrLabels = Object.values(VCR_TAB_LABELS_ZH as Record<string, string>);
    expect(new Set(vcrLabels).size, "two 虚拟临床研究 tabs with one name").toBe(vcrLabels.length);
    expect(vcrLabels.filter((label) => lists.geo.includes(label))).toEqual(["总览"]);
    expect(lists.frontier).not.toContain("追踪");
  });

  it("finds no button in the app whose whole name is a word with no object", () => {
    const root = join(__dirname, "..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) && !path.includes("__gallery")) files.push(path);
      }
    };
    for (const dir of ["app", "components"]) walk(join(root, dir));
    expect(files.length).toBeGreaterThan(300);
    const words = VAGUE_LABELS.map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    // A select's label is read with its value (「查看：总览」), so it names its object; any other label stands alone.
    const bare = new RegExp(`<Button\\b[^>]*>\\s*(${words})\\s*</Button>|(?<!kind: "select", )label: "(${words})"`, "u");
    const offenders = files.filter((file) => bare.test(readFileSync(file, "utf8"))).map((file) => file.slice(root.length + 1));
    expect(offenders).toEqual([]);
  });
});
