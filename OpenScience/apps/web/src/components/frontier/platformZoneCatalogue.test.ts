import { describe, expect, it } from "vitest";
import { zone } from "./zone/__fixtures__/zones";
import { buildZoneDefinition, directoryEntriesForZone, PLATFORM_ZONE_CATALOGUE, PLATFORM_ZONE_TERMS } from "./platformZoneCatalogue";

const empty = { specialties: [], keywords: [], scope: "", title: "围术期登记" };
const associations = (fields: Record<string, unknown>) => directoryEntriesForZone(zone({ ...empty, ...fields }));

describe("platform zone directory associations", () => {
  it("prefers the existing specialty label and distinguishes clinical topics from verified codes", () => {
    const rows = directoryEntriesForZone(zone({ keywords: ["T2DM"], title: "2 型糖尿病治疗" }));
    const specialty = rows.find(({ entry }) => entry.id === "specialty-endocrinology");
    expect(specialty?.reason).toContain("现有专科标签");
    expect(rows.find(({ entry }) => entry.id === "disease-diabetes")).toMatchObject({ entry: { code: null, verified: false }, reason: expect.stringContaining("现有标题主题") });
    expect(PLATFORM_ZONE_CATALOGUE.find(entry => entry.kind === "extension")).toMatchObject({ code: null, note: expect.stringContaining("03.07") });
  });

  it.each([["T2D", "diabetes"], ["T2DM", "diabetes"], ["2 型糖尿病", "diabetes"], ["NSCLC", "lung-cancer"], ["肺癌", "lung-cancer"], ["HFrEF", "heart-failure"], ["心衰", "heart-failure"]])("reads %s as a public topic", (name, key) => {
    expect(associations({ keywords: [name] })).toEqual(expect.arrayContaining([expect.objectContaining({ entry: expect.objectContaining({ matchKey: key }), reason: expect.stringContaining("现有关键词") })]));
  });

  it("keeps excluded topics, parts of identifiers and unknown specialties out of the directory", () => {
    expect(associations({ scope: "不纳入肺癌；不包括心衰", keywords: ["AT2DM1", "HFrEF_trial"], specialties: [{ key: "diabetes", label: "未识别" }] })).toEqual([]);
    expect(associations({ keywords: ["GLP-1"] }).some(({ entry }) => entry.kind === "extension")).toBe(false);
    expect(associations({ title: "GLP-1 治疗", keywords: ["肥胖"], scope: "成人肥胖人群" }).some(({ entry }) => entry.kind === "extension")).toBe(true);
  });

  it.each(["他汀类药物与动脉粥样硬化", "SGLT2 抑制剂治疗心力衰竭"])("does not classify %s by diabetes mentioned only in scope", title => {
    const rows = associations({
      title, keywords: [], specialties: [{ key: "cardiology", label: "心血管" }],
      scope: "研究心血管治疗的获益，包含 2 型糖尿病合并患者及 GLP-1 在肥胖人群中的对照背景。",
    });
    expect(rows.some(({ entry }) => entry.id === "specialty-cardiology")).toBe(true);
    expect(rows.some(({ entry }) => ["endocrinology", "diabetes", "obesity"].includes(entry.matchKey))).toBe(false);
  });

  it("leaves scope-only topics unmapped when primary fields have no catalogue match", () => {
    expect(associations({ scope: "2 型糖尿病、肺癌、心力衰竭和 GLP-1 肥胖治疗" })).toEqual([]);
  });

  it.each([
    ["neurology", "specialty-neurology", "03.03"],
    ["respiratory", "specialty-respiratory", "03.01"],
    ["hematology", "specialty-hematology", "03.05"],
    ["nephrology", "specialty-nephrology", "03.06"],
    ["dermatology", "specialty-dermatology", "13"],
    ["radiology", "specialty-radiology", "32"],
    ["pharmacy", "discipline-pharmacy", "350"],
    ["infectious-disease", "discipline-infectious-disease", "3202455"],
  ])("retains the existing %s specialty through its checked catalogue association", (key, id, code) => {
    const rows = associations({ specialties: [{ key, label: key }] });
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ entry: expect.objectContaining({ id, code, verified: true }) })]));
  });

  it.each([
    ["人工智能辅助卒中诊疗", "disease-stroke", "specialty-neurology"],
    ["SGLT2 抑制剂治疗慢性肾脏病", "disease-chronic-kidney-disease", "specialty-nephrology"],
    ["JAK 抑制剂治疗特应性皮炎", "disease-atopic-dermatitis", "specialty-dermatology"],
    ["慢阻肺吸入治疗与急性加重", "disease-copd", "specialty-respiratory"],
    ["HER2 ADC 治疗乳腺癌", "disease-breast-cancer", "specialty-oncology"],
    ["CAR-T 治疗血液肿瘤", "disease-hematologic-malignancy", "specialty-hematology"],
    ["脓毒症抗菌药物治疗策略", "disease-sepsis", "discipline-infectious-disease"],
  ])("classifies the primary topic of %s without requiring source-only metadata", (title, disease, clinical) => {
    const rows = directoryEntriesForZone({ title, keywords: [], specialties: [] });
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ entry: expect.objectContaining({ id: disease, code: null, verified: false }) }),
      expect.objectContaining({ entry: expect.objectContaining({ id: clinical, verified: true }) }),
    ]));
  });

  it("does not infer a diabetes subtype, a transmissible infection or a specific critical-care department", () => {
    const diabetes = associations({ title: "胰岛素治疗糖尿病", scope: "以 2 型糖尿病为主" });
    expect(diabetes.some(({ entry }) => entry.id === "disease-diabetes-general")).toBe(true);
    expect(diabetes.some(({ entry }) => entry.id === "disease-diabetes")).toBe(false);
    const infection = associations({ title: "脓毒症", specialties: [{ key: "infectious-disease", label: "感染" }] });
    expect(infection.some(({ entry }) => entry.id === "specialty-transmissible-disease")).toBe(false);
    const critical = associations({ specialties: [{ key: "critical-care", label: "急诊与重症" }] });
    expect(critical.map(({ entry }) => entry.id)).toEqual(["extension-critical-care"]);
    expect(critical[0].entry).toMatchObject({ code: null, verified: false });
  });

  it("does not classify new diseases through background, exclusions or identifier substrings", () => {
    expect(associations({ scope: "背景包括卒中、慢阻肺和脓毒症", keywords: ["排除房颤", "不纳入乳腺癌", "CKD_trial", "XHCM1"] })).toEqual([]);
  });

  it("preserves saved definitions and only expands equivalent names in a public preview", () => {
    const publicZone = zone({ keywords: ["NSCLC", "2 型糖尿病"] });
    const synthesized = buildZoneDefinition(publicZone)!;
    expect(synthesized.type).toBe(publicZone.type);
    expect(synthesized.scope).toBe(publicZone.scope);
    expect(synthesized.include).toContain(publicZone.title);
    expect(synthesized.keywords[0].terms).toContain("非小细胞肺癌");
    expect(synthesized.keywords[0].terms).not.toContain("肺癌");
    expect(synthesized.keywords[1].terms).toContain("T2DM");
    expect(PLATFORM_ZONE_TERMS.find(term => term.name === "非小细胞肺癌")?.parent).toBe("肺癌");
    expect(buildZoneDefinition({ ...publicZone, definition: synthesized, type: null })).toBe(synthesized);
    expect(buildZoneDefinition({ ...publicZone, type: null })).toBeNull();
    expect(buildZoneDefinition({ ...publicZone, keywords: [] })).toBeNull();
    expect(buildZoneDefinition({ ...publicZone, scope: "" })).toBeNull();
  });
});
