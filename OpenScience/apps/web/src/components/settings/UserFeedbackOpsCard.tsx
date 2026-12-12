import { useCallback, useEffect, useState } from "react";
import { MessageSquareHeart } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { FormDialog } from "@/components/ui/FormDialog";
import { Input, inputClasses, Textarea } from "@/components/ui/Input";
import { webErrorMessage } from "@/lib/apiClient";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import { toast } from "@/lib/toast";
import {
  listOpsUserFeedback,
  resendOpsUserFeedbackEmail,
  updateOpsUserFeedback,
  USER_FEEDBACK_CATEGORIES,
  USER_FEEDBACK_EMAIL,
  USER_FEEDBACK_STATUS_LABELS,
  userFeedbackAttachmentUrl,
  userFeedbackCategoryLabel,
  userFeedbackStatusLabel,
  type OpsUserFeedbackList,
  type UserFeedbackCategory,
  type UserFeedbackEmailStatus,
  type UserFeedbackRecord,
  type UserFeedbackStatus,
} from "@/lib/userFeedbackClient";
import { CopyId, OpsBody, OpsCard, OpsNothing, OpsRows } from "./OpsCard";

type StatusFilter = UserFeedbackStatus | "all";
type CategoryFilter = UserFeedbackCategory | "all";

const STATUS_OPTIONS: UserFeedbackStatus[] = ["open", "reviewing", "resolved", "closed"];

function statusTone(status: UserFeedbackStatus): string {
  if (status === "open") return "bg-surface-2 text-warn";
  if (status === "reviewing") return "bg-accent-soft text-accent";
  if (status === "resolved") return "bg-surface-2 text-text";
  return "bg-surface-2 text-text-3";
}

function emailStatusText(status?: UserFeedbackEmailStatus): string {
  if (status === "sent") return `已发至 ${USER_FEEDBACK_EMAIL}`;
  if (status === "failed") return "邮件发送失败";
  if (status === "unconfigured") return "邮件待配置 SMTP";
  return "邮件待发送";
}

export function UserFeedbackOpsCard() {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [data, setData] = useState<OpsUserFeedbackList | null>(null);
  const [loading, setLoading] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftStatus, setDraftStatus] = useState<UserFeedbackStatus>("open");
  const [draftNote, setDraftNote] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listOpsUserFeedback({
        status: statusFilter,
        category: categoryFilter,
        q: appliedQuery,
        limit: 50,
      }));
    } catch (error) {
      toast.error(`无法读取用户反馈：${webErrorMessage(error)}`);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, categoryFilter, appliedQuery]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const startEdit = (item: UserFeedbackRecord) => {
    setEditingId(item.id);
    setDraftStatus(item.status);
    setDraftNote(item.operatorNote);
  };

  const saveEdit = async (id: string) => {
    setSavingId(id);
    try {
      const updated = await updateOpsUserFeedback(id, {
        status: draftStatus,
        operatorNote: draftNote.trim(),
      });
      setData((previous) => {
        if (!previous) return previous;
        const oldItem = previous.items.find((item) => item.id === id);
        const nextCounts = { ...previous.counts };
        if (oldItem && oldItem.status !== updated.status) {
          nextCounts[oldItem.status] = Math.max(0, (nextCounts[oldItem.status] ?? 0) - 1);
          nextCounts[updated.status] = (nextCounts[updated.status] ?? 0) + 1;
        }
        const nextItems = previous.items
          .map((item) => (item.id === id ? updated : item))
          .filter((item) => statusFilter === "all" || item.status === statusFilter);
        return { ...previous, items: nextItems, counts: nextCounts };
      });
      setEditingId(null);
      toast.success("反馈状态已更新");
    } catch (error) {
      toast.error(`无法更新反馈状态：${webErrorMessage(error)}`);
    } finally {
      setSavingId(null);
    }
  };

  const handleResendEmail = async (id: string) => {
    setResendingId(id);
    try {
      const updated = await resendOpsUserFeedbackEmail(id);
      setData((previous) => (previous ? { ...previous, items: previous.items.map((item) => (item.id === id ? updated : item)) } : previous));
      if (updated.emailStatus === "sent") toast.success(`已发送至 ${USER_FEEDBACK_EMAIL}`);
      else toast.error(updated.emailError || "邮件未能发出，请检查 SMTP 配置。");
    } catch (error) {
      toast.error(`无法发送邮件：${webErrorMessage(error)}`);
    } finally {
      setResendingId(null);
    }
  };

  const counts = data?.counts ?? { all: 0, open: 0, reviewing: 0, resolved: 0, closed: 0 };
  const items = data?.items ?? [];

  return (
    <>
      <OpsCard
        title="用户反馈"
        description="用户提交的问题报错、功能建议与体验吐槽；填写处理备注后会同步展示在用户的“我的反馈”中"
        trailing={<span className="font-mono text-caption text-text-3">待处理 {counts.open} / 共 {counts.all}</span>}
        refresh={{ label: "刷新用户反馈列表", loading, onRefresh: () => void refresh() }}
      >
        <OpsBody>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <select
              aria-label="按处理状态筛选反馈"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
              className={inputClasses({ size: "sm", className: "w-40" })}
            >
              <option value="all">全部状态（{counts.all}）</option>
              <option value="open">待处理（{counts.open}）</option>
              <option value="reviewing">跟进中（{counts.reviewing}）</option>
              <option value="resolved">已解决（{counts.resolved}）</option>
              <option value="closed">已关闭（{counts.closed}）</option>
            </select>
            <select
              aria-label="按反馈类型筛选"
              value={categoryFilter}
              onChange={(event) => setCategoryFilter(event.target.value as CategoryFilter)}
              className={inputClasses({ size: "sm", className: "w-36" })}
            >
              <option value="all">全部类型</option>
              {USER_FEEDBACK_CATEGORIES.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
            <form
              className="flex min-w-48 flex-1 items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setAppliedQuery(query.trim());
              }}
            >
              <Input
                aria-label="搜索反馈内容、联系方式或用户"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索内容、联系方式或用户名"
                className="h-sm"
              />
              <Button variant="secondary" size="sm" type="submit">搜索</Button>
            </form>
          </div>

          <OpsRows label="用户反馈列表">
            {items.length === 0 ? (
              <OpsNothing>{loading ? "正在读取反馈记录" : "当前筛选条件下暂无用户反馈。"}</OpsNothing>
            ) : (
              items.map((item) => {
                const editing = editingId === item.id;
                return (
                  <li
                    key={item.id}
                    className="border-t border-border bg-surface px-3.5 py-3 text-ui first:border-t-0"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <MessageSquareHeart size={16} className="shrink-0 text-accent" aria-hidden="true" />
                      <span className="rounded bg-surface-2 px-2 py-0.5 text-caption text-text">
                        {userFeedbackCategoryLabel(item.category)}
                      </span>
                      <span className={cn("rounded px-2 py-0.5 text-caption", statusTone(item.status))}>
                        {userFeedbackStatusLabel(item.status)}
                      </span>
                      <span className="text-ui font-semibold text-text">{item.userName || item.userId}</span>
                      <CopyId value={item.id} label="复制反馈编号" />
                      {item.pagePath && (
                        <span className="font-mono text-caption text-text-3">{item.pagePath}</span>
                      )}
                      <span className="ml-auto font-mono text-caption text-text-3">{formatDateTime(item.createdAt)}</span>
                    </div>

                    <p className="mt-2 whitespace-pre-wrap break-words text-ui text-text">{item.content}</p>

                    {item.attachments.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {item.attachments.map((att) => {
                          const url = userFeedbackAttachmentUrl(item.id, att.id);
                          return (
                            <span key={att.id} className="inline-block h-16 w-20 overflow-hidden rounded border border-border bg-surface-1">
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

                    <div className="mt-2 flex flex-wrap items-center gap-3 text-caption text-text-3">
                      {item.contact && (
                        <span className="inline-flex items-center gap-1">
                          <span>联系方式：{item.contact}</span>
                          <CopyId value={item.contact} label="复制联系方式" />
                        </span>
                      )}
                      {item.handledBy && <span>最近处理：{item.handledBy}</span>}
                      <span className={item.emailStatus === "failed" ? "text-error" : undefined}>
                        {emailStatusText(item.emailStatus)}
                      </span>
                    </div>

                    {item.operatorNote && !editing && (
                      <div className="mt-2 rounded border border-border bg-surface-1 px-3 py-2 text-ui text-text-2">
                        <span className="text-caption text-text-3">回复备注：</span>
                        <span className="whitespace-pre-wrap break-words">{item.operatorNote}</span>
                      </div>
                    )}

                    {editing ? (
                      <div className="mt-3 space-y-2.5 rounded-card border border-border bg-surface-1 p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <label htmlFor={`status-${item.id}`} className="text-caption text-text-3">处理状态</label>
                          <select
                            id={`status-${item.id}`}
                            value={draftStatus}
                            onChange={(event) => setDraftStatus(event.target.value as UserFeedbackStatus)}
                            className={inputClasses({ size: "sm", className: "w-32" })}
                          >
                            {STATUS_OPTIONS.map((value) => (
                              <option key={value} value={value}>{USER_FEEDBACK_STATUS_LABELS[value]}</option>
                            ))}
                          </select>
                        </div>
                        <Textarea
                          label="处理备注（用户可在“我的反馈”中看到）"
                          rows={3}
                          maxLength={2000}
                          value={draftNote}
                          onChange={(event) => setDraftNote(event.target.value)}
                          placeholder="说明定位进展、已修复版本或回访结论"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <Button variant="secondary" size="sm" type="button" disabled={savingId === item.id} onClick={() => setEditingId(null)}>
                            取消
                          </Button>
                          <Button variant="primary" size="sm" type="button" loading={savingId === item.id} onClick={() => void saveEdit(item.id)}>
                            {savingId === item.id ? "正在保存" : "保存更新"}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-2.5 flex flex-wrap justify-end gap-2">
                        <Button
                          variant="text"
                          size="sm"
                          type="button"
                          loading={resendingId === item.id}
                          onClick={() => void handleResendEmail(item.id)}
                        >
                          {resendingId === item.id ? "正在发送" : item.emailStatus === "sent" ? "重发邮件" : "补发至邮箱"}
                        </Button>
                        <Button variant="secondary" size="sm" type="button" onClick={() => startEdit(item)}>
                          处理或回复
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })
            )}
          </OpsRows>
        </OpsBody>
      </OpsCard>

      {previewImage && (
        <FormDialog
          title={previewImage.alt || "反馈截图预览"}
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
