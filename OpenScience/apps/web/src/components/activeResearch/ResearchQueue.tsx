import { workStateLabel } from "@evimed/domain";
import "./ResearchObservatory.css";

export type QueueMode = "running" | "queued" | "done" | "failed" | "paused" | "waiting" | "ended" | "between" | "interrupted" | "needs";
export interface QueueEntry {
  key: string;
  title: string;
  /** The kind of research: 「核验已发表的结果」, 「用我的数据做研究」 …. */
  kind: string;
  mode: QueueMode;
  /** 「每天 09:00」, 「最近一轮 10:42」. */
  meta: string;
}
/** The words of a state, for the queue's cards and for the same state wherever else the page names it. */
export const QUEUE_MODE_WORD: Record<QueueMode, string> = {
  running: workStateLabel("running"), queued: workStateLabel("queued"), done: workStateLabel("done"), failed: workStateLabel("failed"),
  paused: workStateLabel("paused"), waiting: workStateLabel("todo"), ended: workStateLabel("stopped"), between: "本轮完成",
  // A goal that lost its next round to the platform, and one that has work left and is waiting for its person.
  interrupted: "已中断", needs: "等你决定",
};

/**
 * Anatomy: the research queue over the observatory — every research of the project as a card: its state (a dot, a
 * word), its kind and its schedule or last round. Selecting a card puts it in the observatory.
 * States: populated only (the page starts the first research from the standby scene); running cards first.
 * Keyboard: each card is a button; the selected one is pressed.
 * Theme: the observatory's fixed dark ground, so queue and scene read as one console.
 */
export function ResearchQueue({ entries, selected, disabled, onSelect }: { entries: QueueEntry[]; selected: string | null; disabled?: boolean; onSelect: (key: string) => void }) {
  const running = entries.filter(entry => entry.mode === "running" || entry.mode === "queued").length;
  return <section aria-label="研究队列" className="rq">
    <div className="rq-head"><p className="obs-section-label">研究队列</p><p className="rq-count">{running > 0 ? `${running} 项进行中 · ` : ""}共 {entries.length} 项</p></div>
    {entries.length > 0 && <ul className="rq-list">{entries.map((entry, index) => <li key={entry.key}>
      <button type="button" className={`rq-card m-${entry.mode}`} aria-pressed={selected === entry.key} aria-label={entry.title} aria-describedby={`rq-${index}-s rq-${index}-m`} disabled={disabled} onClick={() => onSelect(entry.key)}>
        <span className="rq-top"><span className="rq-state" id={`rq-${index}-s`}><i aria-hidden="true" />{QUEUE_MODE_WORD[entry.mode]}</span><span className="rq-kind">{entry.kind}</span></span>
        <span className="rq-title">{entry.title}</span>
        <span className="rq-meta" id={`rq-${index}-m`}>{entry.meta}</span>
      </button>
    </li>)}</ul>}
  </section>;
}
