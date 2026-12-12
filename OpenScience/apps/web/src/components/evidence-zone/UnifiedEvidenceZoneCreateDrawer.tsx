import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { ZoneEditorDrawer, type ZoneEditorDrawerProps } from "@/components/frontier/ZoneEditorDrawer";
import { useEvidenceRequestId } from "@/components/frontier/useEvidenceScope";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { Note } from "@/components/ui/Note";
import { Section } from "@/components/ui/Section";
import { Switch } from "@/components/ui/Switch";
import { PendingFeedback } from "@/components/ui/PendingFeedback";
import { WebApiError, webErrorMessage } from "@/lib/apiClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { createEvidenceZone, readEvidenceZoneCreation, resumeEvidenceZoneCreation, retryEvidenceZonePublication, pendingEvidenceZoneCreation, rememberEvidenceZoneCreation,
  type EvidenceZoneCreationInput, type EvidenceZoneCreationResult } from "@/lib/evidenceZoneCreationClient";
import type { ZoneCreateInput, ZoneDetail } from "@/lib/evidenceTopicClient";
import { EvidenceZonePublicationFields, type EvidenceZonePublicationHandle } from "./EvidenceZonePublicationFields";
import { EvidenceZoneLinkDialog } from "./EvidenceZoneAssociation";
import { EVIDENCE_ZONE_LIBRARY } from "@/lib/evidenceZoneNavigation";

type Attempt = { requestId: string; input?: EvidenceZoneCreationInput; result?: EvidenceZoneCreationResult; error?: unknown };
const complete = (result: EvidenceZoneCreationResult) => result.zone && ["skipped", "complete"].includes(result.publication.state);

/**
 * One creation surface for the directory, square and topic readers. Drafting and preview stay in the existing editor;
 * publication adds the original identity/access fields. A partial save becomes a recoverable outcome instead of a second create.
 * Only the attempt id survives reload, and every request/result is fenced by the signed-in session. The shared Drawer owns
 * motion, focus, scrolling and the sticky action; fields never become another modal inside it.
 */
export function UnifiedEvidenceZoneCreateDrawer(props: ZoneEditorDrawerProps) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  if (props.mode === "edit") return <ZoneEditorDrawer {...props} />;
  return <CreateDrawer key={generation} {...props} />;
}

function CreateDrawer(props: ZoneEditorDrawerProps) {
  const [publish, setPublish] = useState(false), [fieldsBusy, setFieldsBusy] = useState(false);
  const fields = useRef<EvidenceZonePublicationHandle>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(() => {
    const requestId = pendingEvidenceZoneCreation();
    return requestId ? { requestId } : null;
  });
  const [reading, setReading] = useState(false), [associating, setAssociating] = useState(false);
  const requestIdFor = useEvidenceRequestId();
  const alive = useRef(true), lock = useRef(false);
  const generation = useRef(sessionGeneration()).current;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const current = () => alive.current && sessionGeneration() === generation;

  const submit = async (input: ZoneCreateInput): Promise<ZoneDetail | null> => {
    if (lock.current) return null;
    const publication = publish ? fields.current?.getPayload() : undefined;
    if (publish && !publication) return null;
    const zone = { title: input.title, definition: input.definition, seeds: input.seeds, published: input.published };
    const body: EvidenceZoneCreationInput = {
      requestId: requestIdFor(JSON.stringify([zone, publication])), zone,
      ...(publication ? { publication } : {}),
    };
    lock.current = true;
    rememberEvidenceZoneCreation(body.requestId);
    try {
      const result = await createEvidenceZone(body);
      if (!current()) return null;
      if (complete(result)) { rememberEvidenceZoneCreation(null); return result.zone; }
      setAttempt({ requestId: body.requestId, input: body, result });
    } catch (error) {
      if (!current()) return null;
      if (error instanceof WebApiError && (error.status === 400 || error.code === "evimed_evidence_zone_creation_forbidden" || error.code === "evimed_search_login_required")) {
        rememberEvidenceZoneCreation(null);
        throw error;
      }
      setAttempt({ requestId: body.requestId, input: body, error });
    } finally { lock.current = false; }
    return null;
  };

  const recover = async (operation: "read" | "retry" | "link" | "publication") => {
    if (!attempt || lock.current) return;
    const publication = operation === "publication" ? fields.current?.getPayload() : null;
    if (operation === "publication" && !publication) return;
    lock.current = true; setReading(true);
    try {
      const result = operation === "link" ? await resumeEvidenceZoneCreation(attempt.requestId)
        : operation === "publication" && publication ? await retryEvidenceZonePublication(attempt.requestId, publication)
        : operation === "retry" && attempt.input ? await createEvidenceZone(attempt.input)
          : await readEvidenceZoneCreation(attempt.requestId);
      if (!current()) return;
      if (complete(result)) { rememberEvidenceZoneCreation(null); props.onSaved(result.zone!); }
      else setAttempt(previous => ({ ...previous!, result, error: undefined }));
    } catch (error) {
      if (current()) setAttempt(previous => ({ ...previous!, error }));
    } finally { lock.current = false; if (current()) setReading(false); }
  };

  // Reloading checks the durable result. It never repeats a write or publishes a zone automatically.
  useEffect(() => {
    if (!attempt || attempt.result || attempt.error) return;
    let live = true;
    const controller = new AbortController();
    setReading(true);
    void readEvidenceZoneCreation(attempt.requestId, controller.signal).then(result => {
      if (live) setAttempt(previous => ({ ...previous!, result }));
    }).catch(error => { if (live) setAttempt(previous => ({ ...previous!, error })); })
      .finally(() => { if (live) setReading(false); });
    return () => { live = false; controller.abort(); };
  // The mount-only read must not repeat itself on an error or partial status.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!attempt) return <ZoneEditorDrawer {...props} creation={{ submit, busy: fieldsBusy, public: publish,
    options: (draft, saving) => draft && <Section title="证据卡片与协作" level="sub">
      <div className="space-y-4">
        <Note action={<Switch label="同时发布到证据专区" showLabel checked={publish} disabled={saving || fieldsBusy} onChange={setPublish} />}>
          发布后，可在同一专区查看主题动态、分享证据卡片并管理协作权限。
        </Note>
        <EvidenceZonePublicationFields ref={fields} title={draft.title} scope={draft.definition.scope} enabled={publish} disabled={saving} onBusyChange={setFieldsBusy} />
      </div>
    </Section>,
  }} />;

  const result = attempt.result, zone = result?.zone;
  const state = result?.publication.state;
  const ready = result && complete(result);
  const notice = ready ? "专区已创建，可以继续查看。"
    : result?.publication.topicId ? "专区已创建，证据卡片尚未关联完成。继续关联即可，无需重新创建。"
    : state === "failed" ? zone ? "主题追踪已保存，公开发布尚未完成。可以重试发布，或先查看专区。" : "专区尚未创建完成，可以继续完成这次创建。"
        : zone ? "主题追踪已保存，公开发布结果尚未确认。请先检查结果，避免重复创建。"
          : "创建结果尚未确认。请先检查结果，避免重复创建。";
  const openSaved = () => { if (zone) { rememberEvidenceZoneCreation(null); props.onSaved(zone); } };
  const canRepairPublication = state === "failed" && zone && !result?.publication.topicId;
  return <Drawer title="新建专区" onClose={props.onClose} widthClassName="max-w-2xl" busy={reading || fieldsBusy}
    footer={<div className="flex flex-wrap justify-end gap-3">
      {zone && <Button variant={ready ? "primary" : "secondary"} disabled={reading || fieldsBusy} onClick={openSaved}>查看专区</Button>}
      {!ready && <Button loading={reading} disabled={fieldsBusy} onClick={() => void recover(result?.publication.topicId ? "link" : canRepairPublication ? "publication" : state === "failed" ? attempt.input ? "retry" : "link" : "read")}>
        {result?.publication.topicId ? "继续关联" : canRepairPublication ? "重试发布" : state === "failed" ? "继续创建" : "检查创建结果"}
      </Button>}
    </div>}>
    <div className="space-y-5">
      {zone && <p className="text-body font-semibold text-text">{zone.title}</p>}
      <Note tone={ready ? "default" : "warn"} action={<Link className={buttonClasses({ variant: "text", size: "sm" })} to={EVIDENCE_ZONE_LIBRARY} onClick={props.onClose}>查看证据专区</Link>}>{notice}</Note>
      {reading && <PendingFeedback stage="正在检查专区创建结果"><div className="h-5 w-2/3 rounded bg-surface-2 motion-safe:animate-pulse" /></PendingFeedback>}
      {attempt.error != null && <p role="alert" className="text-ui text-error">{webErrorMessage(attempt.error, { fallback: "暂时无法确认创建结果，请稍后检查。" })}</p>}
      {result?.publication.code && <p role="status" className="text-ui text-text-2">{webErrorMessage(new WebApiError("Publication was not completed.", { status: 409, code: result.publication.code }), { fallback: "创建尚未全部完成，请检查结果后继续。" })}</p>}
      {canRepairPublication && <Section title="完善公开发布资料" level="sub">
        <EvidenceZonePublicationFields ref={fields} title={zone.title} scope={zone.scope} enabled disabled={reading}
          initialPayload={attempt.input?.publication} onBusyChange={setFieldsBusy} />
      </Section>}
      {zone && state === "unknown" && <Button variant="secondary" disabled={reading} onClick={() => setAssociating(true)}>关联已发布的证据专区</Button>}
      {!zone && attempt.error instanceof WebApiError && attempt.error.status === 404 && <Button variant="secondary" onClick={() => { rememberEvidenceZoneCreation(null); setAttempt(null); }}>返回填写</Button>}
    </div>
    {associating && zone && <EvidenceZoneLinkDialog zoneId={zone.id} zoneTitle={zone.title} link={null} onClose={() => setAssociating(false)}
      onChanged={link => { if (link) openSaved(); }} />}
  </Drawer>;
}
