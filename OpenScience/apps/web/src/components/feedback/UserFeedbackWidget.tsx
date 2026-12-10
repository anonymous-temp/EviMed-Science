import { useCallback, useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { useLocation } from "react-router";
import {
  Bug,
  ImagePlus,
  Lightbulb,
  MessageSquareHeart,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { FormDialog } from "@/components/ui/FormDialog";
import { IconButton } from "@/components/ui/IconButton";
import { Input, Textarea } from "@/components/ui/Input";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { webErrorMessage } from "@/lib/apiClient";
import { cn } from "@/lib/cn";
import { useEvidenceCardTasksStore } from "@/lib/evidenceCardTasksStore";
import { formatDateTime } from "@/lib/format";
import { toast } from "@/lib/toast";
import {
  listMyUserFeedback,
  MAX_USER_FEEDBACK_ATTACHMENT_BYTES,
  MAX_USER_FEEDBACK_ATTACHMENTS,
  MAX_USER_FEEDBACK_CONTACT,
  MAX_USER_FEEDBACK_CONTENT,
  submitUserFeedback,
  USER_FEEDBACK_CATEGORIES,
  userFeedbackAttachmentUrl,
  userFeedbackCategoryLabel,
  type UserFeedbackCategory,
  type UserFeedbackRecord,
} from "@/lib/userFeedbackClient";
import feedbackEmblem from "@/assets/feedback-emblem.svg";
import "./userFeedback.css";

type DialogTab = "submit" | "history";

interface DraftAttachment {
  id: string;
  name: string;
  dataUrl: string;
  size: number;
}

const ACCEPTED_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

const CATEGORY_ICONS: Record<UserFeedbackCategory, typeof Bug> = {
  bug: Bug,
  feature: Lightbulb,
  quality: Sparkles,
  experience: SlidersHorizontal,
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("无法读取图片内容"));
    };
    reader.onerror = () => reject(new Error("无法读取图片内容"));
    reader.readAsDataURL(file);
  });
}

/**
 * Component: UserFeedbackWidget; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Iridescent Liquid Glass floating capsule at bottom-right with a hover whisper and a fixed-size frosted modal.
 * Variants: Fixed desktop/mobile capsule; lifts cleanly above EvidenceCardMiniWindow when active.
 * States: Closed capsule, submit tab (idle/submitting/error), history tab (loading/empty/error/ready) and FormDialog image preview.
 * Hit area: Shared Button, FormDialog, Input, Textarea and IconButton controls.
 * Keyboard: Focus trap and Escape handled by FormDialog; Ctrl+V / Cmd+V pastes screenshots directly into the form.
 * Long content: Fixed dialog height prevents geometry jumps when switching tabs; internal body scrolls smoothly.
 * Theme: Semantic CSS variables and Liquid Glass surfaces across light and dark themes.
 * Responsive: Adapts cleanly to mobile viewports while preserving a stable modal measure.
 * Verification: UserFeedbackWidget.test.tsx and server userFeedback.test.mjs.
 */
export function UserFeedbackWidget() {
  const location = useLocation();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const formId = useId();

  const runningCardTasks = useEvidenceCardTasksStore((state) => state.runningTasks);
  const cardWindowDismissed = useEvidenceCardTasksStore((state) => state.miniWindowDismissed);
  const cardWindowVisible = !location.pathname.startsWith("/app/evidence-cards") && !cardWindowDismissed && runningCardTasks.length > 0;

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<DialogTab>("submit");
  const [category, setCategory] = useState<UserFeedbackCategory>("bug");
  const [content, setContent] = useState("");
  const [contact, setContact] = useState("");
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const [history, setHistory] = useState<UserFeedbackRecord[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null);

  const dirty = Boolean(content.trim() || contact.trim() || attachments.length > 0);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const result = await listMyUserFeedback(50);
      setHistory(result.items);
      setHistoryTotal(result.total);
      setHistoryLoaded(true);
    } catch (error) {
      setHistoryError(webErrorMessage(error, { fallback: "暂时读不到历史反馈，请稍后重试。" }));
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open && tab === "history" && !historyLoaded && !historyLoading) {
      void loadHistory();
    }
  }, [open, tab, historyLoaded, historyLoading, loadHistory]);

  const addImageFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    setSubmitError("");
    const remaining = MAX_USER_FEEDBACK_ATTACHMENTS - attachments.length;
    if (remaining <= 0) {
      setSubmitError(`最多上传 ${MAX_USER_FEEDBACK_ATTACHMENTS} 张截图。`);
      return;
    }
    const chosen = files.slice(0, remaining);
    if (files.length > remaining) {
      setSubmitError(`已选取前 ${remaining} 张图片（最多 ${MAX_USER_FEEDBACK_ATTACHMENTS} 张）。`);
    }
    const next: DraftAttachment[] = [];
    for (const file of chosen) {
      if (!ACCEPTED_MIME.has(file.type)) {
        setSubmitError("仅支持 PNG、JPEG、WebP 或 GIF 格式的图片。");
        continue;
      }
      if (file.size > MAX_USER_FEEDBACK_ATTACHMENT_BYTES) {
        setSubmitError("单张截图不能超过 4 MB，请压缩后重试。");
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        next.push({
          id: crypto.randomUUID(),
          name: file.name || "screenshot.png",
          dataUrl,
          size: file.size,
        });
      } catch {
        setSubmitError("读取图片失败，请重新选择。");
      }
    }
    if (next.length > 0) {
      setAttachments((previous) => [...previous, ...next].slice(0, MAX_USER_FEEDBACK_ATTACHMENTS));
    }
  }, [attachments.length]);

  const handlePaste = useCallback((event: ClipboardEvent<HTMLFormElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    const images: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file" && ACCEPTED_MIME.has(item.type)) {
        const file = item.getAsFile();
        if (file) images.push(file);
      }
    }
    if (images.length > 0) {
      event.preventDefault();
      void addImageFiles(images);
    }
  }, [addImageFiles]);

  const handleDrop = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => ACCEPTED_MIME.has(file.type));
    if (files.length > 0) void addImageFiles(files);
  }, [addImageFiles]);

  const handleSubmit = async (markSaved: () => void) => {
    const trimmed = content.trim();
    if (!trimmed) {
      setSubmitError("请先写下你的问题或建议。");
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    try {
      const created = await submitUserFeedback({
        category,
        content: trimmed,
        contact: contact.trim(),
        pagePath: location.pathname.slice(0, 200),
        attachments: attachments.map((item) => ({ name: item.name, dataUrl: item.dataUrl })),
      });
      markSaved();
      setContent("");
      setContact("");
      setAttachments([]);
      setHistory((previous) => [created, ...previous]);
      setHistoryTotal((previous) => previous + 1);
      setHistoryLoaded(true);
      setTab("history");
      toast.success("发送成功，感谢你的真诚反馈。");
    } catch (error) {
      setSubmitError(webErrorMessage(error, { fallback: "提交未能完成，请稍后重试。" }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div
        data-user-feedback-entry=""
        data-lifted={cardWindowVisible ? "true" : undefined}
        className="ufb-dock"
      >
        <div aria-hidden="true" className="ufb-whisper">
          <span className="ufb-whisper-title">产品仍在打磨，诚恳听你吐槽</span>
          <span className="ufb-whisper-sub">哪里不好用或有好点子，点这里告诉我们</span>
        </div>
        <button
          ref={triggerRef}
          type="button"
          aria-label="意见反馈"
          onClick={() => setOpen(true)}
          className="ufb-trigger"
        >
          <span aria-hidden="true" className="ufb-emblem-frame">
            <img src={feedbackEmblem} alt="" className="ufb-emblem-img" />
          </span>
          <span className="ufb-emblem-tag">意见反馈</span>
        </button>
      </div>

      {open && (
        <FormDialog
          title="意见反馈"
          className="ufb-dialog"
          bodyClassName="flex-1 pt-4"
          returnFocusRef={triggerRef}
          busy={submitting}
          dirty={tab === "submit" && dirty}
          onClose={() => {
            setOpen(false);
            setPreviewImage(null);
          }}
          footer={tab === "submit" ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-caption text-text-3">
                每一条反馈都会直达产品团队
              </p>
              <div className="flex items-center gap-2">
                <Button variant="secondary" type="button" disabled={submitting} onClick={() => setOpen(false)}>
                  取消
                </Button>
                <Button form={formId} type="submit" loading={submitting} disabled={!content.trim()}>
                  {submitting ? "正在提交" : "提交反馈"}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <Button variant="secondary" size="sm" type="button" onClick={() => setTab("submit")}>
                继续提一条反馈
              </Button>
              <Button variant="primary" size="sm" type="button" onClick={() => setOpen(false)}>
                关闭
              </Button>
            </div>
          )}
        >
          {(_requestClose, markSaved) => (
            <div className="space-y-4">
              {/* Humble Liquid Glass hero banner acknowledging shortcomings */}
              <div className="ufb-hero">
                <div className="flex items-start gap-3">
                  <span aria-hidden="true" className="ufb-hero-badge">
                    <MessageSquareHeart size={20} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-ui font-semibold text-text">
                      产品仍在打磨，诚恳期待你的批评与建议
                    </p>
                    <p className="mt-1 text-ui leading-relaxed text-text-2">
                      我们深知目前在功能细节、回答准确度与交互流畅度上都还有不少不足。任何报错、卡顿、答非所问或用着不顺手的地方，都欢迎直接告诉我们——你的每一条声音，都是我们改进产品最重要的依据。
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <SegmentedControl<DialogTab>
                  aria-label="反馈视图切换"
                  size="sm"
                  value={tab}
                  onChange={setTab}
                  options={[
                    { value: "submit", label: "提交反馈" },
                    { value: "history", label: historyLoaded ? `我的反馈（${historyTotal}）` : "我的反馈" },
                  ]}
                />
                {tab === "history" && (
                  <IconButton
                    icon={RefreshCw}
                    label="刷新我的反馈"
                    size="sm"
                    disabled={historyLoading}
                    className={cn("[&_svg]:transition-transform", historyLoading && "[&_svg]:animate-spin")}
                    onClick={() => void loadHistory()}
                  />
                )}
              </div>

              {tab === "submit" ? (
                <form
                  id={formId}
                  onPaste={handlePaste}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleSubmit(markSaved);
                  }}
                  className="space-y-4"
                >
                  <div>
                    <p className="mb-2 text-ui text-text">你想反馈哪方面？</p>
                    <div role="radiogroup" aria-label="反馈类型" className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {USER_FEEDBACK_CATEGORIES.map((option) => {
                        const selected = category === option.value;
                        const Icon = CATEGORY_ICONS[option.value];
                        return (
                          <div
                            key={option.value}
                            data-selected={selected ? "true" : undefined}
                            className="ufb-cat-card"
                          >
                            <button
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              disabled={submitting}
                              onClick={() => setCategory(option.value)}
                              className="flex w-full items-center gap-3 bg-transparent px-3.5 py-2.5 text-left outline-none"
                            >
                              <span aria-hidden="true" className="ufb-cat-icon">
                                <Icon size={16} />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block text-ui font-semibold text-text">{option.label}</span>
                                <span className="mt-0.5 block truncate text-caption text-text-3">{option.hint}</span>
                              </span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <Textarea
                      label="详细描述"
                      data-autofocus=""
                      required
                      rows={4}
                      maxLength={MAX_USER_FEEDBACK_CONTENT}
                      disabled={submitting}
                      value={content}
                      onChange={(event) => {
                        setContent(event.target.value);
                        if (submitError) setSubmitError("");
                      }}
                      placeholder="请告诉我们遇到了什么问题、哪里用起来不够顺手，或希望增加什么功能。越具体越方便我们快速定位和改进。"
                      hint={`已填写 ${content.length} / ${MAX_USER_FEEDBACK_CONTENT} 字，支持直接在输入框内按 Ctrl+V 粘贴截图`}
                    />
                  </div>

                  <div>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-ui text-text">截图说明（选填，最多 {MAX_USER_FEEDBACK_ATTACHMENTS} 张）</span>
                      <span className="text-caption text-text-3">PNG / JPEG / WebP / GIF，单张不超过 4 MB</span>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      multiple
                      hidden
                      onChange={(event) => {
                        const selected = Array.from(event.target.files ?? []);
                        event.target.value = "";
                        void addImageFiles(selected);
                      }}
                    />
                    <div
                      data-drag={dragOver ? "true" : undefined}
                      onDragOver={(event) => {
                        event.preventDefault();
                        setDragOver(true);
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={handleDrop}
                      className="ufb-dropzone"
                    >
                      <div className="flex flex-wrap items-center gap-3">
                        {attachments.map((item) => (
                          <div key={item.id} className="ufb-thumb">
                            <button
                              type="button"
                              aria-label={`预览截图 ${item.name}`}
                              onClick={() => setPreviewImage({ src: item.dataUrl, alt: item.name })}
                              className="block h-full w-full"
                            >
                              <img src={item.dataUrl} alt={item.name} className="h-full w-full object-cover" />
                            </button>
                            <button
                              type="button"
                              aria-label={`移除截图 ${item.name}`}
                              disabled={submitting}
                              onClick={() => setAttachments((previous) => previous.filter((candidate) => candidate.id !== item.id))}
                              className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-surface text-text shadow-e1 hover:bg-surface-2"
                            >
                              <X size={16} aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                        {attachments.length < MAX_USER_FEEDBACK_ATTACHMENTS && (
                          <div className="flex flex-wrap items-center gap-3">
                            <Button
                              variant="secondary"
                              size="sm"
                              type="button"
                              disabled={submitting}
                              onClick={() => fileInputRef.current?.click()}
                            >
                              <ImagePlus size={16} aria-hidden="true" />
                              <span>上传截图</span>
                            </Button>
                            <span className="text-caption text-text-3">支持拖拽图片或按 Ctrl+V 直接粘贴</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <Input
                    label="联系方式（选填）"
                    maxLength={MAX_USER_FEEDBACK_CONTACT}
                    disabled={submitting}
                    value={contact}
                    onChange={(event) => setContact(event.target.value)}
                    placeholder="微信、邮箱或手机号，方便我们在改进后向你回访同步"
                  />

                  {submitError && (
                    <div role="alert" className="text-ui text-error">
                      {submitError}
                    </div>
                  )}
                </form>
              ) : (
                <div className="space-y-3">
                  {historyLoading && !historyLoaded ? (
                    <div className="ufb-empty-glass">
                      <p role="status" className="text-ui text-text-3">
                        正在读取反馈记录
                      </p>
                    </div>
                  ) : historyError ? (
                    <div role="alert" className="ufb-history-card text-ui text-error">
                      {historyError}
                    </div>
                  ) : history.length === 0 ? (
                    <div className="ufb-empty-glass">
                      <p className="text-ui text-text-2">你还没有提交过反馈。</p>
                      <p className="mt-1.5 text-caption text-text-3">
                        使用过程中遇到任何不便，欢迎随时告诉我们。
                      </p>
                    </div>
                  ) : (
                    <ul aria-label="我的历史反馈" className="space-y-3">
                      {history.map((item) => (
                        <li key={item.id} className="ufb-history-card">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="rounded bg-surface-2 px-2 py-0.5 text-caption text-text">
                              {userFeedbackCategoryLabel(item.category)}
                            </span>
                            <span className="font-mono text-caption text-text-3">
                              {formatDateTime(item.createdAt)}
                            </span>
                          </div>
                          <p className="mt-2.5 whitespace-pre-wrap break-words text-ui leading-relaxed text-text">{item.content}</p>
                          {item.attachments.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap gap-2">
                              {item.attachments.map((att) => {
                                const url = userFeedbackAttachmentUrl(item.id, att.id);
                                return (
                                  <span key={att.id} className="ufb-thumb inline-block">
                                    <button
                                      type="button"
                                      aria-label={`查看截图 ${att.name}`}
                                      onClick={() => setPreviewImage({ src: url, alt: att.name })}
                                      className="block h-full w-full"
                                    >
                                      <img src={url} alt={att.name} className="h-full w-full object-cover" />
                                    </button>
                                  </span>
                                );
                              })}
                            </div>
                          )}
                          {item.contact && (
                            <p className="mt-2 text-caption text-text-3">联系方式：{item.contact}</p>
                          )}
                          {item.operatorNote && (
                            <div className="ufb-reply-box">
                              <p className="text-caption text-accent">团队回复</p>
                              <p className="mt-1 whitespace-pre-wrap break-words text-ui text-text">{item.operatorNote}</p>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </FormDialog>
      )}

      {previewImage && (
        <FormDialog
          title={previewImage.alt || "截图预览"}
          className="max-w-4xl"
          onClose={() => setPreviewImage(null)}
        >
          <div className="flex justify-center">
            <img src={previewImage.src} alt={previewImage.alt} style={{ maxHeight: "75vh" }} className="max-w-full rounded object-contain" />
          </div>
        </FormDialog>
      )}
    </>
  );
}
