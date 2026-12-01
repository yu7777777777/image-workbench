"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Bell, Info, LoaderCircle, Megaphone } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  fetchActiveAnnouncement,
  fetchAdminAnnouncement,
  updateAdminAnnouncement,
  type SiteAnnouncement,
  type SiteAnnouncementLevel,
} from "@/lib/api";
import { cn } from "@/lib/utils";

const ANNOUNCEMENT_UPDATED_EVENT = "site-announcement-updated";

const LEVEL_META: Record<
  SiteAnnouncementLevel,
  {
    label: string;
    badgeVariant: "info" | "warning" | "danger";
    icon: typeof Info;
    dotClass: string;
    boxClass: string;
  }
> = {
  info: {
    label: "普通通知",
    badgeVariant: "info",
    icon: Info,
    dotClass: "bg-sky-500",
    boxClass: "border-sky-200/80 bg-sky-50/60 dark:border-sky-500/25 dark:bg-sky-950/25",
  },
  important: {
    label: "重要公告",
    badgeVariant: "warning",
    icon: Megaphone,
    dotClass: "bg-amber-500",
    boxClass: "border-amber-200/80 bg-amber-50/60 dark:border-amber-500/25 dark:bg-amber-950/25",
  },
  warning: {
    label: "维护提醒",
    badgeVariant: "danger",
    icon: AlertTriangle,
    dotClass: "bg-rose-500",
    boxClass: "border-rose-200/80 bg-rose-50/60 dark:border-rose-500/25 dark:bg-rose-950/25",
  },
};

function seenStorageKey(owner: string) {
  return `chatgpt2api_seen_announcement:${owner}`;
}

function readSeenId(owner: string): string {
  try {
    return window.localStorage.getItem(seenStorageKey(owner)) || "";
  } catch {
    return "";
  }
}

function writeSeenId(owner: string, id: string) {
  try {
    if (id) window.localStorage.setItem(seenStorageKey(owner), id);
  } catch {}
}

export function notifyAnnouncementUpdated() {
  window.dispatchEvent(new Event(ANNOUNCEMENT_UPDATED_EVENT));
}

export function SiteAnnouncementControl({
  owner,
  isAdmin,
  onOpenEditor,
}: {
  owner: string;
  isAdmin: boolean;
  onOpenEditor?: () => void;
}) {
  const [announcement, setAnnouncement] = useState<SiteAnnouncement | null>(null);
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(false);

  const loadAnnouncement = useCallback(async () => {
    try {
      const data = await fetchActiveAnnouncement();
      const active = data.announcement;
      setAnnouncement(active);
      if (active && active.id) {
        const seen = readSeenId(owner);
        const isUnread = seen !== active.id;
        setUnread(isUnread);
        if (isUnread) {
          setOpen(true);
        }
      } else {
        setUnread(false);
        setOpen(false);
      }
    } catch {
      // 网络波动时静默跳过，不打断正常操作。
    }
  }, [owner]);

  useEffect(() => {
    void loadAnnouncement();
    const handleUpdate = () => void loadAnnouncement();
    window.addEventListener(ANNOUNCEMENT_UPDATED_EVENT, handleUpdate);
    return () => window.removeEventListener(ANNOUNCEMENT_UPDATED_EVENT, handleUpdate);
  }, [loadAnnouncement]);

  const dismiss = () => {
    if (announcement?.id) {
      writeSeenId(owner, announcement.id);
    }
    setUnread(false);
    setOpen(false);
  };

  if (!announcement) {
    return null;
  }

  const meta = LEVEL_META[announcement.level] ?? LEVEL_META.info;
  const LevelIcon = meta.icon;

  return (
    <>
      <button
        type="button"
        aria-label="查看站点公告"
        title={announcement.title || "站点公告"}
        onClick={() => setOpen(true)}
        className="workspace-rail-link relative"
      >
        <Bell aria-hidden="true" className="size-4" />
        {unread ? (
          <span className={cn("absolute top-1.5 right-1.5 size-2 rounded-full ring-2 ring-background", meta.dotClass)} />
        ) : null}
      </button>

      <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) dismiss(); else setOpen(true); }}>
        <DialogContent className="w-[min(92vw,520px)] rounded-2xl p-6">
          <DialogHeader className="gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={meta.badgeVariant} className="inline-flex items-center gap-1">
                <LevelIcon aria-hidden="true" className="size-3" />
                {meta.label}
              </Badge>
              {announcement.updated_at ? (
                <span className="text-xs text-muted-foreground">发布于 {announcement.updated_at}</span>
              ) : null}
            </div>
            <DialogTitle className="break-words text-lg leading-snug">
              {announcement.title || "站点公告"}
            </DialogTitle>
            <DialogDescription className="sr-only">管理员发布的站点通知公告</DialogDescription>
          </DialogHeader>
          <div className={cn("max-h-[55dvh] overflow-y-auto whitespace-pre-wrap rounded-xl border p-4 text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]", meta.boxClass)}>
            {announcement.content}
          </div>
          <DialogFooter className="flex-row items-center justify-end gap-2 pt-1">
            {isAdmin && onOpenEditor ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mr-auto rounded-xl"
                onClick={() => {
                  dismiss();
                  onOpenEditor();
                }}
              >
                管理公告
              </Button>
            ) : null}
            <Button type="button" size="sm" className="rounded-xl px-5" onClick={dismiss}>
              我知道了
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function AnnouncementEditorForm({
  onSaved,
  compact = false,
}: {
  onSaved?: (announcement: SiteAnnouncement) => void;
  compact?: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [wasEnabled, setWasEnabled] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [level, setLevel] = useState<SiteAnnouncementLevel>("info");
  const [updatedAt, setUpdatedAt] = useState("");
  const [republish, setRepublish] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAdminAnnouncement();
      const ann = data.announcement;
      setEnabled(Boolean(ann.enabled));
      setWasEnabled(Boolean(ann.enabled));
      setTitle(ann.title || "");
      setContent(ann.content || "");
      setLevel(ann.level || "info");
      setUpdatedAt(ann.updated_at || "");
      setRepublish(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "读取公告配置失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async (nextEnabled: boolean) => {
    if (nextEnabled && !content.trim()) {
      toast.error("启用公告前请填写公告内容");
      return;
    }
    setSaving(true);
    try {
      const data = await updateAdminAnnouncement({
        enabled: nextEnabled,
        title: title.trim(),
        content: content.trim(),
        level,
        republish: nextEnabled ? republish : false,
      });
      const saved = data.announcement;
      setEnabled(Boolean(saved.enabled));
      setWasEnabled(Boolean(saved.enabled));
      setTitle(saved.title || "");
      setContent(saved.content || "");
      setLevel(saved.level || "info");
      setUpdatedAt(saved.updated_at || "");
      setRepublish(false);
      notifyAnnouncementUpdated();
      toast.success(
        saved.enabled
          ? "站点公告已发布，所有用户登录时将看到最新公告"
          : wasEnabled
            ? "站点公告已撤下（内容已保留为草稿）"
            : "公告草稿已保存",
      );
      onSaved?.(saved);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "保存公告失败");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" />
        正在读取公告配置…
      </div>
    );
  }

  const previewMeta = LEVEL_META[level];
  const PreviewIcon = previewMeta.icon;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 px-4 py-3">
        <div>
          <div className="text-sm font-medium text-foreground">开启全站公告</div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            开启后，所有登录用户会收到一次公告弹窗提示，并可在导航栏随时回看。
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="开启全站公告"
          disabled={saving}
          onClick={() => setEnabled((value) => !value)}
          className={cn(
            "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50",
            enabled ? "bg-primary" : "bg-stone-300 dark:bg-stone-700",
          )}
        >
          <span
            className={cn(
              "pointer-events-none block size-5 rounded-full bg-white shadow-xs transition-transform",
              enabled ? "translate-x-5" : "translate-x-0",
            )}
          />
        </button>
      </div>

      <div className="space-y-1.5">
        <span className="text-sm font-medium">公告类型</span>
        <div className="flex flex-wrap gap-2">
          {(["info", "important", "warning"] as SiteAnnouncementLevel[]).map((itemLevel) => {
            const itemMeta = LEVEL_META[itemLevel];
            const active = level === itemLevel;
            return (
              <button
                key={itemLevel}
                type="button"
                disabled={saving}
                aria-pressed={active}
                onClick={() => setLevel(itemLevel)}
                className={cn(
                  "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                  active
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                {itemMeta.label}
              </button>
            );
          })}
        </div>
      </div>

      <label className="grid gap-1.5 text-sm font-medium">
        <span>公告标题（可选）</span>
        <Input
          value={title}
          maxLength={80}
          disabled={saving}
          placeholder="例如：系统升级通知 / 新功能上线"
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>

      <label className="grid gap-1.5 text-sm font-medium">
        <span className="flex items-center justify-between">
          <span>公告内容</span>
          <span className="text-xs font-normal text-muted-foreground">{content.length} / 4000</span>
        </span>
        <Textarea
          value={content}
          maxLength={4000}
          disabled={saving}
          rows={compact ? 5 : 6}
          placeholder="输入需要通知全站用户的重要消息，支持换行分段…"
          onChange={(event) => setContent(event.target.value)}
        />
      </label>

      {enabled && wasEnabled ? (
        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={republish}
            disabled={saving}
            onChange={(event) => setRepublish(event.target.checked)}
            className="size-3.5 rounded border-border accent-primary"
          />
          内容未改动时也强制重新向所有已读用户弹窗提醒（修改标题或正文时会自动重新提醒）
        </label>
      ) : null}

      {content.trim() ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>用户端预览</span>
            {updatedAt ? <span>上次更新：{updatedAt}</span> : null}
          </div>
          <div className={cn("rounded-xl border p-3.5", previewMeta.boxClass)}>
            <div className="mb-1.5 flex items-center gap-2">
              <Badge variant={previewMeta.badgeVariant} className="inline-flex items-center gap-1">
                <PreviewIcon aria-hidden="true" className="size-3" />
                {previewMeta.label}
              </Badge>
              <span className="text-sm font-semibold text-foreground">{title.trim() || "站点公告"}</span>
            </div>
            <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground/90 [overflow-wrap:anywhere]">
              {content.trim()}
            </p>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {wasEnabled ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            className="mr-auto rounded-xl text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => void submit(false)}
          >
            撤下公告
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={saving || (enabled && !content.trim())}
          className="rounded-xl px-4"
          onClick={() => void submit(enabled)}
        >
          {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : <Megaphone className="size-3.5" />}
          {enabled ? "保存并发布公告" : "保存草稿"}
        </Button>
      </div>
    </div>
  );
}

export function AnnouncementEditorDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88dvh] w-[min(94vw,580px)] overflow-y-auto rounded-2xl p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Megaphone className="size-4.5 text-primary" />
            发布站点公告
          </DialogTitle>
          <DialogDescription>
            重要通知通过公告向登录用户推送，已读后不会重复打扰，更新内容后自动再次提醒。
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <AnnouncementEditorForm
            compact
            onSaved={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function AnnouncementSettingsCard() {
  return (
    <Card className="rounded-2xl border-border/80 shadow-xs">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base font-semibold">
          <Megaphone className="size-4 text-primary" />
          站点公告管理
        </CardTitle>
        <CardDescription>
          发布后所有登录用户进入平台时会看到一次弹窗公告，并可在导航栏随时重新查看。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <AnnouncementEditorForm />
      </CardContent>
    </Card>
  );
}
