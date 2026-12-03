"use client";

import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  Check,
  Columns2,
  Copy,
  Download,
  Eye,
  FileCode2,
  FilePenLine,
  FileText,
  LoaderCircle,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { httpRequest, request } from "@/lib/request";
import { useAuthGuard } from "@/lib/use-auth-guard";
import { copyKnowledgeText, KnowledgeMarkdown } from "./knowledge-markdown";

type Scope = "public" | "mine";
type Visibility = "public" | "private";
type CreateMode = "upload" | "write";
type TextFormat = "md" | "txt";
type ReadViewMode = "rendered" | "source";
type EditViewMode = "split" | "edit" | "preview";

type DocumentItem = {
  id: string;
  title: string;
  description: string;
  tags: string[];
  visibility: Visibility;
  is_mine: boolean;
  filename: string;
  size: number;
  created_at: string;
  updated_at: string;
};

type DocumentPage = { items: DocumentItem[]; has_more: boolean };
type PreviewResult = { kind: "text"; text: string; truncated: boolean } | { kind: "download" };
type ContentResult = { text: string; format: "markdown" | "text"; filename: string; size: number; updated_at: string };
type Editor = { kind: "upload" } | { kind: "edit"; item: DocumentItem };
type PreviewTarget = { item: DocumentItem; startEditing?: boolean };

const PAGE_SIZE = 20;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_EDIT_BYTES = 2 * 1024 * 1024;
const dateFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium" });

function bytesLabel(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function isMarkdownFilename(filename: string) {
  return filename.toLowerCase().endsWith(".md");
}

function isTextFilename(filename: string) {
  const lower = filename.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".txt");
}

function DocumentPreviewDialog({
  item,
  startEditing = false,
  onClose,
  onDownload,
  onOpenMetadataEditor,
  onUpdated,
}: {
  item: DocumentItem;
  startEditing?: boolean;
  onClose: () => void;
  onDownload: () => void;
  onOpenMetadataEditor: (item: DocumentItem) => void;
  onUpdated: (item: DocumentItem) => void;
}) {
  const isMarkdown = isMarkdownFilename(item.filename);
  const isText = isTextFilename(item.filename);

  const [loading, setLoading] = useState(isText);
  const [error, setError] = useState("");
  const [fullText, setFullText] = useState<string | null>(null);
  const [fallbackPreview, setFallbackPreview] = useState<{ text: string; truncated: boolean } | null>(null);
  const [readMode, setReadMode] = useState<ReadViewMode>("rendered");
  const [copied, setCopied] = useState(false);

  const [editingBody, setEditingBody] = useState(false);
  const [draft, setDraft] = useState("");
  const [editMode, setEditMode] = useState<EditViewMode>(() =>
    typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches ? "split" : "edit",
  );
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState<"cancel" | "close" | null>(null);

  useEffect(() => {
    if (!isText) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setFullText(null);
    setFallbackPreview(null);

    void request
      .get<ContentResult>(`/api/knowledge/${item.id}/content`, { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setFullText(data.text);
        setDraft(data.text);
        if (startEditing && item.is_mine) {
          setEditingBody(true);
        }
        setLoading(false);
      })
      .catch(async (reason: unknown) => {
        if (controller.signal.aborted) return;
        const message = reason instanceof Error ? reason.message : "加载正文失败";
        if (message.includes("2 MB")) {
          try {
            const { data } = await request.get<PreviewResult>(`/api/knowledge/${item.id}/preview`, {
              signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            if (data.kind === "text") {
              setFallbackPreview({ text: data.text, truncated: data.truncated });
              setLoading(false);
              return;
            }
          } catch {
            // Fall through to showing error message.
          }
        }
        if (!controller.signal.aborted) {
          setError(message);
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [item.id, item.is_mine, isText, startEditing]);

  const activeText = fullText ?? fallbackPreview?.text ?? "";
  const canEditBody = item.is_mine && fullText !== null;
  const isDirty = editingBody && fullText !== null && draft !== fullText;

  function handleRequestClose() {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard("close");
      return;
    }
    onClose();
  }

  function handleCancelEditing() {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard("cancel");
      return;
    }
    setEditingBody(false);
    setConfirmDiscard(null);
  }

  async function handleSaveBody() {
    if (saving || !canEditBody) return;
    if (!draft) {
      toast.error("文档正文不能为空");
      return;
    }
    if (new TextEncoder().encode(draft).length > MAX_TEXT_EDIT_BYTES) {
      toast.error("在线编辑仅支持 2 MB 以内的文本文档");
      return;
    }
    setSaving(true);
    try {
      const updated = await httpRequest<DocumentItem>(`/api/knowledge/${item.id}/content`, {
        method: "PUT",
        body: { content: draft },
      });
      setFullText(draft);
      setEditingBody(false);
      setConfirmDiscard(null);
      onUpdated(updated);
      toast.success("文档正文已保存");
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyAll() {
    if (!activeText) return;
    if (await copyKnowledgeText(activeText)) {
      setCopied(true);
      toast.success("已复制文档全文");
      window.setTimeout(() => setCopied(false), 1800);
    }
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void handleSaveBody();
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) handleRequestClose(); }}>
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          if (saving || isDirty) {
            event.preventDefault();
            if (!saving) setConfirmDiscard("close");
          }
        }}
        onPointerDownOutside={(event) => {
          if (saving || isDirty) {
            event.preventDefault();
            if (!saving) setConfirmDiscard("close");
          }
        }}
        onInteractOutside={(event) => {
          if (saving || isDirty) event.preventDefault();
        }}
        className={`flex h-[min(88dvh,860px)] max-w-none flex-col gap-0 overflow-hidden p-0 transition-[width] duration-150 ${
          editingBody ? "w-[min(96vw,1240px)]" : "w-[min(94vw,1080px)]"
        }`}
      >
        <DialogHeader className="flex shrink-0 flex-row items-start justify-between gap-4 border-b px-6 py-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle className="[overflow-wrap:anywhere] text-base font-semibold leading-snug">
                {item.title}
              </DialogTitle>
              {editingBody && (
                <Badge variant={isDirty ? "default" : "secondary"}>
                  {isDirty ? "未保存修改" : "编辑正文"}
                </Badge>
              )}
            </div>
            <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs [overflow-wrap:anywhere]">
              <span>{item.filename}</span>
              <span>·</span>
              <span>{bytesLabel(item.size)}</span>
              <span>·</span>
              <span>{dateFormat.format(new Date(item.updated_at))}</span>
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={handleRequestClose}>
            关闭
          </Button>
        </DialogHeader>

        {!loading && !error && isText && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-6 py-2.5">
            {editingBody ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {isMarkdown && (
                    <div className="inline-flex rounded-lg border bg-background p-0.5 text-xs" role="group" aria-label="编辑器视图">
                      {([
                        ["split", "分栏", Columns2],
                        ["edit", "编辑", FilePenLine],
                        ["preview", "预览", Eye],
                      ] as const).map(([mode, label, Icon]) => (
                        <button
                          key={mode}
                          type="button"
                          aria-pressed={editMode === mode}
                          onClick={() => setEditMode(mode)}
                          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors ${
                            editMode === mode
                              ? "bg-muted font-medium text-foreground"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          <Icon aria-hidden="true" className="size-3.5" />
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  <span className="text-xs text-muted-foreground tabular-nums">{draft.length.toLocaleString()} 字符</span>
                </div>
                <span className="hidden text-xs text-muted-foreground sm:inline">Ctrl / Cmd + S 快速保存</span>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {isMarkdown && fullText !== null && (
                    <div className="inline-flex rounded-lg border bg-background p-0.5 text-xs" role="group" aria-label="文档展示模式">
                      <button
                        type="button"
                        aria-pressed={readMode === "rendered"}
                        onClick={() => setReadMode("rendered")}
                        className={`rounded-md px-2.5 py-1 transition-colors ${
                          readMode === "rendered"
                            ? "bg-muted font-medium text-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        排版
                      </button>
                      <button
                        type="button"
                        aria-pressed={readMode === "source"}
                        onClick={() => setReadMode("source")}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors ${
                          readMode === "source"
                            ? "bg-muted font-medium text-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <FileCode2 aria-hidden="true" className="size-3.5" />
                        源码
                      </button>
                    </div>
                  )}
                  {activeText && (
                    <Button type="button" size="sm" variant="outline" className="h-8 text-xs" onClick={() => void handleCopyAll()}>
                      {copied ? <Check aria-hidden="true" className="size-3.5" /> : <Copy aria-hidden="true" className="size-3.5" />}
                      {copied ? "已复制全文" : "复制全文"}
                    </Button>
                  )}
                </div>
                {canEditBody && (
                  <Button type="button" size="sm" onClick={() => setEditingBody(true)}>
                    <FilePenLine aria-hidden="true" className="size-3.5" />
                    编辑正文
                  </Button>
                )}
              </>
            )}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {error ? (
            <p role="alert" className="text-sm text-destructive">{error}</p>
          ) : loading ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              正在加载文档内容…
            </p>
          ) : !isText ? (
            <div className="grid min-h-48 place-content-center justify-items-center gap-2 rounded-xl border bg-muted/25 p-6 text-center">
              <FileText aria-hidden="true" className="size-7 text-muted-foreground" />
              <p className="text-sm text-muted-foreground">此格式暂不支持在线预览，请下载原文件查看。在线预览与编辑支持 Markdown 与 TXT 文档。</p>
            </div>
          ) : editingBody ? (
            <div className={`grid h-full min-h-[380px] gap-4 ${isMarkdown && editMode === "split" ? "lg:grid-cols-2" : ""}`}>
              {(!isMarkdown || editMode !== "preview") && (
                <div className="flex min-h-0 flex-col">
                  <textarea
                    aria-label="编辑文档正文"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={handleEditorKeyDown}
                    spellCheck={false}
                    className="h-full min-h-[360px] w-full flex-1 resize-none rounded-xl border border-input bg-background p-4 font-mono text-sm leading-6 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              )}
              {isMarkdown && editMode !== "edit" && (
                <div className="min-h-0 overflow-y-auto rounded-xl border bg-muted/20 p-5">
                  <KnowledgeMarkdown text={draft} />
                </div>
              )}
            </div>
          ) : fallbackPreview ? (
            <div className="space-y-3">
              <p className="rounded-lg border bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground">
                文档超过 2 MB，仅预览开头部分；如需修改内容，请下载后本地编辑并重新上传替换原文件。
              </p>
              <pre
                aria-label="文档正文"
                tabIndex={0}
                className="overflow-auto whitespace-pre-wrap rounded-xl border bg-muted/30 p-5 font-mono text-sm leading-relaxed [overflow-wrap:anywhere]"
              >
                {fallbackPreview.text}
              </pre>
            </div>
          ) : isMarkdown && readMode === "rendered" ? (
            <div className="mx-auto max-w-4xl">
              <KnowledgeMarkdown text={activeText} />
            </div>
          ) : (
            <pre
              aria-label="文档正文"
              tabIndex={0}
              className="overflow-auto whitespace-pre-wrap rounded-xl border bg-muted/30 p-5 font-mono text-sm leading-relaxed [overflow-wrap:anywhere]"
            >
              {activeText}
            </pre>
          )}
        </div>

        {confirmDiscard && (
          <div role="alert" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-muted/60 px-6 py-2.5 text-sm">
            <span className="text-foreground">有未保存的正文修改，确定放弃吗？</span>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setConfirmDiscard(null)}>
                继续编辑
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => {
                  const action = confirmDiscard;
                  setConfirmDiscard(null);
                  setEditingBody(false);
                  if (fullText !== null) setDraft(fullText);
                  if (action === "close") onClose();
                }}
              >
                放弃修改
              </Button>
            </div>
          </div>
        )}

        <DialogFooter className="flex shrink-0 flex-row flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-6 py-3 sm:justify-between">
          {editingBody ? (
            <>
              <span className="text-xs text-muted-foreground">保存后将同步更新文档大小与内容检索索引</span>
              <div className="ml-auto flex items-center gap-2">
                <Button type="button" variant="outline" disabled={saving} onClick={handleCancelEditing}>
                  取消
                </Button>
                <Button type="button" disabled={saving} onClick={() => void handleSaveBody()}>
                  {saving && <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />}
                  保存正文
                </Button>
              </div>
            </>
          ) : (
            <>
              <div>
                {item.is_mine && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      onClose();
                      onOpenMetadataEditor(item);
                    }}
                  >
                    <Pencil aria-hidden="true" className="size-3.5" />
                    编辑信息 / 替换文件
                  </Button>
                )}
              </div>
              <Button type="button" variant="outline" onClick={onDownload} className="ml-auto">
                <Download aria-hidden="true" />
                下载原文件
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DocumentEditor({
  editor,
  busy,
  onSubmit,
  onOpenBodyEditor,
}: {
  editor: Editor;
  busy: boolean;
  onSubmit: (payload: {
    mode: "upload" | "write" | "edit";
    formData?: FormData;
    writeBody?: {
      title: string;
      description: string;
      tags: string;
      visibility: Visibility;
      format: TextFormat;
      content: string;
    };
    editMeta?: { title: string; description: string; tags: string; visibility: Visibility; replacementFile: File | null };
  }) => void;
  onOpenBodyEditor?: (item: DocumentItem) => void;
}) {
  const item = editor.kind === "edit" ? editor.item : undefined;
  const [createMode, setCreateMode] = useState<CreateMode>("upload");
  const [title, setTitle] = useState(item?.title ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [tags, setTags] = useState(item?.tags.join(", ") ?? "");
  const [visibility, setVisibility] = useState<Visibility>(item?.visibility ?? "private");
  const [format, setFormat] = useState<TextFormat>("md");
  const [content, setContent] = useState("");
  const [writePreview, setWritePreview] = useState(false);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      toast.error("请输入文档标题");
      return;
    }

    if (!item && createMode === "write") {
      if (!content) {
        toast.error("请输入文档正文");
        return;
      }
      if (new TextEncoder().encode(content).length > MAX_TEXT_EDIT_BYTES) {
        toast.error("在线新建正文不能超过 2 MB");
        return;
      }
      onSubmit({
        mode: "write",
        writeBody: { title: cleanTitle, description: description.trim(), tags: tags.trim(), visibility, format, content },
      });
      return;
    }

    const form = new FormData(event.currentTarget);
    if (!item) {
      const file = form.get("file");
      if (!(file instanceof File) || file.size === 0 || file.size > MAX_FILE_BYTES) {
        toast.error("请选择 20 MB 内的非空文档");
        return;
      }
      form.set("title", cleanTitle);
      form.set("description", description.trim());
      form.set("tags", tags.trim());
      form.set("visibility", visibility);
      onSubmit({ mode: "upload", formData: form });
      return;
    }

    const replacement = form.get("replacementFile");
    const replacementFile = replacement instanceof File && replacement.size > 0 ? replacement : null;
    if (replacementFile && replacementFile.size > MAX_FILE_BYTES) {
      toast.error("替换文件不能超过 20 MB");
      return;
    }
    onSubmit({
      mode: "edit",
      editMeta: {
        title: cleanTitle,
        description: description.trim(),
        tags: tags.trim(),
        visibility,
        replacementFile,
      },
    });
  }

  return (
    <form className="min-w-0 space-y-4" onSubmit={handleSubmit}>
      <DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
          <DialogTitle>{item ? "编辑文档信息" : "投稿文档"}</DialogTitle>
          {item && isTextFilename(item.filename) && onOpenBodyEditor && (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onOpenBodyEditor(item)}>
              <FilePenLine aria-hidden="true" className="size-3.5" />
              在线编辑正文
            </Button>
          )}
        </div>
        <DialogDescription className={item ? "break-all" : "sr-only"}>
          {item?.filename ?? "上传本地文档或在线编写 Markdown"}
        </DialogDescription>
      </DialogHeader>

      {!item && (
        <div role="group" aria-label="投稿方式" className="inline-flex rounded-lg border bg-muted/40 p-1">
          <button
            type="button"
            aria-pressed={createMode === "upload"}
            onClick={() => setCreateMode("upload")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors ${
              createMode === "upload" ? "bg-background font-medium text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Upload aria-hidden="true" className="size-3.5" />
            上传文件
          </button>
          <button
            type="button"
            aria-pressed={createMode === "write"}
            onClick={() => setCreateMode("write")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors ${
              createMode === "write" ? "bg-background font-medium text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <FilePenLine aria-hidden="true" className="size-3.5" />
            在线新建
          </button>
        </div>
      )}

      {!item && createMode === "upload" && (
        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
          文档文件
          <Input
            type="file"
            name="file"
            required
            accept=".pdf,.docx,.txt,.md"
            aria-describedby="knowledge-file-help"
            onChange={(event) => {
              const selected = event.target.files?.[0];
              if (selected && !title.trim()) {
                setTitle(selected.name.replace(/\.[^.]+$/, ""));
              }
            }}
          />
          <span id="knowledge-file-help" className="text-xs font-normal text-muted-foreground">
            PDF、DOCX、TXT 或 Markdown，最多 20 MB
          </span>
        </label>
      )}

      {item && (
        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
          替换原文件（可选）
          <Input
            type="file"
            name="replacementFile"
            accept=".pdf,.docx,.txt,.md"
            aria-describedby="knowledge-replace-help"
          />
          <span id="knowledge-replace-help" className="text-xs font-normal text-muted-foreground">
            留空则仅修改标题与属性；选择新文件将覆盖当前原文件（最多 20 MB）
          </span>
        </label>
      )}

      <div className={!item && createMode === "write" ? "grid gap-4 sm:grid-cols-[1fr_180px]" : ""}>
        <label className="grid gap-1.5 text-sm font-medium">
          标题
          <Input
            name="title"
            required
            maxLength={120}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="例如：AI 宠物常用提示词"
          />
        </label>
        {!item && createMode === "write" && (
          <label className="grid gap-1.5 text-sm font-medium">
            文档格式
            <select
              value={format}
              onChange={(event) => setFormat(event.target.value === "txt" ? "txt" : "md")}
              className="h-9 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="md">Markdown (.md)</option>
              <option value="txt">纯文本 (.txt)</option>
            </select>
          </label>
        )}
      </div>

      {!item && createMode === "write" && (
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">正文内容</span>
            {format === "md" && (
              <div className="inline-flex rounded-md border bg-muted/40 p-0.5 text-xs" role="group" aria-label="正文预览切换">
                <button
                  type="button"
                  aria-pressed={!writePreview}
                  onClick={() => setWritePreview(false)}
                  className={`rounded px-2 py-0.5 ${!writePreview ? "bg-background font-medium text-foreground" : "text-muted-foreground"}`}
                >
                  编写
                </button>
                <button
                  type="button"
                  aria-pressed={writePreview}
                  onClick={() => setWritePreview(true)}
                  className={`rounded px-2 py-0.5 ${writePreview ? "bg-background font-medium text-foreground" : "text-muted-foreground"}`}
                >
                  预览
                </button>
              </div>
            )}
          </div>
          {format === "md" && writePreview ? (
            <div className="max-h-80 min-h-56 overflow-y-auto rounded-lg border bg-muted/20 p-4">
              {content.trim() ? (
                <KnowledgeMarkdown text={content} />
              ) : (
                <p className="text-sm text-muted-foreground">暂无正文内容</p>
              )}
            </div>
          ) : (
            <textarea
              aria-label="正文内容"
              required
              rows={12}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder={format === "md" ? "# 文档标题\n\n支持 Markdown 标题、表格、代码块与 Mermaid 图…" : "输入纯文本内容…"}
              className="min-h-56 w-full rounded-lg border border-input bg-transparent p-3 font-mono text-sm leading-6 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          )}
        </div>
      )}

      <label className="grid gap-1.5 text-sm font-medium">
        说明
        <textarea
          name="description"
          maxLength={1000}
          rows={2}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          className="w-full rounded-md border border-input bg-transparent p-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>

      <label className="grid gap-1.5 text-sm font-medium">
        标签
        <Input
          name="tags"
          maxLength={300}
          value={tags}
          onChange={(event) => setTags(event.target.value)}
          placeholder="用逗号分隔"
        />
      </label>

      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">可见范围</legend>
        <div className="flex flex-wrap gap-2">
          <label className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm has-checked:border-primary has-checked:bg-accent">
            <input
              type="radio"
              name="visibility"
              value="private"
              checked={visibility === "private"}
              onChange={() => setVisibility("private")}
              className="accent-primary"
            />
            仅自己可见
          </label>
          <label className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm has-checked:border-primary has-checked:bg-accent">
            <input
              type="radio"
              name="visibility"
              value="public"
              checked={visibility === "public"}
              onChange={() => setVisibility("public")}
              className="accent-primary"
            />
            公开给所有管理员
          </label>
        </div>
      </fieldset>

      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
          {item ? "保存修改" : createMode === "write" ? "创建文档" : "提交文档"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function KnowledgeLibrary() {
  const [scope, setScope] = useState<Scope>("public");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<DocumentPage | null>(null);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [deleteItem, setDeleteItem] = useState<DocumentItem | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setResult(null);
    setError("");
    const params = new URLSearchParams({ scope, q: query, offset: String(page * PAGE_SIZE), limit: String(PAGE_SIZE) });
    void httpRequest<DocumentPage>(`/api/knowledge?${params}`)
      .then((data) => {
        if (active) setResult(data);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "加载知识库失败");
      });
    return () => {
      active = false;
    };
  }, [scope, query, page, version]);

  async function saveDocument(payload: {
    mode: "upload" | "write" | "edit";
    formData?: FormData;
    writeBody?: {
      title: string;
      description: string;
      tags: string;
      visibility: Visibility;
      format: TextFormat;
      content: string;
    };
    editMeta?: { title: string; description: string; tags: string; visibility: Visibility; replacementFile: File | null };
  }) {
    if (!editor || busy) return;
    setBusy(true);
    try {
      if (payload.mode === "upload" && payload.formData) {
        await httpRequest<DocumentItem>("/api/knowledge", { method: "POST", body: payload.formData });
        setScope("mine");
        setQuery("");
        setSearch("");
        setPage(0);
      } else if (payload.mode === "write" && payload.writeBody) {
        await httpRequest<DocumentItem>("/api/knowledge/text", { method: "POST", body: payload.writeBody });
        setScope("mine");
        setQuery("");
        setSearch("");
        setPage(0);
      } else if (payload.mode === "edit" && editor.kind === "edit" && payload.editMeta) {
        const { replacementFile, ...metadata } = payload.editMeta;
        if (replacementFile) {
          const fileForm = new FormData();
          fileForm.set("file", replacementFile);
          await httpRequest<DocumentItem>(`/api/knowledge/${editor.item.id}/file`, { method: "PUT", body: fileForm });
        }
        await httpRequest<DocumentItem>(`/api/knowledge/${editor.item.id}`, { method: "PATCH", body: metadata });
      }
      setEditor(null);
      setVersion((value) => value + 1);
      toast.success("文档已保存");
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function downloadDocument(item: DocumentItem) {
    try {
      const { data } = await request.get<Blob>(`/api/knowledge/${item.id}/file`, { responseType: "blob" });
      const url = URL.createObjectURL(data);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = item.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "下载失败");
    }
  }

  async function removeDocument() {
    if (!deleteItem || busy) return;
    setBusy(true);
    try {
      await httpRequest(`/api/knowledge/${deleteItem.id}`, { method: "DELETE" });
      if (result?.items.length === 1 && page > 0) setPage((value) => value - 1);
      setDeleteItem(null);
      setVersion((value) => value + 1);
      toast.success("文档已删除");
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "删除失败");
    } finally {
      setBusy(false);
    }
  }

  function handleDocumentUpdated(updated: DocumentItem) {
    setPreviewTarget((current) => (current && current.item.id === updated.id ? { ...current, item: updated } : current));
    setResult((current) =>
      current
        ? {
            ...current,
            items: current.items.map((entry) => (entry.id === updated.id ? updated : entry)),
          }
        : current,
    );
  }

  return (
    <section className="admin-page min-w-0 space-y-5 pb-6">
      <h1 className="sr-only">知识库</h1>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="文档范围" className="flex gap-1 rounded-lg border bg-card p-1">
          {([
            ["public", "公开文档"],
            ["mine", "我的投稿"],
          ] as const).map(([value, label]) => (
            <Button
              key={value}
              size="sm"
              variant={scope === value ? "secondary" : "ghost"}
              aria-pressed={scope === value}
              onClick={() => {
                setScope(value);
                setPage(0);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        <Button onClick={() => setEditor({ kind: "upload" })}>
          <Plus aria-hidden="true" />
          投稿文档
        </Button>
      </div>

      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(search.trim());
          setPage(0);
        }}
        className="flex max-w-md gap-2"
      >
        <Input
          className="min-w-0 bg-card"
          type="search"
          aria-label="检索文档"
          placeholder="搜索标题或标签"
          maxLength={120}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Button type="submit" variant="outline">
          <Search aria-hidden="true" />
          搜索
        </Button>
      </form>

      <div className="min-h-32 rounded-xl border bg-card">
        {error ? (
          <div role="alert" className="flex flex-wrap items-center justify-center gap-3 px-4 py-10 text-sm text-muted-foreground">
            {error}{" "}
            <Button variant="outline" size="sm" onClick={() => setVersion((value) => value + 1)}>
              重试
            </Button>
          </div>
        ) : !result ? (
          <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
            正在加载文档
          </div>
        ) : !result.items.length ? (
          <div className="px-4 py-12 text-center text-sm text-muted-foreground">
            {query ? "没有匹配的文档" : scope === "mine" ? "你还没有投稿" : "暂时没有公开文档"}
          </div>
        ) : (
          <ul aria-label={scope === "mine" ? "我的投稿" : "公开文档"} className="divide-y">
            {result.items.map((item) => (
              <li
                key={item.id}
                className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 transition-colors hover:bg-muted/35 sm:flex-nowrap"
              >
                <button
                  type="button"
                  onClick={() => setPreviewTarget({ item })}
                  className="flex min-w-0 grow basis-full cursor-pointer items-start gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring sm:basis-0"
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground">
                    <FileText aria-hidden="true" className="size-4" />
                  </span>
                  <div className="min-w-0 space-y-1.5">
                    <h2 className="[overflow-wrap:anywhere] text-sm font-semibold">{item.title}</h2>
                    {item.description && (
                      <p className="line-clamp-2 [overflow-wrap:anywhere] text-sm text-muted-foreground">{item.description}</p>
                    )}
                    <p className="flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span className="[overflow-wrap:anywhere]">{item.filename}</span>
                      <span>{bytesLabel(item.size)}</span>
                      <time dateTime={item.updated_at}>{dateFormat.format(new Date(item.updated_at))}</time>
                    </p>
                    {(scope === "mine" || item.tags.length > 0) && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {scope === "mine" && (
                          <Badge variant={item.visibility === "public" ? "secondary" : "outline"}>
                            {item.visibility === "public" ? "已公开" : "仅自己可见"}
                          </Badge>
                        )}
                        {item.tags.map((tag) => (
                          <Badge key={tag} variant="outline" className="max-w-full">
                            <span className="truncate">{tag}</span>
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                </button>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setPreviewTarget({ item })}
                    aria-label={`预览 ${item.title}`}
                  >
                    <Eye aria-hidden="true" />
                    预览
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void downloadDocument(item)}
                    aria-label={`下载 ${item.title}`}
                  >
                    <Download aria-hidden="true" />
                    下载
                  </Button>
                  {item.is_mine ? (
                    <>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`编辑 ${item.title}`}
                        onClick={() => setEditor({ kind: "edit", item })}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`删除 ${item.title}`}
                        onClick={() => setDeleteItem(item)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        {(page > 0 || result?.has_more) && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3 text-sm">
            <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((value) => value - 1)}>
              上一页
            </Button>
            <span className="tabular-nums text-muted-foreground">第 {page + 1} 页</span>
            <Button size="sm" variant="outline" disabled={!result?.has_more} onClick={() => setPage((value) => value + 1)}>
              下一页
            </Button>
          </div>
        )}
      </div>

      {previewTarget && (
        <DocumentPreviewDialog
          key={`${previewTarget.item.id}-${previewTarget.startEditing ? "edit" : "read"}`}
          item={previewTarget.item}
          startEditing={previewTarget.startEditing}
          onClose={() => setPreviewTarget(null)}
          onDownload={() => void downloadDocument(previewTarget.item)}
          onOpenMetadataEditor={(target) => setEditor({ kind: "edit", item: target })}
          onUpdated={handleDocumentUpdated}
        />
      )}

      <Dialog open={!!editor} onOpenChange={(open) => { if (!open && !busy) setEditor(null); }}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] w-[min(94vw,860px)] max-w-none overflow-y-auto"
          showCloseButton={!busy}
        >
          {editor && (
            <DocumentEditor
              key={editor.kind === "edit" ? editor.item.id : "upload"}
              editor={editor}
              busy={busy}
              onSubmit={saveDocument}
              onOpenBodyEditor={(target) => {
                setEditor(null);
                setPreviewTarget({ item: target, startEditing: true });
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteItem} onOpenChange={(open) => { if (!open && !busy) setDeleteItem(null); }}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>删除文档</DialogTitle>
            <DialogDescription className="break-all">确定删除「{deleteItem?.title}」？此操作无法撤销。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setDeleteItem(null)}>
              取消
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void removeDocument()}>
              删除文档
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export default function KnowledgePage() {
  const { session } = useAuthGuard(["admin"]);
  return session?.role === "admin" ? <KnowledgeLibrary key={session.subjectId} /> : null;
}
