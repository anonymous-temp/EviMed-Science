import { geoConversationHistory, type GeoConversationScope } from "@/lib/geoNativeClient";
import { useEffect, useState } from "react";
import { getWebConversationHistory, type PreservedConversationHistory } from "@/lib/apiClient";
import { MarkdownViewer } from "@/components/markdown-viewer/MarkdownViewer";
import { sourceCitationProse } from "@evimed/domain";

/** A refused runtime leaves the already saved conversation readable, with no composer or side effects. */
export function PreservedConversation({ scope, projectId, sessionId }: { scope?: GeoConversationScope; projectId: string; sessionId: string | null }) {
  const [history, setHistory] = useState<PreservedConversationHistory | null>(null);
  useEffect(() => {
    let alive = true;
    setHistory(null);
    if (sessionId) void (scope ? geoConversationHistory(scope) : getWebConversationHistory(sessionId, projectId))
      .then(value => { if (alive) setHistory(value); }).catch(() => {});
    return () => { alive = false; };
  }, [projectId, sessionId, scope]);
  if (!history?.messages.length) return null;
  return (
    <section aria-label="已保存的对话" className="min-h-0 flex-1 overflow-y-auto border-t border-border bg-surface-1 px-4 py-6 text-left text-text">
      <div className="mx-auto max-w-read space-y-4">
        <p className="rounded-card border border-border bg-surface px-4 py-2.5 text-caption text-text-2">
          运行环境暂不可用，以下为已保存的对话{history.partial ? "，部分内容尚未保存" : ""}。
        </p>
        <div className="space-y-4">
          {history.messages.map(message => (
            <article
              key={message.seq}
              aria-label={message.role === "user" ? "你的消息" : "回答"}
              className={message.role === "user"
                ? "rounded-card border border-border bg-surface px-4 py-3.5"
                : "rounded-card border border-border bg-surface px-5 py-4"}
            >
              {message.role === "user"
                ? <p className="whitespace-pre-wrap text-body font-semibold text-text">{message.text}</p>
                : <MarkdownViewer>{sourceCitationProse(message.text)}</MarkdownViewer>}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
