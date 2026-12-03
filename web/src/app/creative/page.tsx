"use client";

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy, Library, Plus, Search, Star, Tag, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { httpRequest } from "@/lib/request";
import { useAuthGuard } from "@/lib/use-auth-guard";
import { CreativeExampleGallery, CreativeExampleInput, CreativeImage, prepareExampleUploadData, type EditableExample } from "./creative-images";
import "./creative.css";

const categories = { prompt: "生图提示词", skill: "Agent 预设" } as const;
const filters = { all: "全部", ...categories } as const;
const entryTitles = { prompt: "生图提示词", skill: "Agent 预设", all: "创意广场" } as const;
const createLabels = { prompt: "新建提示词", skill: "新建 Agent 预设", all: "新建条目" } as const;
const useDescriptions = {
  prompt: "填入画廊、Agent 或画布，生成前可以继续编辑。",
  skill: "应用到当前 Agent 对话，指导它梳理需求、优化提示词或分步生图。",
};
const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 16;

type Kind = keyof typeof useDescriptions;
type Item = {
  id: string;
  kind: Kind;
  title: string;
  display_title: string;
  content: string;
  tags: string[];
  updated_at: string;
  example_ids: string[];
  is_favorite: boolean;
  is_mine?: boolean;
  can_manage?: boolean;
};
type Filters = { kind: keyof typeof filters; query: string; favoritesOnly: boolean; tag: string };
const targets = {
  gallery: "填入画廊",
  agent: "填入 Agent",
  canvas: "添加到画布",
};

function stripSkillFrontmatter(content: string) {
  return content.replace(/^---[^\S\r\n]*\r?\n[\s\S]*?\r?\n---[^\S\r\n]*(?:\r?\n|$)/, "").trim();
}

function previewContent(item: Item) {
  if (item.kind !== "skill") return item.content;
  return stripSkillFrontmatter(item.content).replace(/^#{1,6}\s+/gm, "").trim();
}

function normalizeTag(raw: string) {
  return raw.trim().replace(/^#+/, "").replace(/\s+/g, " ");
}

function readFilters(storageKey: string): Filters {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null");
    if (saved && typeof saved.query === "string") {
      const kind = saved.kind === "style" ? "prompt" : saved.kind;
      return {
        kind: kind === "prompt" || kind === "skill" ? kind : "all",
        query: saved.query,
        favoritesOnly: saved.favoritesOnly === true,
        tag: typeof saved.tag === "string" ? saved.tag : "",
      };
    }
  } catch {}
  return { kind: "all", query: "", favoritesOnly: false, tag: "" };
}

function matchesFilters(item: Item, active: Filters) {
  if (active.kind !== "all" && item.kind !== active.kind) return false;
  if (active.favoritesOnly && !item.is_favorite) return false;
  if (active.tag && !item.tags.some((tag) => tag.toLocaleLowerCase() === active.tag.toLocaleLowerCase())) return false;
  const needle = active.query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return (
    item.title.toLocaleLowerCase().includes(needle) ||
    item.content.toLocaleLowerCase().includes(needle) ||
    item.tags.some((tag) => tag.toLocaleLowerCase().includes(needle))
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function CreativeLoading() {
  return <div className="admin-page text-sm text-muted-foreground" role="status">正在加载创意资源…</div>;
}

function CreativePageContent() {
  const kindParam = useSearchParams().get("kind");
  const entryKind = kindParam === "prompt" || kindParam === "skill" ? kindParam : undefined;
  const { isCheckingAuth, session } = useAuthGuard();
  if (isCheckingAuth) return <CreativeLoading />;
  if (!session) return null;
  const storageKey = `creative-filters:${session.subjectId}${entryKind ? `:${entryKind}` : ""}`;
  return <CreativeLibrary key={storageKey} storageKey={storageKey} entryKind={entryKind} isAdmin={session.role === "admin"} />;
}

export default function CreativePage() {
  return <Suspense fallback={<CreativeLoading />}><CreativePageContent /></Suspense>;
}

function CreativeMasonry({ items, pending, showKindLabel = true, onOpen, onFavorite }: {
  items: Item[];
  pending: string[];
  showKindLabel?: boolean;
  onOpen: (item: Item) => void;
  onFavorite: (item: Item) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const container = grid.current;
    if (!container) return;
    let rafId = 0;

    const measureAll = () => {
      rafId = 0;
      const cards = Array.from(container.querySelectorAll("article"));
      const heights = cards.map((card) => card.getBoundingClientRect().height);
      cards.forEach((card, index) => {
        const slot = card.parentElement;
        if (!slot) return;
        const nextSpan = `span ${Math.max(1, Math.ceil((heights[index] + 16) / 4))}`;
        if (slot.style.gridRowEnd !== nextSpan) {
          slot.style.gridRowEnd = nextSpan;
        }
      });
    };

    const scheduleMeasure = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(measureAll);
    };

    measureAll();
    const observer = new ResizeObserver(() => {
      scheduleMeasure();
    });
    observer.observe(container);
    container.querySelectorAll("article").forEach((card) => observer.observe(card));
    return () => {
      observer.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [items]);

  return <div ref={grid} className="creative-masonry">
    {items.map((item) => (
      <div key={item.id}>
        <article className="group relative overflow-hidden rounded-xl border bg-card shadow-xs transition-colors hover:border-muted-foreground/40">
          <button type="button" aria-label={item.display_title} onClick={() => onOpen(item)} className="block w-full text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            {item.example_ids.length ? <>
              <CreativeImage source={{ itemId: item.id, exampleId: item.example_ids[0], revision: item.updated_at }}
                alt="" className="block h-auto w-full" />
              {item.example_ids.length > 1 && (
                <span className="absolute top-2 left-2 rounded-full bg-black/65 px-2 py-0.5 text-xs text-white">
                  {item.example_ids.length} 张
                </span>
              )}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/78 via-black/45 to-transparent px-3 pt-8 pb-2.5 text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
                <p className="truncate text-xs font-medium leading-4">{item.display_title}</p>
                {item.tags.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {item.tags.slice(0, 2).map((tag) => (
                      <span key={tag} className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px] leading-none text-white/95 backdrop-blur-xs">
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </> : (
              <div className="grid gap-2 p-4">
                {showKindLabel && <span className="pr-10 text-xs text-muted-foreground">{categories[item.kind]}</span>}
                {item.title && <h2 className="break-words pr-9 text-base font-semibold">{item.title}</h2>}
                <p className={`line-clamp-3 text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]${!showKindLabel && !item.title ? " pr-9" : ""}`}>{previewContent(item)}</p>
                {item.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {item.tags.slice(0, 3).map((tag) => (
                      <span key={tag} className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </button>
          <Button type="button" variant="outline" size="icon"
            className="absolute top-2 right-2 size-9 rounded-full bg-background/95 shadow-xs"
            aria-label={`${item.is_favorite ? "取消收藏" : "收藏"} ${item.display_title}`}
            title={item.is_favorite ? "取消收藏" : "收藏"}
            aria-pressed={item.is_favorite}
            disabled={pending.includes(item.id)}
            onClick={() => onFavorite(item)}>
            <Star aria-hidden="true" className={item.is_favorite ? "fill-amber-400 text-amber-600 dark:text-amber-400" : ""} />
          </Button>
        </article>
      </div>
    ))}
  </div>;
}

function CreativeLibrary({ storageKey, entryKind, isAdmin }: { storageKey: string; entryKind?: Kind; isAdmin: boolean }) {
  const [items, setItems] = useState<Item[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [viewFilters, setFilters] = useState(() => {
    const saved = readFilters(storageKey);
    return entryKind ? { ...saved, kind: entryKind } : saved;
  });
  const { kind: filter, query, favoritesOnly, tag: activeTag } = viewFilters;
  const [selected, setSelected] = useState<Item | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [skillViewMode, setSkillViewMode] = useState<"preview" | "source">("preview");
  const detailTitleRef = useRef<HTMLHeadingElement>(null);
  const [editing, setEditing] = useState<Item | "new" | null>(null);
  const [removing, setRemoving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [notice, setNotice] = useState("");
  const [favoriteError, setFavoriteError] = useState("");
  const [pendingFavorites, setPendingFavorites] = useState<string[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const favoriteRequests = useRef(new Set<string>());

  useEffect(() => {
    setSkillViewMode("preview");
    setLightboxOpen(false);
  }, [selected?.id]);

  const refresh = useCallback(async () => {
    setStatus("loading");
    try {
      const data = await httpRequest<{ items: Item[] }>(entryKind ? `/api/creative?kind=${entryKind}` : "/api/creative");
      setItems(data.items.map((item) => ({ ...item, tags: Array.isArray(item.tags) ? item.tags : [] })));
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, [entryKind]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    try { window.sessionStorage.setItem(storageKey, JSON.stringify(viewFilters)); } catch {}
  }, [storageKey, viewFilters]);

  const counts = useMemo(() => ({
    all: items.length,
    prompt: items.filter((item) => item.kind === "prompt").length,
    skill: items.filter((item) => item.kind === "skill").length,
    favorites: items.filter((item) => item.is_favorite).length,
  }), [items]);

  const availableTags = useMemo(() => {
    const map = new Map<string, { tag: string; count: number }>();
    for (const item of items) {
      if (filter !== "all" && item.kind !== filter) continue;
      if (favoritesOnly && !item.is_favorite) continue;
      for (const rawTag of item.tags) {
        const key = rawTag.toLocaleLowerCase();
        const existing = map.get(key);
        if (existing) existing.count += 1;
        else map.set(key, { tag: rawTag, count: 1 });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-Hans-CN"));
  }, [items, filter, favoritesOnly]);

  const allTags = useMemo(() => {
    const map = new Map<string, { tag: string; count: number }>();
    for (const item of items) {
      for (const rawTag of item.tags) {
        const key = rawTag.toLocaleLowerCase();
        const existing = map.get(key);
        if (existing) existing.count += 1;
        else map.set(key, { tag: rawTag, count: 1 });
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-Hans-CN"))
      .map((entry) => entry.tag);
  }, [items]);

  const visible = useMemo(() => items.filter((item) => matchesFilters(item, viewFilters)), [items, viewFilters]);

  async function toggleFavorite(item: Item) {
    if (favoriteRequests.current.has(item.id)) return;
    favoriteRequests.current.add(item.id);
    setPendingFavorites([...favoriteRequests.current]);
    setFavoriteError("");
    const favorite = !item.is_favorite;
    try {
      await httpRequest(`/api/creative/${item.id}/favorite`, { method: "PUT", body: { favorite } });
      setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, is_favorite: favorite } : entry));
      setSelected((current) => current?.id === item.id ? { ...current, is_favorite: favorite } : current);
      setNotice(favorite ? "已收藏" : "已取消收藏");
    } catch {
      setFavoriteError("收藏更新失败，请重试。");
    } finally {
      favoriteRequests.current.delete(item.id);
      setPendingFavorites([...favoriteRequests.current]);
    }
  }

  async function remove(item: Item) {
    setRemoving(true);
    setDeleteError("");
    try {
      await httpRequest(`/api/creative/${item.id}`, { method: "DELETE" });
      setItems((current) => current.filter(({ id }) => id !== item.id));
      setSelected(null);
      setConfirmDelete(false);
      setNotice("已删除条目");
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "删除失败");
    } finally {
      setRemoving(false);
    }
  }

  async function handleCopyContent(item: Item) {
    const ok = await copyText(item.content);
    if (ok) {
      setCopiedId(item.id);
      setNotice("已复制正文");
      window.setTimeout(() => {
        setCopiedId((current) => (current === item.id ? null : current));
      }, 2000);
    }
  }

  return (
    <section className="admin-page space-y-5">
      <h1 className="sr-only">{entryTitles[entryKind ?? "all"]}</h1>

      <div className="space-y-3 border-b border-border pb-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {!entryKind && <div className="flex flex-wrap gap-1" aria-label="筛选条目类型">
              {(Object.keys(filters) as Filters["kind"][]).map((kind) => (
                <Button key={kind} size="sm" variant={filter === kind ? "secondary" : "ghost"} className={filter === kind ? "bg-primary/10 font-semibold text-primary" : undefined} aria-pressed={filter === kind} onClick={() => setFilters({ ...viewFilters, kind })}>
                  {filters[kind]}
                  {status === "ready" && <span className="ml-1 text-xs opacity-70">{counts[kind]}</span>}
                </Button>
              ))}
            </div>}
            <Button type="button" variant={favoritesOnly ? "secondary" : "outline"}
              aria-pressed={favoritesOnly} onClick={() => setFilters({ ...viewFilters, favoritesOnly: !favoritesOnly })}>
              <Star aria-hidden="true" className={favoritesOnly ? "fill-amber-400 text-amber-600 dark:text-amber-400" : ""} />
              只看收藏
              {status === "ready" && <span className="ml-0.5 text-xs opacity-70">{counts.favorites}</span>}
            </Button>
            <label className="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
              <Search aria-hidden="true" className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-9" type="search" placeholder="搜索名称、正文或标签" aria-label="搜索创意条目" value={query} onChange={(event) => setFilters({ ...viewFilters, query: event.target.value })} />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <p role="status" className="text-sm text-muted-foreground empty:hidden">{notice}</p>
            <Button disabled={status === "loading"} onClick={() => { setNotice(""); setEditing("new"); }}><Plus />{createLabels[entryKind ?? "all"]}</Button>
          </div>
        </div>

        {(availableTags.length > 0 || activeTag) && (
          <div className="flex flex-wrap items-center gap-1.5" aria-label="按标签筛选">
            <span className="inline-flex items-center gap-1 pr-1 text-xs text-muted-foreground">
              <Tag aria-hidden="true" className="size-3.5" />标签
            </span>
            <button
              type="button"
              aria-pressed={!activeTag}
              onClick={() => setFilters({ ...viewFilters, tag: "" })}
              className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${!activeTag ? "border-primary bg-primary/10 font-medium text-primary" : "border-border bg-background text-muted-foreground hover:text-foreground"}`}
            >
              全部
            </button>
            {availableTags.map(({ tag, count }) => {
              const isSelected = activeTag.toLocaleLowerCase() === tag.toLocaleLowerCase();
              return (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setFilters({ ...viewFilters, tag: isSelected ? "" : tag })}
                  className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${isSelected ? "border-primary bg-primary/10 font-medium text-primary" : "border-border bg-background text-muted-foreground hover:text-foreground"}`}
                >
                  #{tag} <span className="opacity-65">{count}</span>
                </button>
              );
            })}
            {activeTag && !availableTags.some(({ tag }) => tag.toLocaleLowerCase() === activeTag.toLocaleLowerCase()) && (
              <button
                type="button"
                aria-pressed
                onClick={() => setFilters({ ...viewFilters, tag: "" })}
                className="inline-flex items-center gap-1 rounded-full border border-primary bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary"
              >
                #{activeTag} <X className="size-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {favoriteError && !selected && <p role="alert" className="text-sm text-destructive">{favoriteError}</p>}
      {status === "loading" && <p role="status" className="text-sm text-muted-foreground">正在读取条目…</p>}
      {status === "error" && <div className="flex items-center gap-3 text-sm"><p role="alert">读取条目失败</p><Button size="sm" variant="outline" onClick={() => void refresh()}>重试</Button></div>}
      {status === "ready" && (visible.length ? (
        <CreativeMasonry items={visible} pending={pendingFavorites} showKindLabel={!entryKind} onOpen={setSelected} onFavorite={(item) => void toggleFavorite(item)} />
      ) : (
        <div className="grid min-h-56 place-content-center justify-items-center gap-3 rounded-xl border bg-card p-6 text-center">
          <Library aria-hidden="true" className="size-6 text-muted-foreground" />
          <p className="text-sm font-medium">{favoritesOnly && !items.some((item) => item.is_favorite) ? "还没有收藏" : items.length ? "没有符合条件的条目" : "还没有创意条目"}</p>
          {(favoritesOnly || activeTag || query) && (
            <Button size="sm" variant="outline" onClick={() => setFilters({ kind: entryKind ?? "all", query: "", favoritesOnly: false, tag: "" })}>
              浏览全部条目
            </Button>
          )}
          {!items.length && !favoritesOnly && (
            <Button size="sm" variant="outline" onClick={() => setEditing("new")}><Plus />{entryKind ? createLabels[entryKind] : "新建第一个条目"}</Button>
          )}
        </div>
      ))}

      {selected && <Dialog open onOpenChange={(open) => { if (!open && !removing && !lightboxOpen) { setSelected(null); setConfirmDelete(false); setDeleteError(""); } }}>
        <DialogContent
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            detailTitleRef.current?.focus({ preventScroll: true });
          }}
          onPointerDownOutside={(event) => { if (lightboxOpen) event.preventDefault(); }}
          onInteractOutside={(event) => { if (lightboxOpen) event.preventDefault(); }}
          onEscapeKeyDown={(event) => { if (lightboxOpen) event.preventDefault(); }}
          className={`flex max-h-[90dvh] flex-col gap-0 overflow-hidden rounded-2xl border border-border/80 p-0 ${selected.example_ids.length ? "w-[min(1040px,calc(100vw-24px))]" : "w-[min(680px,calc(100vw-24px))]"}`}
        >
          <DialogHeader className="flex shrink-0 flex-row items-center justify-between gap-3 border-b px-5 py-4">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <DialogTitle ref={detailTitleRef} tabIndex={-1} className="break-words text-[17px] font-semibold leading-snug outline-none">
                {selected.title || categories[selected.kind]}
              </DialogTitle>
              {selected.is_mine && (
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">我创建的</span>
              )}
            </div>
            <DialogDescription className="sr-only">{useDescriptions[selected.kind]}</DialogDescription>
            <button
              type="button"
              disabled={removing}
              onClick={() => { setSelected(null); setConfirmDelete(false); setDeleteError(""); }}
              className="shrink-0 rounded-lg px-2.5 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground disabled:opacity-50"
            >
              关闭
            </button>
          </DialogHeader>

          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <div className={`grid items-start gap-5 ${selected.example_ids.length ? "md:grid-cols-2" : ""}`}>
              {selected.example_ids.length > 0 && (
                <CreativeExampleGallery itemId={selected.id} exampleIds={selected.example_ids} revision={selected.updated_at} onLightboxChange={setLightboxOpen} />
              )}
              <div className="grid min-w-0 gap-4" data-creative-details>
                {selected.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selected.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => {
                          setFilters({ ...viewFilters, tag });
                          setSelected(null);
                        }}
                        className="rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-primary"
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                )}
                <div className="grid min-w-0 gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold">{selected.kind === "skill" ? "预设指令" : "提示词"}</h2>
                    <div className="flex items-center gap-1.5">
                      {selected.kind === "skill" && (
                        <div className="inline-flex rounded-lg border bg-muted/50 p-0.5 text-xs" role="group" aria-label="预设展示模式">
                          <button
                            type="button"
                            aria-pressed={skillViewMode === "preview"}
                            onClick={() => setSkillViewMode("preview")}
                            className={`rounded-md px-2 py-0.5 transition-colors ${skillViewMode === "preview" ? "bg-background font-medium text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"}`}
                          >
                            排版
                          </button>
                          <button
                            type="button"
                            aria-pressed={skillViewMode === "source"}
                            onClick={() => setSkillViewMode("source")}
                            className={`rounded-md px-2 py-0.5 transition-colors ${skillViewMode === "source" ? "bg-background font-medium text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"}`}
                          >
                            源码
                          </button>
                        </div>
                      )}
                      <Button type="button" size="sm" variant="outline" className="h-8 rounded-lg bg-background px-3 text-xs font-medium" onClick={() => void handleCopyContent(selected)}>
                        {copiedId === selected.id ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
                        {copiedId === selected.id ? "已复制" : "复制"}
                      </Button>
                    </div>
                  </div>
                  {selected.kind === "skill" && skillViewMode === "preview" ? (
                    <div className="creative-markdown rounded-xl bg-muted/55 p-4">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {stripSkillFrontmatter(selected.content) || selected.content}
                      </ReactMarkdown>
                    </div>
                  ) : (
                    <pre className="whitespace-pre-wrap rounded-xl bg-muted/55 p-4 font-sans text-sm leading-[1.65] text-foreground select-text [overflow-wrap:anywhere]">{selected.content}</pre>
                  )}
                </div>
                {deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}
                {favoriteError && <p role="alert" className="text-sm text-destructive">{favoriteError}</p>}
              </div>
            </div>
          </div>

          <DialogFooter className="flex shrink-0 flex-row flex-wrap items-center justify-between gap-2 border-t bg-muted/40 px-5 py-3 sm:justify-between">
            {confirmDelete ? (
              <>
                <p role="status" className="text-sm text-destructive">删除后，此条目将从创意广场移除。</p>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" className="h-9 rounded-lg bg-background px-3.5" disabled={removing} onClick={() => { setConfirmDelete(false); setDeleteError(""); }}>取消删除</Button>
                  <Button variant="destructive" size="sm" className="h-9 rounded-lg px-3.5" disabled={removing} onClick={() => void remove(selected)}>{removing ? "正在删除…" : "确认删除"}</Button>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {(selected.kind === "prompt" ? ["gallery", "agent", "canvas"] as const : ["agent"] as const).map((mode) => (
                    <Button
                      key={mode}
                      size="sm"
                      variant={selected.kind === "prompt" ? "outline" : "default"}
                      className={selected.kind === "prompt" ? "h-9 rounded-lg bg-background px-3.5" : "h-9 rounded-lg px-3.5"}
                      asChild
                    >
                      <Link href={`/image/?mode=${mode}&creative=${selected.id}`}>
                        {selected.kind === "skill" ? "应用到 Agent 对话" : targets[mode]}
                      </Link>
                    </Button>
                  ))}
                </div>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {(selected.can_manage ?? isAdmin) && (
                    <Button size="sm" variant="outline" className="h-9 rounded-lg bg-background px-3.5" onClick={() => { setEditing(selected); setSelected(null); }}>编辑</Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    className={`h-9 rounded-lg bg-background px-3.5 ${selected.is_favorite ? "border-amber-400/70 text-amber-700 dark:text-amber-300" : ""}`}
                    aria-pressed={selected.is_favorite}
                    disabled={pendingFavorites.includes(selected.id)}
                    onClick={() => void toggleFavorite(selected)}
                  >
                    <Star aria-hidden="true" className={selected.is_favorite ? "fill-amber-400 text-amber-500 dark:text-amber-400" : ""} />
                    {selected.is_favorite ? "取消收藏" : "收藏"}
                  </Button>
                  {(selected.can_manage ?? isAdmin) && (
                    <Button size="sm" variant="outline" className="h-9 rounded-lg bg-background px-3.5 text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => setConfirmDelete(true)}>删除</Button>
                  )}
                </div>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>}

      {editing && <CreativeEditor
        item={editing === "new" ? undefined : editing}
        entryKind={entryKind}
        suggestedTags={allTags}
        onClose={() => setEditing(null)}
        onSave={(saved) => {
          const normalized = { ...saved, tags: Array.isArray(saved.tags) ? saved.tags : [] };
          if (entryKind && normalized.kind !== entryKind) {
            setItems((current) => current.filter(({ id }) => id !== normalized.id));
            setEditing(null);
            setNotice(`已保存并移至${entryTitles[normalized.kind]}`);
            return;
          }
          setItems((current) => [normalized, ...current.filter(({ id }) => id !== normalized.id)]);
          // 保留用户当前筛选条件，仅在冲突会隐藏刚保存条目时最小化放宽对应条件。
          setFilters((current) => {
            if (matchesFilters(normalized, current)) return current;
            return {
              kind: current.kind !== "all" && normalized.kind !== current.kind ? "all" : current.kind,
              favoritesOnly: current.favoritesOnly && !normalized.is_favorite ? false : current.favoritesOnly,
              tag: current.tag && !normalized.tags.some((t) => t.toLocaleLowerCase() === current.tag.toLocaleLowerCase()) ? "" : current.tag,
              query: current.query && !matchesFilters(normalized, { ...current, kind: "all", favoritesOnly: false, tag: "" }) ? "" : current.query,
            };
          });
          setEditing(null);
          setNotice("已保存条目");
        }}
      />}
    </section>
  );
}

function CreativeEditor({ item, entryKind, suggestedTags, onClose, onSave }: {
  item?: Item;
  entryKind?: Kind;
  suggestedTags: string[];
  onClose: () => void;
  onSave: (item: Item) => void;
}) {
  const [kind, setKind] = useState<Kind>(item?.kind ?? entryKind ?? "prompt");
  const [title, setTitle] = useState(item?.title ?? "");
  const [content, setContent] = useState(item?.content ?? "");
  const [tags, setTags] = useState<string[]>(item?.tags ?? []);
  const [tagDraft, setTagDraft] = useState("");
  const [examples, setExamples] = useState<EditableExample[]>(() => item?.example_ids.map((exampleId) => ({
    key: exampleId, source: { itemId: item.id, exampleId, revision: item.updated_at },
  })) ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function appendTags(raw: string) {
    const parts = raw.split(/[,，\n]/).map(normalizeTag).filter(Boolean);
    if (!parts.length) return;
    let next = [...tags];
    for (const part of parts) {
      if (part.length > MAX_TAG_LENGTH) {
        setError(`单个标签最多 ${MAX_TAG_LENGTH} 个字符`);
        return;
      }
      if (next.some((existing) => existing.toLocaleLowerCase() === part.toLocaleLowerCase())) continue;
      if (next.length >= MAX_TAGS) {
        setError(`每条最多添加 ${MAX_TAGS} 个标签`);
        return;
      }
      next = [...next, part];
    }
    setError("");
    setTags(next);
  }

  function toggleSuggestedTag(tag: string) {
    const exists = tags.some((existing) => existing.toLocaleLowerCase() === tag.toLocaleLowerCase());
    if (exists) {
      setTags(tags.filter((existing) => existing.toLocaleLowerCase() !== tag.toLocaleLowerCase()));
      setError("");
      return;
    }
    if (tags.length >= MAX_TAGS) {
      setError(`每条最多添加 ${MAX_TAGS} 个标签`);
      return;
    }
    setError("");
    setTags([...tags, tag]);
  }

  async function save() {
    setError("");
    let finalTags = tags;
    if (tagDraft.trim()) {
      const pending = tagDraft.split(/[,，\n]/).map(normalizeTag).filter(Boolean);
      const next = [...tags];
      for (const part of pending) {
        if (part.length > MAX_TAG_LENGTH) {
          setError(`单个标签最多 ${MAX_TAG_LENGTH} 个字符`);
          return;
        }
        if (next.some((existing) => existing.toLocaleLowerCase() === part.toLocaleLowerCase())) continue;
        if (next.length >= MAX_TAGS) {
          setError(`每条最多添加 ${MAX_TAGS} 个标签`);
          return;
        }
        next.push(part);
      }
      finalTags = next;
      setTags(next);
      setTagDraft("");
    }
    setBusy(true);
    try {
      const images = await Promise.all(examples.map(async (example) => {
        if ("source" in example) return { id: example.source.exampleId };
        const data = await prepareExampleUploadData(example.file);
        return { data };
      }));
      const saved = await httpRequest<Item>(item ? `/api/creative/${item.id}` : "/api/creative", {
        method: item ? "PUT" : "POST",
        body: { kind, title, content, tags: finalTags, examples: images },
      });
      onSave(saved);
    } catch (error) {
      setError(error instanceof Error ? error.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>{item ? "编辑条目" : entryKind ? createLabels[entryKind] : "新建创意条目"}</DialogTitle><DialogDescription>{useDescriptions[kind]}</DialogDescription></DialogHeader>
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); }}>
        {(item || !entryKind) && <label className="grid gap-1.5 text-sm font-medium">类型
          <select className="h-9 rounded-md border bg-background px-3" value={kind} onChange={(event) => setKind(event.target.value as Kind)}>
            {(Object.keys(categories) as Kind[]).map((key) => <option key={key} value={key}>{categories[key]}</option>)}
          </select>
        </label>}
        <label className="grid gap-1.5 text-sm font-medium">名称（可选）<Input value={title} maxLength={60} onChange={(event) => setTitle(event.target.value)} /></label>

        <div className="grid gap-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="creative-tag-input" className="text-sm font-medium">标签（可选）</label>
            <span className="text-xs text-muted-foreground">{tags.length} / {MAX_TAGS}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 rounded-md border bg-background px-2.5 py-1.5 focus-within:ring-2 focus-within:ring-ring/40">
            {tags.map((tag) => (
              <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
                #{tag}
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`移除标签 ${tag}`}
                  className="rounded-full hover:bg-primary/15"
                  onClick={() => setTags(tags.filter((existing) => existing !== tag))}
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
            <input
              id="creative-tag-input"
              type="text"
              disabled={busy || tags.length >= MAX_TAGS}
              value={tagDraft}
              maxLength={MAX_TAG_LENGTH}
              placeholder={tags.length ? "输入后回车添加…" : "例如：胶片、人像、电商（回车或逗号添加）"}
              className="min-w-[10rem] flex-1 bg-transparent py-0.5 text-sm outline-none placeholder:text-muted-foreground disabled:opacity-50"
              onChange={(event) => {
                const value = event.target.value;
                if (/[,，]/.test(value)) {
                  appendTags(value);
                  setTagDraft("");
                } else {
                  setTagDraft(value);
                }
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter") {
                  event.preventDefault();
                  event.stopPropagation();
                  if (tagDraft.trim()) {
                    appendTags(tagDraft);
                    setTagDraft("");
                  }
                } else if (event.key === "Backspace" && !tagDraft && tags.length) {
                  setTags(tags.slice(0, -1));
                }
              }}
              onBlur={() => {
                if (tagDraft.trim()) {
                  appendTags(tagDraft);
                  setTagDraft("");
                }
              }}
            />
            {tagDraft.trim() && tags.length < MAX_TAGS && (
              <button
                type="button"
                disabled={busy}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  appendTags(tagDraft);
                  setTagDraft("");
                }}
                className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary hover:bg-primary/20"
              >
                添加
              </button>
            )}
          </div>
          {suggestedTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-xs text-muted-foreground">常用标签：</span>
              {suggestedTags.slice(0, 12).map((tag) => {
                const active = tags.some((existing) => existing.toLocaleLowerCase() === tag.toLocaleLowerCase());
                return (
                  <button
                    key={tag}
                    type="button"
                    disabled={busy}
                    aria-pressed={active}
                    onClick={() => toggleSuggestedTag(tag)}
                    className={`rounded-full border px-2 py-0.5 text-xs transition-colors ${active ? "border-primary bg-primary/10 font-medium text-primary" : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground"}`}
                  >
                    #{tag}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <label className="grid gap-1.5 text-sm font-medium">
          <span className="flex items-center justify-between">
            <span>{kind === "prompt" ? "提示词" : "预设指令"}</span>
            <span className="text-xs font-normal text-muted-foreground">{content.length} / 16000</span>
          </span>
          <Textarea className="min-h-36" value={content} required maxLength={16_000} onChange={(event) => setContent(event.target.value)} />
        </label>
        {kind === "skill" && <label className="grid gap-1.5 text-sm font-medium">导入 Markdown（可选）
          <Input type="file" accept=".md,text/markdown" onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            setError("");
            try {
              if (!/\.md$/i.test(file.name) || file.size > 64 * 1024) throw new Error("请选择不超过 64 KB 的 Markdown 文件");
              const markdown = await file.text();
              if (!markdown.trim() || markdown.length > 16_000) throw new Error("Markdown 正文需包含 1–16000 字符");
              setContent(markdown);
              setTitle((current) => current || file.name.replace(/\.md$/i, "").slice(0, 60));
            } catch (error) { setError(error instanceof Error ? error.message : "读取 Markdown 失败"); }
          }} />
        </label>}
        <CreativeExampleInput examples={examples} disabled={busy} onChange={setExamples} />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="button" disabled={busy || !content.trim()} onClick={() => void save()}>{busy ? "保存中…" : "保存条目"}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
