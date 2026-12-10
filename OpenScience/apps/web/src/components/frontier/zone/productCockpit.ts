import type { ZoneProductFact, ZoneProductProfile, ZoneProductSourceStatus } from "@/lib/evidenceZoneWorkspaceClient";
import { PRODUCT_DIMENSIONS, type ProductDimension } from "./zoneProductDimensions";

export type ProductDimensionKey = ProductDimension["key"];

export interface CockpitWingData {
  dimension: ProductDimension;
  code: string;
  status: ZoneProductSourceStatus | "available";
  totalCount: number;
  facts: ZoneProductFact[];
  latestDate: string | null;
}

export interface ProductCockpitModel {
  years: string[];
  totalFacts: number;
  filteredFacts: number;
  coveredDimensions: number;
  wings: CockpitWingData[];
}

const WING_CODES: Readonly<Record<ProductDimensionKey, string>> = {
  approvals: "REG",
  guidelines: "GUIDE",
  research: "TRIAL",
  reimbursement: "NRDL",
};

export function cockpitYearOf(date: string | null): string | null {
  if (!date) return null;
  const match = date.match(/^(\d{4})/);
  return match ? match[1] : null;
}

/**
 * Pure deterministic model for the unified Product 360 four-wing cockpit.
 * Preserves exact fact order and explicit source availability without fabricating missing records.
 */
export function buildProductCockpit(
  profile: ZoneProductProfile,
  sources?: Record<"approvals" | "guidelines" | "reimbursement", ZoneProductSourceStatus>,
  selectedYear: string | null = null,
): ProductCockpitModel {
  const yearSet = new Set<string>();
  let totalFacts = 0;
  let filteredFacts = 0;
  let coveredDimensions = 0;

  const wings: CockpitWingData[] = PRODUCT_DIMENSIONS.map((dimension) => {
    const allFacts = profile[dimension.key];
    const status: ZoneProductSourceStatus | "available" = dimension.key === "research"
      ? "available"
      : (sources?.[dimension.key] ?? "available");

    totalFacts += allFacts.length;
    if (allFacts.length > 0) coveredDimensions += 1;

    let latestDate: string | null = null;
    for (const fact of allFacts) {
      const year = cockpitYearOf(fact.date);
      if (year) yearSet.add(year);
      if (fact.date && (!latestDate || fact.date > latestDate)) latestDate = fact.date;
    }

    const facts = selectedYear
      ? allFacts.filter((fact) => cockpitYearOf(fact.date) === selectedYear)
      : allFacts;
    filteredFacts += facts.length;

    return {
      dimension,
      code: WING_CODES[dimension.key],
      status,
      totalCount: allFacts.length,
      facts,
      latestDate,
    };
  });

  const years = [...yearSet].sort((a, b) => b.localeCompare(a));

  return {
    years,
    totalFacts,
    filteredFacts,
    coveredDimensions,
    wings,
  };
}
