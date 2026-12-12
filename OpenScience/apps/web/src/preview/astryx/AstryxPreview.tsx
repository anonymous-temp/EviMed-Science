import { useEffect, useMemo, useRef, useState } from "react";
import { Button, CheckboxInput, Dialog, DialogHeader, Drawer, Popover, TextArea, TextInput } from "@astryxdesign/core";
import { ChatComposer, ChatComposerDrawer, ChatMessage, ChatMessageBubble, ChatSendButton } from "@astryxdesign/core/Chat";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { butterTheme } from "@astryxdesign/theme-butter/built";
import { chocolateTheme } from "@astryxdesign/theme-chocolate/built";
import { matchaTheme } from "@astryxdesign/theme-matcha/built";
import { stoneTheme } from "@astryxdesign/theme-stone/built";
import { gothicTheme } from "@astryxdesign/theme-gothic/built";
import { y2kTheme } from "@astryxdesign/theme-y2k/built";
import { ArrowUpRight, ChartNoAxesColumn, Check, ChevronDown, ChevronRight, FileText, FolderOpen, Library, Menu, MessageSquare, Monitor, Moon, Palette, PanelLeftClose, PanelLeftOpen, Paperclip, PenLine, Plus, Search, Sun, X } from "lucide-react";
import { EviMedMark } from "../../components/brand/EviMedMark";
import { isSubmitKey } from "../../lib/compositionKeys";

type Mode = "light" | "dark" | "system";
const themes = {
  neutral: { label: "中性", theme: neutralTheme },
  butter: { label: "黄油", theme: butterTheme },
  chocolate: { label: "巧克力", theme: chocolateTheme },
  matcha: { label: "抹茶", theme: matchaTheme },
  stone: { label: "岩石", theme: stoneTheme },
  gothic: { label: "哥特", theme: gothicTheme },
  y2k: { label: "Y2K", theme: y2kTheme },
};
type ThemeName = keyof typeof themes;

const projects = [
  { id: "evidence", title: "心血管结局研究" },
  { id: "grant", title: "课题申报" },
  { id: "reading", title: "文献阅读" },
];
const sampleFiles = [
  { id: "question", title: "研究问题与范围.docx", projectId: "evidence", detail: "心血管结局研究 · 文档样例" },
  { id: "evidence-table", title: "文献整理表.xlsx", projectId: "evidence", detail: "心血管结局研究 · 表格样例" },
  { id: "grant-outline", title: "申报书提纲.docx", projectId: "grant", detail: "课题申报 · 文档样例" },
  { id: "reading-notes", title: "主题阅读笔记.md", projectId: "reading", detail: "文献阅读 · 笔记样例" },
];
const demoReply = "这是一条界面演示回复，尚未连接 AI。";

interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
  fileIds: string[];
}
interface Conversation {
  id: string;
  title: string;
  projectId: string | null;
  messages: Message[];
  draft: string;
  fileIds: string[];
}
function emptyConversation(projectId: string | null): Conversation {
  return { id: crypto.randomUUID(), title: "新对话", projectId, messages: [], draft: "", fileIds: [] };
}
const initialConversations: Conversation[] = [
  { id: "welcome", title: "新对话", projectId: null, messages: [], draft: "", fileIds: [] },
  {
    id: "reading-example", title: "梳理这周的阅读方向", projectId: "reading", draft: "", fileIds: [],
    messages: [
      { id: "reading-question", role: "user", text: "帮我把这周的阅读方向整理成一个清晰的提纲。", fileIds: [] },
      { id: "reading-reply", role: "assistant", text: demoReply, fileIds: [] },
    ],
  },
  {
    id: "grant-example", title: "准备研究计划提纲", projectId: "grant", draft: "", fileIds: [],
    messages: [
      { id: "grant-question", role: "user", text: "我想先为课题申报准备一份研究计划提纲。", fileIds: [] },
      { id: "grant-reply", role: "assistant", text: demoReply, fileIds: [] },
    ],
  },
];
const suggestions = [
  { label: "帮我起草", prompt: "帮我起草一份研究计划提纲。", icon: PenLine },
  { label: "分析资料", prompt: "我想分析一份资料，先帮我梳理分析思路。", icon: ChartNoAxesColumn },
  { label: "研究文献", prompt: "围绕一个研究问题，帮我制定文献检索思路。", icon: Search },
];

/**
 * Anatomy: a conversation column, collapsible project sidebar, and sample library.
 * Variants: seven upstream themes and light, dark, or system appearance.
 * States: empty or populated conversations, per-conversation drafts and sample context.
 * Hit area: Astryx owns every button, field, checkbox, popover, and dialog.
 * Keyboard: guarded Enter submits, Shift+Enter and IME confirmation keep editing.
 * Long content: scoped CSS wraps messages and bounds sidebar titles and file names.
 * Theme: built upstream themes own all colors and component appearance.
 * Responsive: the desktop sidebar collapses and mobile navigation uses an upstream Drawer.
 * Verification: coordinating task records lint, type, build, and browser evidence.
 */
export function AstryxPreview() {
  const [themeName, setThemeName] = useState<ThemeName>("neutral");
  const [mode, setMode] = useState<Mode>("system");
  const [conversations, setConversations] = useState(initialConversations);
  const [activeId, setActiveId] = useState("welcome");
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryQuery, setLibraryQuery] = useState("");
  const [librarySelection, setLibrarySelection] = useState<string[]>([]);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const active = conversations.find((conversation) => conversation.id === activeId) ?? conversations[0];
  const activeProject = projects.find((project) => project.id === active.projectId);
  const isEmpty = active.messages.length === 0;
  const recentConversations = conversations.filter((conversation) => conversation.messages.length > 0);
  const visibleFiles = useMemo(() => sampleFiles.filter((file) => `${file.title} ${file.detail}`.toLocaleLowerCase().includes(libraryQuery.trim().toLocaleLowerCase())), [libraryQuery]);

  useEffect(() => {
    if (active.messages.length > 0) endRef.current?.scrollIntoView({ block: "end" });
  }, [active.id, active.messages.length]);

  function updateActive(update: (conversation: Conversation) => Conversation) {
    setConversations((current) => current.map((conversation) => conversation.id === active.id ? update(conversation) : conversation));
  }

  function startConversation(projectId: string | null = null) {
    const conversation = emptyConversation(projectId);
    setConversations((current) => [conversation, ...current]);
    setActiveId(conversation.id);
    setMobileOpen(false);
    setScopeOpen(false);
    setAnnouncement(projectId ? `已切换到${projects.find((project) => project.id === projectId)?.title}的新对话` : "已打开新对话");
    textareaRef.current?.focus({ preventScroll: true });
  }

  function switchConversation(conversation: Conversation) {
    setActiveId(conversation.id);
    setExpandedProjectId(conversation.projectId);
    setMobileOpen(false);
  }

  function sendMessage(value: string) {
    const text = value.trim();
    if (!text) return;
    const messages: Message[] = [
      { id: crypto.randomUUID(), role: "user", text, fileIds: active.fileIds },
      { id: crypto.randomUUID(), role: "assistant", text: demoReply, fileIds: [] },
    ];
    updateActive((conversation) => ({ ...conversation, title: conversation.messages.length === 0 ? text.slice(0, 28) : conversation.title, messages: [...conversation.messages, ...messages], draft: "", fileIds: [] }));
    setAnnouncement(demoReply);
    textareaRef.current?.focus({ preventScroll: true });
  }

  function openLibrary() {
    setLibrarySelection(active.fileIds);
    setLibraryQuery("");
    setMobileOpen(false);
    setLibraryOpen(true);
  }

  function applyLibrarySelection() {
    updateActive((conversation) => ({ ...conversation, fileIds: librarySelection }));
    setLibraryOpen(false);
    setAnnouncement(`已添加${librarySelection.length}份样例资料名称，未读取文件内容`);
  }

  function appearancePanel() {
    return <div className="chat-preview-appearance">
      <h2>外观</h2>
      <p className="chat-preview-control-label">主题</p>
      <div className="chat-preview-theme-options" role="group" aria-label="选择主题">
        {(Object.keys(themes) as ThemeName[]).map((name) => <Button key={name} label={themes[name].label} variant={themeName === name ? "secondary" : "ghost"} aria-pressed={themeName === name} data-theme-option={name} icon={themeName === name ? <Check size={16} /> : undefined} onClick={() => setThemeName(name)} />)}
      </div>
      <p className="chat-preview-control-label">明暗模式</p>
      <div className="chat-preview-mode-options" role="group" aria-label="选择明暗模式">
        {([
          { value: "light", label: "浅色", icon: Sun },
          { value: "dark", label: "深色", icon: Moon },
          { value: "system", label: "系统", icon: Monitor },
        ] as const).map(({ value, label, icon: Icon }) => <Button key={value} label={label} size="sm" icon={<Icon size={16} />} variant={mode === value ? "secondary" : "ghost"} aria-pressed={mode === value} onClick={() => setMode(value)} />)}
      </div>
    </div>;
  }

  function sidebarContent(prefix: string) {
    return <div className="chat-preview-sidebar-content">
      <div className="chat-preview-sidebar-header">
        <div className="chat-preview-brand"><EviMedMark /><span>EviMed</span></div>
        {prefix === "desktop" && <Button label="收起侧栏" tooltip="收起侧栏" isIconOnly variant="ghost" className="chat-preview-collapse" icon={<PanelLeftClose size={20} />} onClick={() => setSidebarOpen(false)} />}
        {prefix === "mobile" && <Button label="关闭侧栏" isIconOnly variant="ghost" icon={<X size={20} />} onClick={() => setMobileOpen(false)} />}
      </div>
      <div className="chat-preview-sidebar-actions">
        <Button label="新对话" variant="ghost" className="chat-preview-nav-button" icon={<Plus size={20} />} onClick={() => startConversation()} />
        <Button label="资料库" variant="ghost" className="chat-preview-nav-button" icon={<Library size={20} />} onClick={openLibrary} />
      </div>
      <section className="chat-preview-projects" aria-label="项目">
        <h2 className="chat-preview-section-heading">项目</h2>
        {projects.map((project) => <div key={project.id} className="chat-preview-project">
          <Button label={project.title} variant="ghost" className="chat-preview-nav-button" data-active={active.projectId === project.id ? "true" : "false"} icon={<FolderOpen size={16} />} endContent={expandedProjectId === project.id ? <ChevronDown size={16} /> : <ChevronRight size={16} />} aria-expanded={expandedProjectId === project.id} aria-controls={`${prefix}-project-${project.id}`} onClick={() => {
            setExpandedProjectId((current) => current === project.id ? null : project.id);
            if (active.projectId !== project.id) startConversation(project.id);
          }} />
          <div id={`${prefix}-project-${project.id}`} className="chat-preview-project-conversations" hidden={expandedProjectId !== project.id}>
            <Button label="新建项目对话" variant="ghost" className="chat-preview-nav-button" size="sm" icon={<Plus size={16} />} onClick={() => startConversation(project.id)} />
            {recentConversations.filter((conversation) => conversation.projectId === project.id).map((conversation) => <Button key={conversation.id} label={conversation.title} variant="ghost" size="sm" className="chat-preview-nav-button" aria-current={active.id === conversation.id ? "page" : undefined} onClick={() => switchConversation(conversation)} />)}
          </div>
        </div>)}
      </section>
      <section className="chat-preview-recents" aria-label="近期对话">
        <h2 className="chat-preview-section-heading">近期对话</h2>
        {recentConversations.map((conversation) => <Button key={conversation.id} label={conversation.title} variant="ghost" className="chat-preview-nav-button" data-active={active.id === conversation.id ? "true" : "false"} aria-current={active.id === conversation.id ? "page" : undefined} icon={<MessageSquare size={16} />} onClick={() => switchConversation(conversation)} />)}
      </section>
      <div className="chat-preview-sidebar-footer">
        <Popover label="外观设置" placement="above" alignment="start" width="19rem" content={appearancePanel()}>
          <Button label="外观" variant="ghost" className="chat-preview-appearance-trigger" icon={<Palette size={20} />} endContent={<span className="chat-preview-current-theme">{themes[themeName].label}</span>} />
        </Popover>
        <Button label="返回 EviMed" href="/app" variant="ghost" size="sm" className="chat-preview-nav-button" icon={<ArrowUpRight size={16} />} />
      </div>
    </div>;
  }

  return <Theme theme={themes[themeName].theme} mode={mode}>
    <div className="astryx-preview chat-preview" data-sidebar={sidebarOpen ? "open" : "closed"}>
      <a className="chat-preview-skip" href="#chat-preview-main">跳转到对话</a>
      <aside className="chat-preview-sidebar" aria-label="工作空间侧栏" hidden={!sidebarOpen}>{sidebarContent("desktop")}</aside>
      <main id="chat-preview-main" className="chat-preview-main" tabIndex={-1}>
        <header className="chat-preview-topbar">
          <div className="chat-preview-topbar-start">
            <Button label="打开侧栏" tooltip="打开侧栏" isIconOnly variant="ghost" className="chat-preview-mobile-trigger" icon={<Menu size={20} />} onClick={() => setMobileOpen(true)} />
            {!sidebarOpen && <Button label="展开侧栏" tooltip="展开侧栏" isIconOnly variant="ghost" className="chat-preview-desktop-trigger" icon={<PanelLeftOpen size={20} />} onClick={() => setSidebarOpen(true)} />}
            <Popover label="选择对话范围" isOpen={scopeOpen} onOpenChange={setScopeOpen} width="18rem" content={<div className="chat-preview-scope-menu"><p className="chat-preview-control-label">在这里开始新对话</p><Button label="EviMed" variant="ghost" className="chat-preview-nav-button" icon={<MessageSquare size={16} />} onClick={() => startConversation()} />{projects.map((project) => <Button key={project.id} label={project.title} variant="ghost" className="chat-preview-nav-button" icon={<FolderOpen size={16} />} onClick={() => { setExpandedProjectId(project.id); startConversation(project.id); }} />)}</div>}>
              <Button label={activeProject?.title ?? "EviMed"} variant="ghost" className="chat-preview-topbar-title" endContent={<ChevronDown size={16} />} />
            </Popover>
          </div>
          <Button label="界面预览 · 示例数据" variant="ghost" size="sm" className="chat-preview-demo-label" tooltip="这份预览没有连接 AI，内容仅保留在本次浏览中" onClick={() => setHelpOpen(true)} />
        </header>

        <div className="chat-preview-body" data-empty={isEmpty ? "true" : "false"}>
          {isEmpty && <section className="chat-preview-welcome"><h1>今天想完成什么？</h1>{activeProject && <p className="chat-preview-scope-caption">在“{activeProject.title}”中开始</p>}</section>}
          {!isEmpty && <section className="chat-preview-conversation" role="log" aria-label="样例对话" aria-live="off">
            {active.messages.map((message) => <ChatMessage key={message.id} sender={message.role} className="chat-preview-message" data-role={message.role} aria-label={message.role === "user" ? "你的消息" : "EviMed 演示回复"} avatar={message.role === "assistant" ? <div className="chat-preview-message-avatar"><EviMedMark /></div> : undefined}>
              <ChatMessageBubble className="chat-preview-message-body" variant={message.role === "user" ? "filled" : "ghost"}>
                {message.fileIds.length > 0 && <div className="chat-preview-message-context">{message.fileIds.map((id) => <span className="chat-preview-context-chip" key={id}><FileText size={16} aria-hidden="true" />{sampleFiles.find((file) => file.id === id)?.title}<span>样例</span></span>)}</div>}
                <p>{message.text}</p>
              </ChatMessageBubble>
            </ChatMessage>)}
            <div ref={endRef} className="chat-preview-message-end" />
          </section>}

          <div className="chat-preview-composer-area" data-start={isEmpty ? "true" : "false"}>
            <ChatComposer className="chat-preview-composer" value={active.draft} onChange={(draft) => updateActive((conversation) => ({ ...conversation, draft }))} onSubmit={sendMessage}
              drawer={active.fileIds.length > 0 ? <ChatComposerDrawer label="样例资料"><div className="chat-preview-composer-context" aria-label="选中的样例资料">{active.fileIds.map((id) => <span className="chat-preview-context-chip" key={id}><FileText size={16} aria-hidden="true" /><span>{sampleFiles.find((file) => file.id === id)?.title}</span><Button label={`移除${sampleFiles.find((file) => file.id === id)?.title}`} isIconOnly variant="ghost" size="sm" icon={<X size={16} />} onClick={() => updateActive((conversation) => ({ ...conversation, fileIds: conversation.fileIds.filter((fileId) => fileId !== id) }))} /></span>)}</div></ChatComposerDrawer> : undefined}
              input={<TextArea label="发送消息" isLabelHidden value={active.draft} onChange={(draft) => updateActive((conversation) => ({ ...conversation, draft }))} placeholder="描述你的问题，或添加资料开始" rows={2} width="100%" ref={textareaRef} containerClassName="chat-preview-input-field" controlClassName="chat-preview-input-control" aria-describedby="chat-preview-composer-help" onKeyDown={(event) => { if (isSubmitKey(event)) { event.preventDefault(); sendMessage(active.draft); } }} />}
              footerActions={<><Button label="添加资料" tooltip="选择样例资料" variant="ghost" isIconOnly icon={<Paperclip size={20} />} onClick={openLibrary} /><span className="chat-preview-composer-scope">{activeProject?.title ?? "通用对话"}</span></>}
              sendButton={<ChatSendButton aria-label="发送消息" className="chat-preview-send" />}
            />
            <p id="chat-preview-composer-help" className="chat-preview-composer-help">界面演示，尚未连接 AI。Enter 发送，Shift+Enter 换行。</p>
          </div>
          {isEmpty && <div className="chat-preview-suggestions" role="group" aria-label="试试这些任务">{suggestions.map(({ label, prompt, icon: Icon }) => <Button key={label} label={label} variant="ghost" icon={<Icon size={16} />} onClick={() => { updateActive((conversation) => ({ ...conversation, draft: prompt })); textareaRef.current?.focus({ preventScroll: true }); }} />)}</div>}
        </div>
      </main>

      <Drawer isOpen={mobileOpen} onOpenChange={setMobileOpen} className="chat-preview-mobile-sidebar" label="工作空间" side="start" width={300} padding={0}>
        {sidebarContent("mobile")}
      </Drawer>
      <Dialog isOpen={libraryOpen} onOpenChange={setLibraryOpen} purpose="form" width="min(34rem, 100%)">
        <DialogHeader title="添加资料" onOpenChange={setLibraryOpen} />
        <div className="chat-preview-library">
          <p className="chat-preview-library-description">选择样例文件名称添加到输入区。这里没有文件内容，也不会读取你的真实资料。</p>
          <TextInput label="搜索样例资料" isLabelHidden type="search" value={libraryQuery} onChange={setLibraryQuery} hasClear placeholder="搜索资料" width="100%" startIcon={<Search size={16} />} containerClassName="chat-preview-library-search" />
          <div className="chat-preview-library-list">{visibleFiles.map((file) => <div className="chat-preview-library-row" key={file.id}><CheckboxInput label={file.title} description={file.detail} value={librarySelection.includes(file.id)} onChange={(checked) => setLibrarySelection((current) => checked ? [...current, file.id] : current.filter((id) => id !== file.id))} /></div>)}{visibleFiles.length === 0 && <p className="chat-preview-library-empty">没有匹配的样例资料。</p>}</div>
          <div className="chat-preview-dialog-actions"><Button label="取消" variant="ghost" onClick={() => setLibraryOpen(false)} /><Button label={librarySelection.length ? `添加 ${librarySelection.length} 份样例` : "不添加资料"} variant="primary" onClick={applyLibrarySelection} /></div>
        </div>
      </Dialog>
      <Dialog isOpen={helpOpen} onOpenChange={setHelpOpen} width="min(30rem, 100%)">
        <DialogHeader title="界面预览" onOpenChange={setHelpOpen} />
        <div className="chat-preview-help"><p>可以新建和切换对话、选择项目、添加样例资料名称，以及切换七种主题。</p><p>这份预览尚未连接 AI，不会执行检索、生成文件或读取真实资料。对话和选择仅保留在本次浏览中，刷新后恢复。</p><Button label="继续体验" variant="primary" onClick={() => setHelpOpen(false)} /></div>
      </Dialog>
      <div className="chat-preview-screen-reader" role="status" aria-live="polite">{announcement}</div>
    </div>
  </Theme>;
}
