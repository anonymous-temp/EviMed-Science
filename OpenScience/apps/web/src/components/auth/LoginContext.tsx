import { CheckCircle2 } from "lucide-react";

const FOREST_ROWS = [
  { study: "DAPA-HF", year: "2019", low: 19, mid: 37, high: 58, value: "0.74 (0.65–0.85)" },
  { study: "EMPEROR-Reduced", year: "2020", low: 19, mid: 38, high: 60, value: "0.75 (0.65–0.86)" },
  { study: "DELIVER", year: "2022", low: 35, mid: 52, high: 71, value: "0.82 (0.73–0.92)" },
] as const;

const PILLARS = [
  { index: "01", title: "证据检索", detail: "多库权威文献与指南原文定位" },
  { index: "02", title: "数据分析", detail: "效应量计算与统计代码复现" },
  { index: "03", title: "文稿写作", detail: "结构化综述与规范引文同步" },
] as const;

/** Editorial showcase presenting EviMed Science's clinical evidence synthesis workflow. */
export function LoginContext() {
  return (
    <div className="auth-context">
      <div className="auth-hero-copy">
        <h2 className="auth-hero-title">
          <span>从一个临床问题，</span>
          <span className="auth-hero-title-accent">到一份可溯源的成果。</span>
        </h2>
        <p className="auth-hero-subtitle">
          连接权威医学文献检索、统计分析与结构化写作，让每一条科研结论直达原始证据。
        </p>
      </div>

      <div className="auth-showcase" role="img" aria-label="循证医学证据综合与森林图分析工作区概览">
        <div className="auth-evidence-card">
          <div className="auth-evidence-header">
            <div className="auth-evidence-heading">
              <span className="auth-evidence-beacon" aria-hidden="true" />
              <span className="auth-evidence-topic">SGLT2 抑制剂 · 心衰合并 T2DM 证据综合</span>
            </div>
            <span className="auth-evidence-grade">1A 级证据</span>
          </div>

          <div className="auth-forest">
            <div className="auth-forest-head" aria-hidden="true">
              <span>纳入研究</span>
              <span className="auth-forest-axis-label">效应量 HR (95% CI)</span>
              <span className="auth-forest-val-head">估计值</span>
            </div>

            <div className="auth-forest-body" aria-hidden="true">
              {FOREST_ROWS.map((row) => (
                <div key={row.study} className="auth-forest-row">
                  <div className="auth-forest-study">
                    <span className="auth-forest-name">{row.study}</span>
                    <span className="auth-forest-year">{row.year}</span>
                  </div>
                  <div className="auth-forest-plot">
                    <span className="auth-forest-ci" style={{ left: `${row.low}%`, width: `${row.high - row.low}%` }} />
                    <span className="auth-forest-square" style={{ left: `${row.mid}%` }} />
                  </div>
                  <span className="auth-forest-value tabular-nums">{row.value}</span>
                </div>
              ))}

              <div className="auth-forest-row auth-forest-row--pooled">
                <div className="auth-forest-study">
                  <span className="auth-forest-name">随机效应汇总</span>
                </div>
                <div className="auth-forest-plot">
                  <span className="auth-forest-diamond" style={{ left: "31%", width: "23%" }} />
                </div>
                <span className="auth-forest-value tabular-nums">0.77 (0.71–0.83)</span>
              </div>
            </div>
          </div>

          <div className="auth-evidence-metrics" aria-hidden="true">
            <div className="auth-metric-cell">
              <span className="auth-metric-label">纳入研究</span>
              <strong className="auth-metric-value tabular-nums">14 项 RCT</strong>
            </div>
            <div className="auth-metric-cell">
              <span className="auth-metric-label">总样本量</span>
              <strong className="auth-metric-value tabular-nums">32,480 例</strong>
            </div>
            <div className="auth-metric-cell">
              <span className="auth-metric-label">异质性 I²</span>
              <strong className="auth-metric-value tabular-nums">12.4%</strong>
            </div>
          </div>
        </div>

        <div className="auth-proof-card" aria-hidden="true">
          <div className="auth-proof-main">
            <CheckCircle2 size={16} className="auth-proof-icon" />
            <span className="auth-proof-text">主要终点风险下降 23%（p &lt; 0.001），已关联全文引文</span>
          </div>
          <div className="auth-proof-sources">
            <span>NEJM</span>
            <span>Lancet</span>
            <span>ESC 指南</span>
          </div>
        </div>
      </div>

      <div className="auth-pillars">
        {PILLARS.map((item) => (
          <div key={item.index} className="auth-pillar">
            <div className="auth-pillar-top">
              <span className="auth-pillar-index tabular-nums">{item.index}</span>
              <span className="auth-pillar-title">{item.title}</span>
            </div>
            <p className="auth-pillar-detail">{item.detail}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
