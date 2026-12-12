import { useEffect, useMemo, useRef, useState } from "react";
import { Download, FileSpreadsheet, Plus, Sparkles, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Section } from "@/components/ui/Section";
import { Tag } from "@/components/ui/Tag";
import type { ZoneTrialRecord } from "@/lib/evidenceZoneWorkspaceClient";

type WorkflowStep = "goal" | "select" | "collect" | "analyze" | "report";
type EngineKey = "compare" | "matrix" | "swot" | "radar";

export interface CompetitorPriceRow {
  id: string;
  name: string;
  spec: string;
  annualPrice: string;
  nrdlStatus: string;
  clinicalNote: string;
}

const STEPS: ReadonlyArray<{ key: WorkflowStep; num: string; label: string }> = [
  { key: "goal", num: "01", label: "明确目标" },
  { key: "select", num: "02", label: "选择竞品" },
  { key: "collect", num: "03", label: "收集信息" },
  { key: "analyze", num: "04", label: "整理分析" },
  { key: "report", num: "05", label: "总结报告" },
];

const ENGINES: ReadonlyArray<{ key: EngineKey; label: string }> = [
  { key: "compare", label: "横纵向比较" },
  { key: "matrix", label: "矩阵分析" },
  { key: "swot", label: "SWOT 分析" },
  { key: "radar", label: "竞品与价格雷达" },
];

function seedFromTrials(records: readonly ZoneTrialRecord[]): CompetitorPriceRow[] {
  const names = [...new Set(records.flatMap(r => r.interventions ?? []).map(s => s.trim()).filter(Boolean))].slice(0, 4);
  return names.map((name, index) => ({
    id: `seed-${index}-${name}`,
    name,
    spec: "按说明书常规剂量",
    annualPrice: "",
    nrdlStatus: "待核对目录状态",
    clinicalNote: `${records.filter(r => r.interventions?.includes(name)).length} 项登记试验`,
  }));
}

function loadRows(zoneId: string, records: readonly ZoneTrialRecord[]): CompetitorPriceRow[] {
  try {
    const raw = window.localStorage.getItem(`evimed:competitors:${zoneId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // Ignore storage errors.
  }
  return seedFromTrials(records);
}

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * ④ 竞品分析工作台扩展套件：
 * 五步工作流 + 四种分析引擎 + 开放价格维护与 CSV 导入导出 + 学术推广材料 + 四格式报告导出。
 */
export function ZoneCompetitorSuite({
  zoneId,
  zoneTitle,
  records,
}: {
  zoneId: string;
  zoneTitle?: string;
  records: readonly ZoneTrialRecord[];
}) {
  const [step, setStep] = useState<WorkflowStep>("analyze");
  const [engine, setEngine] = useState<EngineKey>("compare");
  const [goal, setGoal] = useState(`对比“${zoneTitle || "当前专区"}”核心竞品的临床证据、医保状态与价格竞争格局`);
  const [rows, setRows] = useState<CompetitorPriceRow[]>(() => loadRows(zoneId, records));
  const [newName, setNewName] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  // Reload when the zone or the number of registered studies changes, reading the latest records without a new array re-triggering it.
  const latestRecords = useRef(records);
  latestRecords.current = records;
  useEffect(() => {
    setRows(loadRows(zoneId, latestRecords.current));
  }, [zoneId, records.length]);

  const persist = (next: CompetitorPriceRow[]) => {
    setRows(next);
    try {
      window.localStorage.setItem(`evimed:competitors:${zoneId}`, JSON.stringify(next));
    } catch {
      // Ignore storage errors.
    }
  };

  const addRow = () => {
    const name = newName.trim();
    if (!name) return;
    persist([
      ...rows,
      { id: `custom-${Date.now()}`, name, spec: "自定义规格", annualPrice: newPrice.trim(), nrdlStatus: "待确认", clinicalNote: "手工录入" },
    ]);
    setNewName("");
    setNewPrice("");
  };

  const updateRow = (id: string, patch: Partial<CompetitorPriceRow>) => {
    persist(rows.map(r => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRow = (id: string) => {
    persist(rows.filter(r => r.id !== id));
  };

  const handleCsvImport = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const parsed: CompetitorPriceRow[] = [];
    for (let i = 1; i < lines.length; i += 1) {
      const cols = lines[i].split(",").map(c => c.replace(/^"|"$/g, "").trim());
      if (!cols[0]) continue;
      parsed.push({
        id: `csv-${Date.now()}-${i}`,
        name: cols[0],
        spec: cols[1] || "—",
        annualPrice: cols[2] || "",
        nrdlStatus: cols[3] || "待确认",
        clinicalNote: cols[4] || "CSV 导入",
      });
    }
    if (parsed.length > 0) persist([...rows, ...parsed]);
  };

  const exportCsv = () => {
    const header = "竞品名称,规格剂量,年治疗费用(元),医保状态,临床与证据备注";
    const body = rows.map(r => [r.name, r.spec, r.annualPrice, r.nrdlStatus, r.clinicalNote].map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","));
    triggerDownload(`${zoneTitle || zoneId}-竞品价格表.csv`, `\uFEFF${header}\n${body.join("\n")}`, "text/csv;charset=utf-8");
  };

  const buildMarkdown = () => {
    const table = [
      "| 竞品名称 | 规格剂量 | 年治疗费用(元) | 医保状态 | 临床证据备注 |",
      "| :--- | :--- | :--- | :--- | :--- |",
      ...rows.map(r => `| ${r.name} | ${r.spec} | ${r.annualPrice || "待补充"} | ${r.nrdlStatus} | ${r.clinicalNote} |`),
    ].join("\n");
    return `# ${zoneTitle || "证据专区"} · 竞品分析报告\n\n## 1. 分析目标\n${goal}\n\n## 2. 竞品与价格矩阵\n${table}\n\n## 3. 临床试验出处\n${records.slice(0, 8).map(r => `- ${r.id}: ${r.title} (${r.url})`).join("\n")}\n`;
  };

  const exportReport = (format: "md" | "html" | "csv" | "doc") => {
    const base = `${zoneTitle || zoneId}-竞品分析报告`;
    if (format === "csv") { exportCsv(); return; }
    const md = buildMarkdown();
    if (format === "md") { triggerDownload(`${base}.md`, md, "text/markdown;charset=utf-8"); return; }
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${base}</title><style>body{font-family:system-ui,sans-serif;padding:24px;line-height:1.6}table{border-collapse:collapse;width:100%}th,td{border:1px solid lightgray;padding:8px;text-align:left}</style></head><body><h1>${base}</h1><p>${goal}</p><table><thead><tr><th>竞品名称</th><th>规格剂量</th><th>年治疗费用(元)</th><th>医保状态</th><th>临床备注</th></tr></thead><tbody>${rows.map(r => `<tr><td>${r.name}</td><td>${r.spec}</td><td>${r.annualPrice || "待补充"}</td><td>${r.nrdlStatus}</td><td>${r.clinicalNote}</td></tr>`).join("")}</tbody></table></body></html>`;
    if (format === "html") triggerDownload(`${base}.html`, html, "text/html;charset=utf-8");
    else triggerDownload(`${base}.doc`, html, "application/msword;charset=utf-8");
  };

  const promoPoints = useMemo(() => [
    { label: "产品定位", text: `聚焦“${zoneTitle || "当前专区"}”核心治疗场景，覆盖 ${rows.length} 个在管/对照品种格局。` },
    { label: "临床差异", text: `基于 ClinicalTrials.gov ${records.length} 项登记研究，支持按分期、入组规模与已报告终点逐项核对。` },
    { label: "经济性与价格", text: rows.some(r => r.annualPrice) ? `已维护 ${rows.filter(r => r.annualPrice).length} 个竞品年治疗费用，可用于参照药比值测算。` : "可在“收集信息”中补录或导入竞品价格以生成经济性话术。" },
    { label: "合规沟通话术", text: "所有临床结论均标注原始 NCT 注册号与出处链接，不作跨试验非头对头疗效排序。" },
  ], [zoneTitle, rows, records.length]);

  return (
    <Card className="zone-core-surface-card space-y-4">
      <Section level="sub" title="竞品分析五步工作流与报告导出">
        <div role="tablist" aria-label="竞品分析五步工作流" className="grid gap-2 [@container(min-width:44rem)]:grid-cols-5">
          {STEPS.map(item => {
            const active = item.key === step;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStep(item.key)}
                className={`rounded-card px-3 py-2 text-left transition-colors focus-visible:outline-focus ${
                  active ? "bg-accent-soft text-white" : "bg-surface-2 text-text-2 hover:bg-surface-3"
                }`}
              >
                <span className="font-mono text-caption text-accent">{item.num}</span>
                <p className="mt-0.5 text-caption">{item.label}</p>
              </button>
            );
          })}
        </div>

        <div className="mt-3 rounded-card border border-border bg-surface-2 p-3.5">
          {step === "goal" && (
            <div className="space-y-2">
              <Input label="本次竞品分析目标" value={goal} onChange={event => setGoal(event.target.value)} maxLength={200} />
              <p className="text-caption text-text-3">写入第 5 步的导出报告</p>
            </div>
          )}

          {(step === "select" || step === "collect") && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="w-44"><Input label="新增竞品名称" placeholder="如：德谷胰岛素" value={newName} onChange={event => setNewName(event.target.value)} /></div>
                  <div className="w-36"><Input label="年治疗费用（元）" placeholder="如：6800" value={newPrice} onChange={event => setNewPrice(event.target.value)} /></div>
                  <Button size="sm" variant="secondary" onClick={addRow}><Plus size={16} aria-hidden="true" />添加竞品</Button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input ref={fileInput} type="file" accept=".csv,text/csv" className="sr-only" onChange={e => void handleCsvImport(e.target.files?.[0])} />
                  <Button size="sm" variant="secondary" onClick={() => fileInput.current?.click()}><Upload size={16} aria-hidden="true" />CSV 导入</Button>
                  <Button size="sm" variant="secondary" onClick={exportCsv}><FileSpreadsheet size={16} aria-hidden="true" />CSV 导出</Button>
                </div>
              </div>

              <div className="overflow-x-auto rounded-card border border-faint">
                <table className="w-full border-collapse text-left text-caption">
                  <thead>
                    <tr className="bg-surface text-text-3">
                      <th className="px-3 py-2">竞品名称</th>
                      <th className="px-3 py-2">规格/剂量</th>
                      <th className="px-3 py-2">年治疗费（元）</th>
                      <th className="px-3 py-2">医保状态</th>
                      <th className="px-3 py-2">临床备注</th>
                      <th className="px-3 py-2">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(row => (
                      <tr key={row.id} className="border-t border-faint">
                        <td className="px-3 py-2 font-semibold text-white">{row.name}</td>
                        <td className="px-3 py-2"><input aria-label={`${row.name}规格`} className="w-28 rounded bg-surface px-2 py-1 text-text" value={row.spec} onChange={e => updateRow(row.id, { spec: e.target.value })} /></td>
                        <td className="px-3 py-2"><input aria-label={`${row.name}年治疗费`} className="w-24 rounded bg-surface px-2 py-1 font-mono text-text" placeholder="待填" value={row.annualPrice} onChange={e => updateRow(row.id, { annualPrice: e.target.value })} /></td>
                        <td className="px-3 py-2"><input aria-label={`${row.name}医保状态`} className="w-28 rounded bg-surface px-2 py-1 text-text" value={row.nrdlStatus} onChange={e => updateRow(row.id, { nrdlStatus: e.target.value })} /></td>
                        <td className="px-3 py-2 text-text-2">{row.clinicalNote}</td>
                        <td className="px-3 py-2"><Button size="sm" variant="text" onClick={() => removeRow(row.id)} aria-label={`移除${row.name}`}><Trash2 size={16} aria-hidden="true" /></Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {step === "analyze" && (
            <div className="space-y-3">
              <div role="group" aria-label="四种竞品分析引擎" className="flex flex-wrap gap-1.5">
                {ENGINES.map(item => (
                  <Button key={item.key} size="sm" variant={engine === item.key ? "primary" : "secondary"} onClick={() => setEngine(item.key)}>
                    {item.label}
                  </Button>
                ))}
              </div>

              {engine === "compare" && (
                <div className="grid gap-2 [@container(min-width:40rem)]:grid-cols-2">
                  {rows.slice(0, 4).map(row => (
                    <div key={row.id} className="rounded-card bg-surface p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-ui font-semibold text-white">{row.name}</span>
                        <Tag>{row.nrdlStatus}</Tag>
                      </div>
                      <p className="mt-1 text-caption text-text-2">年治疗费：{row.annualPrice ? `${row.annualPrice} 元` : "待维护"} · {row.clinicalNote}</p>
                    </div>
                  ))}
                </div>
              )}

              {engine === "matrix" && (
                <div className="overflow-x-auto rounded-card border border-faint">
                  <table className="w-full border-collapse text-left text-caption">
                    <thead><tr className="bg-surface text-text-3"><th className="px-3 py-2">维度</th>{rows.slice(0, 4).map(r => <th key={r.id} className="px-3 py-2 text-white">{r.name}</th>)}</tr></thead>
                    <tbody>
                      <tr className="border-t border-faint"><td className="px-3 py-2 text-text-3">年治疗费用</td>{rows.slice(0, 4).map(r => <td key={r.id} className="px-3 py-2 font-mono">{r.annualPrice ? `${r.annualPrice} 元` : "待维护"}</td>)}</tr>
                      <tr className="border-t border-faint"><td className="px-3 py-2 text-text-3">医保状态</td>{rows.slice(0, 4).map(r => <td key={r.id} className="px-3 py-2">{r.nrdlStatus}</td>)}</tr>
                      <tr className="border-t border-faint"><td className="px-3 py-2 text-text-3">临床登记证据</td>{rows.slice(0, 4).map(r => <td key={r.id} className="px-3 py-2">{r.clinicalNote}</td>)}</tr>
                    </tbody>
                  </table>
                </div>
              )}

              {engine === "swot" && (
                <div className="grid gap-2 [@container(min-width:40rem)]:grid-cols-2">
                  {[
                    { k: "S · 优势", d: `当前专区已汇总 ${records.length} 项注册试验，具备可溯源终点字段与原文链接。` },
                    { k: "W · 劣势", d: "部分竞品挂网价格与未公布试验结果尚需在“收集信息”步手工补充。" },
                    { k: "O · 机会", d: "结合 2027 医保调整窗口与未满足人群，可重点挖掘差异化临床价值。" },
                    { k: "T · 威胁", d: `同类在管/已上市竞品已识别 ${rows.length} 个，谈判降幅与参照药锚定压力较高。` },
                  ].map(card => (
                    <div key={card.k} className="rounded-card bg-surface p-3">
                      <p className="text-ui font-semibold text-accent">{card.k}</p>
                      <p className="mt-1 text-caption text-text-2">{card.d}</p>
                    </div>
                  ))}
                </div>
              )}

              {engine === "radar" && (
                <div className="space-y-2">
                  <p className="text-caption text-text-2">按年费用与登记数并列监测</p>
                  {rows.map(r => (
                    <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-surface px-3 py-2 text-caption">
                      <span className="font-semibold text-white">{r.name}</span>
                      <span className="text-text-2">{r.nrdlStatus} · {r.clinicalNote}</span>
                      <Tag tone={r.annualPrice ? "accent" : "neutral"}>{r.annualPrice ? `${r.annualPrice} 元/年` : "价格待填"}</Tag>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {step === "report" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-ui font-semibold text-white">
                  <Sparkles size={16} className="text-accent" aria-hidden="true" />学术推广材料与多格式报告导出
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => exportReport("html")}><Download size={16} aria-hidden="true" />HTML</Button>
                  <Button size="sm" variant="secondary" onClick={() => exportReport("md")}><Download size={16} aria-hidden="true" />Markdown</Button>
                  <Button size="sm" variant="secondary" onClick={() => exportReport("csv")}><Download size={16} aria-hidden="true" />CSV</Button>
                  <Button size="sm" variant="primary" onClick={() => exportReport("doc")}><Download size={16} aria-hidden="true" />Word</Button>
                </div>
              </div>
              <div className="grid gap-2 [@container(min-width:40rem)]:grid-cols-2">
                {promoPoints.map(item => (
                  <div key={item.label} className="rounded-card bg-surface p-3">
                    <p className="text-caption text-accent">{item.label}</p>
                    <p className="mt-1 text-caption leading-relaxed text-text-2">{item.text}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </Section>
    </Card>
  );
}
