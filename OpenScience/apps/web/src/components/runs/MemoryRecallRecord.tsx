import { useState } from "react";
import { getWebConversationHistory, getWebProjectId, type WebAgentRun } from "@/lib/apiClient";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { Tag } from "@/components/ui/Tag";
import { runTitle } from "@/lib/runPresentation";

const states = { not_searched: "没有检索", empty: "检索未命中", hit: "检索有返回", incomplete: "检索记录不完整", unknown: "检索情况未知" };
const sources: Record<string, string> = { "memory-file": "记忆文件", profile: "画像", history: "原始对话", capsule: "胶囊笔记" };

function RecordedAnswer({ run }: { run: WebAgentRun }) {
  const answer = run.memoryRecall?.turn?.answer;
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!answer) return null;
  const read = async () => {
    setBusy(true);
    try {
      const history = await getWebConversationHistory(run.sessionId, getWebProjectId(), run.id);
      const message = history.messages.find(row => row.role === "assistant" && row.seq === answer.seq);
      const bytes = new TextEncoder().encode(message?.text);
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
      setText(message && digest === answer.contentHash ? message.text : "这份对话记录中没有与摘要相符的回答。");
    } catch {
      setText("暂时无法读取这条回答。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded border border-border bg-surface-1 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-all font-mono text-meta text-text-3">回答记录 #{answer.seq} · SHA-256 {answer.contentHash}</p>
        <Button variant="text" size="sm" disabled={busy} onClick={() => void read()}>{busy ? "正在读取回答" : "查看对应回答"}</Button>
      </div>
      {text && <p className="whitespace-pre-wrap rounded border border-border bg-surface p-3 text-ui text-text">{text}</p>}
    </div>
  );
}

export function MemoryRecallRecord({ runs, onClose }: { runs: readonly WebAgentRun[]; onClose: () => void }) {
  const data = runs.map(run => ({ runId: run.id, question: run.question, receipt: run.memoryRecall ?? null }));
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "memory-recall.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <Drawer title="记忆查找记录" onClose={onClose} actions={<Button variant="text" onClick={download}>导出记录</Button>}>
      <div className="space-y-4">
        {runs.map(run => (
          <section key={run.id} className="space-y-3 rounded-card border border-border bg-surface p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="min-w-0 flex-1 text-ui font-semibold text-text">{run.question || runTitle(run)}</h3>
              <Tag>{run.memoryRecall ? states[run.memoryRecall.state] : "这次运行没有查找记录"}</Tag>
            </div>
            {run.memoryRecall?.operations && run.memoryRecall.operations.length > 0 && (
              <div className="space-y-2">
                {run.memoryRecall.operations.map(op => (
                  <details key={op.id} className="rounded border border-border bg-surface-1 px-3 py-2">
                    <summary className="cursor-pointer select-none text-caption tabular-nums text-text-2">
                      {op.at} · {op.entry.endsWith(".search") ? "检索返回" : op.entry.endsWith(".read") ? "显式读取" : "开场送达"} {op.refs.length} 项
                    </summary>
                    <ul className="mt-2 space-y-2 border-t border-border pt-2">
                      {op.refs.map(index => {
                        const ref = run.memoryRecall?.references[index];
                        const laterRead = op.entry.endsWith(".search") && run.memoryRecall?.operations.some(read => read.entry.endsWith(".read") &&
                          read.at >= op.at && read.refs.some(i => run.memoryRecall?.references[i]?.uri === ref?.uri));
                        return ref && (
                          <li key={index} className="break-all rounded bg-surface px-2.5 py-2 text-caption text-text-2">
                            <span className="text-text">{sources[ref.source] ?? ref.source} · {ref.uri}{op.entry.endsWith(".search") && (laterRead ? " · 后续显式读取" : " · 未记录后续显式读取")}</span>
                            <br />
                            <span className="font-mono text-meta text-text-3">SHA-256 {ref.contentHash}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                ))}
              </div>
            )}
            <RecordedAnswer run={run} />
          </section>
        ))}
      </div>
    </Drawer>
  );
}
