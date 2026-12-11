import { useEffect, useId, useState } from "react";
import { getWebProjectInstructions, saveWebProjectInstructions, webErrorMessage } from "@/lib/apiClient";
import { isAmbiguousMutationError } from "@/lib/mutationOutcome";
import { unknownOutcomeMessage } from "@/lib/writeOutcome";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/Button";
import { FormDialog } from "@/components/ui/FormDialog";
import { Textarea } from "@/components/ui/Input";

/**
 * 项目说明 (owner, 2026-12-11): what every conversation of one project starts with — the language, the format, the
 * standing constraints of the work. Read when opened; a failed read says so and offers a retry instead of showing an
 * empty text that a save would then overwrite.
 */
export function ProjectInstructionsDialog({ projectId, projectLabel, onClose }: { projectId: string; projectLabel: string; onClose: () => void }) {
  const fieldId = useId();
  const [state, setState] = useState<{ kind: "loading" } | { kind: "failed"; message: string } | { kind: "ready"; saved: string; maxBytes: number }>({ kind: "loading" });
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    getWebProjectInstructions(projectId).then((read) => {
      if (!live) return;
      setState({ kind: "ready", saved: read.text, maxBytes: read.maxBytes });
      setDraft(read.text);
    }, (failure: unknown) => {
      if (live) setState({ kind: "failed", message: webErrorMessage(failure, { fallback: "项目说明暂时读不到。" }) });
    });
    return () => { live = false; };
  }, [projectId, attempt]);

  const bytes = new TextEncoder().encode(draft).length;
  const tooLong = state.kind === "ready" && bytes > state.maxBytes;
  const dirty = state.kind === "ready" && draft.trim() !== state.saved.trim();

  const save = async (markSaved: () => void, close: () => void) => {
    if (state.kind !== "ready" || tooLong) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await saveWebProjectInstructions(projectId, draft);
      setState({ ...state, saved: saved.text });
      markSaved();
      toast.success(saved.text ? "项目说明已保存，之后开始的对话会带上它。" : "项目说明已清空。");
      close();
    } catch (failure) {
      // A save whose outcome is unknown keeps the draft and says so; the reader decides whether to try again.
      setError(isAmbiguousMutationError(failure) ? unknownOutcomeMessage("项目说明") : webErrorMessage(failure, { fallback: "项目说明没有保存。" }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      title={`“${projectLabel}”的项目说明`}
      onClose={onClose}
      busy={busy}
      dirty={dirty}
      errors={error ? [{ message: error, fieldId }] : []}
    >
      {(requestClose, markSaved) => (
        <div className="space-y-3">
          {state.kind === "loading" && <p className="text-ui text-text-muted">正在读取…</p>}
          {state.kind === "failed" && (
            <div className="space-y-2">
              <p role="alert" className="text-ui text-error">{state.message}</p>
              <Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>重新读取</Button>
            </div>
          )}
          {state.kind === "ready" && (
            <>
              <Textarea
                id={fieldId}
                label="这个项目里每次对话开头都会带上的说明"
                placeholder={"例如：回答用中文；表格保留两位小数；引用写到期刊和年份。"}
                rows={12}
                value={draft}
                disabled={busy}
                error={tooLong ? `超出上限 ${bytes - state.maxBytes} 字节` : undefined}
                onChange={(event) => setDraft(event.target.value)}
              />
              <div className="flex items-center justify-end gap-2">
                <Button variant="text" disabled={busy} onClick={requestClose}>取消</Button>
                <Button actionKind="set" loading={busy} disabled={!dirty || tooLong} onClick={() => void save(markSaved, requestClose)}>保存</Button>
              </div>
            </>
          )}
        </div>
      )}
    </FormDialog>
  );
}
