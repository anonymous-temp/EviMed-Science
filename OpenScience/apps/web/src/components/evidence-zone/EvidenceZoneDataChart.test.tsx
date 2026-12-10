import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SVGRenderer } from "echarts/renderers";
import { echarts, registerCharts } from "@/components/charts/echartsBase";
import { EvidenceZoneDataChart, evidenceChartOption } from "./EvidenceZoneDataChart";
import type { ZoneRecord } from "@/lib/evimedEvidenceZoneClient";

function draw(value: ZoneRecord) {
  registerCharts(); echarts.use([SVGRenderer]);
  const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 640, height: 280 });
  try { chart.setOption({ ...evidenceChartOption(value), animation: false }); return chart.renderToSVGString(); }
  finally { chart.dispose(); }
}

it("renders the actual gauge and radar series through the registered ECharts modules", () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(draw({ series: [{ type: "gauge", data: [{ name: "Success rate", value: 72 }] }] })).toContain("Success rate");
    expect(draw({ radar: { indicator: [{ name: "Rigor", max: 5 }, { name: "Relevance", max: 5 }, { name: "Novelty", max: 5 }] }, series: [{ name: "Appraisal", type: "radar", data: [{ value: [4, 5, 3], name: "Evidence" }] }] })).toContain("Rigor");
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(/not imported|used but/i);
  } finally { errors.mockRestore(); }
});

it("supports supplied containLabel grids without an unregistered legacy-feature warning", () => {
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const svg = draw({ grid: { containLabel: true }, xAxis: { type: "category", data: ["Control", "Treatment"] }, yAxis: { type: "value" }, series: [{ type: "bar", data: [12, 18] }] });
    expect(svg).toContain("Treatment");
    expect(warnings.mock.calls.flat().join(" ")).not.toMatch(/LegacyGridContainLabel|not imported/);
  } finally { warnings.mockRestore(); }
});

it("keeps safe chart options and a readable alternative for a malformed chart", () => {
  const source = { title: [{ text: "Appraisal", link: "javascript:alert(1)" }], tooltip: { renderMode: "html" }, graphic: { type: "image" }, series: [{ type: "radar", name: "Evidence", data: [{ value: [4, 5, 3] }] }] };
  expect(evidenceChartOption(source)).toMatchObject({ title: [{ text: "Appraisal" }], tooltip: { renderMode: "richText" } });
  expect(evidenceChartOption(source)?.graphic).toBeUndefined();
  expect(source.graphic).toBeDefined();
  render(<EvidenceZoneDataChart value={{ ...source, formatter: () => "not JSON" }} />);
  expect(screen.getByText("图表暂时无法显示，可查看下方数据。")).toBeInTheDocument();
  expect(screen.getByText(/\[4,5,3\]/)).toBeVisible();
  expect(screen.getByText("Appraisal · 查看数据").closest("details")).toHaveAttribute("open");
});
