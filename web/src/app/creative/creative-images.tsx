"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, GripVertical, ImageIcon, Upload, X, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/request";

type ExampleSource = { itemId: string; exampleId: string; revision: string };
export type EditableExample = { key: string; file: File } | { key: string; source: ExampleSource };

const MAX_EXAMPLES = 6;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const AUTO_COMPRESS_DISPLAY_BYTES = 5 * 1024 * 1024;
const CLIENT_COMPRESS_THRESHOLD_BYTES = 4 * 1024 * 1024;
const CLIENT_COMPRESS_MAX_SIDE = 1600;
const CLIENT_COMPRESS_TARGET_BYTES = 3.5 * 1024 * 1024;
const REORDER_DRAG_MIME = "application/x-creative-example-index";

function readBlobAsBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(new Error("读取示例图失败"));
    reader.readAsDataURL(blob);
  });
}

async function decodeImageDimensions(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => bitmap.close(),
    };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("解码图片失败"));
      element.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mimeType, quality));
}

export async function prepareExampleUploadData(file: File): Promise<string> {
  if (file.size <= CLIENT_COMPRESS_THRESHOLD_BYTES) {
    return readBlobAsBase64(file);
  }
  try {
    const { source, width, height, cleanup } = await decodeImageDimensions(file);
    try {
      const longest = Math.max(width, height, 1);
      const scale = longest > CLIENT_COMPRESS_MAX_SIDE ? CLIENT_COMPRESS_MAX_SIDE / longest : 1;
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return readBlobAsBase64(file);
      ctx.drawImage(source, 0, 0, targetWidth, targetHeight);

      let bestBlob: Blob | null = null;
      for (const mimeType of ["image/webp", "image/jpeg"]) {
        for (const quality of [0.86, 0.74, 0.62]) {
          const blob = await canvasToBlob(canvas, mimeType, quality);
          if (!blob) continue;
          if (!bestBlob || blob.size < bestBlob.size) bestBlob = blob;
          if (blob.size <= CLIENT_COMPRESS_TARGET_BYTES) {
            return readBlobAsBase64(blob);
          }
        }
        if (bestBlob && bestBlob.size < file.size) break;
      }
      if (bestBlob && bestBlob.size < file.size) {
        return readBlobAsBase64(bestBlob);
      }
    } finally {
      cleanup();
    }
  } catch {
    // 浏览器端预压缩失败时回退原图，交由服务端 Pillow 自动压缩兜底。
  }
  return readBlobAsBase64(file);
}

export function CreativeImage({ source, file, className = "", alt, thumbnail = false, lazy = false }: {
  source?: ExampleSource;
  file?: File;
  className?: string;
  alt: string;
  thumbnail?: boolean;
  lazy?: boolean;
}) {
  const [src, setSrc] = useState("");
  const [nearViewport, setNearViewport] = useState(false);
  const placeholder = useRef<HTMLDivElement>(null);
  const { itemId, exampleId, revision } = source ?? {};
  const shouldLoad = !lazy || nearViewport;

  useEffect(() => {
    if (shouldLoad || !placeholder.current) return;
    if (typeof IntersectionObserver === "undefined") {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(({ isIntersecting }) => isIntersecting)) {
        observer.disconnect();
        setNearViewport(true);
      }
    }, { rootMargin: "200px 0px" });
    observer.observe(placeholder.current);
    return () => observer.disconnect();
  }, [shouldLoad]);

  useEffect(() => {
    if (!shouldLoad) return;
    const controller = new AbortController();
    let url = "";
    const show = (blob: Blob) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setSrc(url);
    };
    setSrc("");
    if (file) show(file);
    else if (itemId && exampleId) {
      const params = new URLSearchParams();
      if (thumbnail) {
        params.set("thumbnail", "true");
        if (revision) params.set("revision", revision);
      }
      const query = params.toString();
      const path = `/api/creative/${itemId}/examples/${exampleId}${query ? `?${query}` : ""}`;
      void request.get<Blob>(path, { responseType: "blob", signal: controller.signal })
        .then(({ data }) => show(data)).catch(() => {});
    }
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, itemId, exampleId, revision, shouldLoad, thumbnail]);

  return src
    ? <img src={src} alt={alt} className={className} />
    : <div ref={placeholder} aria-hidden="true" className={`grid aspect-[3/2] place-items-center bg-muted/55 text-muted-foreground ${className}`}>
      <ImageIcon className="size-5 opacity-55" />
    </div>;
}

export function CreativeExampleGallery({ itemId, exampleIds, revision, onLightboxChange, onActiveExampleChange }: {
  itemId: string;
  exampleIds: string[];
  revision: string;
  onLightboxChange?: (open: boolean) => void;
  onActiveExampleChange?: (exampleId: string) => void;
}) {
  const [selectedId, setSelectedId] = useState(exampleIds[0]);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  const setLightbox = useCallback((open: boolean) => {
    setLightboxOpen(open);
    if (!open) setZoomed(false);
    onLightboxChange?.(open);
  }, [onLightboxChange]);

  useEffect(() => () => onLightboxChange?.(false), [onLightboxChange]);

  useEffect(() => {
    if (!exampleIds.includes(selectedId)) {
      setSelectedId(exampleIds[0]);
    }
  }, [exampleIds, selectedId]);

  useEffect(() => {
    if (selectedId) onActiveExampleChange?.(selectedId);
  }, [onActiveExampleChange, selectedId]);

  const currentIndex = Math.max(0, exampleIds.indexOf(selectedId));
  const stepImage = useCallback((delta: number) => {
    if (exampleIds.length <= 1) return;
    const nextIndex = (currentIndex + delta + exampleIds.length) % exampleIds.length;
    setSelectedId(exampleIds[nextIndex]);
    setZoomed(false);
  }, [currentIndex, exampleIds]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setLightbox(false);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepImage(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        stepImage(1);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [lightboxOpen, setLightbox, stepImage]);

  const lightboxNode = lightboxOpen && typeof document !== "undefined" ? createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="示例图大图预览"
      className="pointer-events-auto fixed inset-0 z-[200] flex flex-col bg-neutral-950/92 text-white backdrop-blur-md"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => setLightbox(false)}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-3 sm:px-6" onClick={(event) => event.stopPropagation()}>
        <span className="rounded-full border border-white/10 bg-white/8 px-3 py-1 text-xs font-medium text-white/85">
          示例图 {currentIndex + 1} / {exampleIds.length}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label={zoomed ? "还原适应屏幕" : "放大查看细节"}
            onClick={() => setZoomed((current) => !current)}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 text-xs font-medium text-white transition hover:bg-white/20"
          >
            {zoomed ? <ZoomOut className="size-4" /> : <ZoomIn className="size-4" />}
            {zoomed ? "适应屏幕" : "放大"}
          </button>
          <button
            type="button"
            aria-label="关闭大图预览"
            onClick={() => setLightbox(false)}
            className="inline-flex size-9 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white transition hover:bg-white/20"
          >
            <X className="size-4.5" />
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto px-4 pb-4 sm:px-14">
        {exampleIds.length > 1 && (
          <>
            <button
              type="button"
              aria-label="上一张示例图"
              className="fixed left-3 top-1/2 z-10 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white backdrop-blur-sm transition hover:bg-white/20 sm:left-5 sm:size-11"
              onClick={(event) => { event.stopPropagation(); stepImage(-1); }}
            >
              <ChevronLeft className="size-5" />
            </button>
            <button
              type="button"
              aria-label="下一张示例图"
              className="fixed right-3 top-1/2 z-10 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white backdrop-blur-sm transition hover:bg-white/20 sm:right-5 sm:size-11"
              onClick={(event) => { event.stopPropagation(); stepImage(1); }}
            >
              <ChevronRight className="size-5" />
            </button>
          </>
        )}
        <div
          className={zoomed ? "m-auto py-4" : "flex max-h-full max-w-full items-center justify-center"}
          onClick={(event) => {
            event.stopPropagation();
            setZoomed((current) => !current);
          }}
        >
          <CreativeImage
            key={`lightbox-${selectedId}`}
            source={{ itemId, exampleId: selectedId, revision }}
            alt={`示例图 ${currentIndex + 1} 大图`}
            className={zoomed
              ? "max-w-none cursor-zoom-out rounded-xl shadow-2xl ring-1 ring-white/10"
              : "max-h-[82dvh] max-w-[90vw] cursor-zoom-in rounded-xl object-contain shadow-2xl ring-1 ring-white/10"}
          />
        </div>
      </div>

      {exampleIds.length > 1 && (
        <div className="flex shrink-0 justify-center px-4 pb-4" onClick={(event) => event.stopPropagation()}>
          <div className="flex max-w-full gap-2 overflow-x-auto rounded-2xl border border-white/10 bg-black/45 p-2 backdrop-blur-md">
            {exampleIds.map((exampleId, index) => (
              <button
                key={`lb-thumb-${exampleId}`}
                type="button"
                aria-label={`切换到示例图 ${index + 1}`}
                aria-pressed={selectedId === exampleId}
                onClick={() => { setSelectedId(exampleId); setZoomed(false); }}
                className={`size-12 shrink-0 overflow-hidden rounded-lg border transition ${selectedId === exampleId ? "border-white ring-2 ring-white/80" : "border-white/20 opacity-65 hover:opacity-100"}`}
              >
                <CreativeImage source={{ itemId, exampleId, revision }} thumbnail alt="" className="size-full object-cover" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>,
    document.body,
  ) : null;

  return (
    <div className="grid min-w-0 gap-2.5" data-creative-media>
      <div className="group relative flex h-[clamp(200px,52dvh,520px)] max-md:h-[clamp(180px,38dvh,330px)] items-center justify-center overflow-hidden rounded-xl bg-muted/55">
        <button
          type="button"
          aria-label={`放大查看示例图 ${currentIndex + 1}`}
          onClick={() => setLightbox(true)}
          className="flex size-full cursor-zoom-in items-center justify-center focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        >
          <CreativeImage
            key={selectedId}
            source={{ itemId, exampleId: selectedId, revision }}
            alt={`示例图 ${currentIndex + 1}`}
            className="max-h-full max-w-full object-contain"
          />
        </button>
      </div>
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-xs text-muted-foreground">
          {currentIndex + 1} / {exampleIds.length}
        </span>
        <button
          type="button"
          onClick={() => setLightbox(true)}
          className="rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
        >
          查看原图
        </button>
      </div>
      {exampleIds.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {exampleIds.map((exampleId, index) => (
            <button key={exampleId} type="button" aria-label={`查看示例图 ${index + 1}`} aria-pressed={selectedId === exampleId}
              className={`size-[52px] shrink-0 overflow-hidden rounded-lg bg-background p-0.5 transition ${selectedId === exampleId ? "border-2 border-primary" : "border border-border hover:border-muted-foreground/50"}`}
              onClick={() => setSelectedId(exampleId)}>
              <CreativeImage source={{ itemId, exampleId, revision }} thumbnail alt="" className="size-full rounded-[4px] object-contain" />
            </button>
          ))}
        </div>
      )}
      {lightboxNode}
    </div>
  );
}

export function CreativeExampleInput({ examples, onChange, disabled }: {
  examples: EditableExample[];
  onChange: (examples: EditableExample[]) => void;
  disabled: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const fileSequence = useRef(0);
  const dragIndexRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [error, setError] = useState("");

  const addFiles = useCallback((incoming: File[]) => {
    if (!incoming.length || disabled) return;
    const valid = incoming.filter((file) => file.size > 0 && file.size <= MAX_UPLOAD_BYTES &&
      (["image/png", "image/jpeg", "image/webp"].includes(file.type) || (!file.type && /\.(?:png|jpe?g|webp)$/i.test(file.name))));
    const available = MAX_EXAMPLES - examples.length;
    if (incoming.length !== valid.length) setError("请选择 JPG、PNG 或 WebP 图片，单张上限 25 MB（超过 5 MB 自动压缩）。");
    else if (valid.length > available) setError(`最多保留 ${MAX_EXAMPLES} 张示例图。`);
    else setError("");
    if (valid.length && available > 0) {
      onChange([...examples, ...valid.slice(0, available).map((file) => ({ key: `new-${fileSequence.current++}`, file }))]);
    }
  }, [disabled, examples, onChange]);

  const moveExample = useCallback((fromIndex: number, toIndex: number) => {
    if (disabled || fromIndex === toIndex) return;
    if (fromIndex < 0 || toIndex < 0 || fromIndex >= examples.length || toIndex >= examples.length) return;
    const next = [...examples];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    onChange(next);
  }, [disabled, examples, onChange]);

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (disabled || examples.length >= MAX_EXAMPLES) return;
      const items = Array.from(event.clipboardData?.items ?? []);
      const imageFiles = items
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file));
      if (!imageFiles.length) return;
      event.preventDefault();
      addFiles(imageFiles);
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [addFiles, disabled, examples.length]);

  const hasLargeFile = examples.some((example) => "file" in example && example.file.size > AUTO_COMPRESS_DISPLAY_BYTES);

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">示例图（可选）</p>
        {examples.length > 1 && (
          <span className="text-xs text-muted-foreground">拖拽缩略图可排序，首张为封面</span>
        )}
      </div>
      <div onDragOver={(event) => {
        if (dragIndexRef.current !== null || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        if (!disabled) setDragging(true);
      }} onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }} onDrop={(event) => {
        if (dragIndexRef.current !== null) return;
        event.preventDefault();
        setDragging(false);
        addFiles(Array.from(event.dataTransfer.files ?? []));
      }}>
        <button type="button" disabled={disabled || examples.length >= MAX_EXAMPLES}
          className={`flex w-full flex-col items-center gap-1 rounded-xl border border-dashed px-3 py-3 text-sm focus-visible:outline-primary disabled:opacity-55 ${dragging ? "border-primary bg-primary/10" : "bg-muted/40 hover:bg-muted/65"}`}
          onClick={() => fileInput.current?.click()}>
          <span className="flex items-center gap-2"><Upload className="size-4" />拖入、点击选择或 Ctrl+V 粘贴图片</span>
          <span className="text-xs text-muted-foreground">{examples.length} / {MAX_EXAMPLES} 张 · 超过 5 MB 自动压缩（单张上限 25 MB）</span>
        </button>
        <input type="file" aria-label="选择示例图" multiple accept="image/png,image/jpeg,image/webp" hidden ref={fileInput}
          onChange={(event) => {
            addFiles(Array.from(event.target.files ?? []));
            event.target.value = "";
          }} />
      </div>
      {hasLargeFile && (
        <p className="text-xs text-muted-foreground">检测到超过 5 MB 的示例图，保存时会自动压缩优化。</p>
      )}
      {examples.length > 0 && (
        <div className="flex flex-wrap gap-2.5">
          {examples.map((example, index) => (
            <div
              key={example.key}
              draggable={!disabled && examples.length > 1}
              onDragStart={(event) => {
                if (disabled || examples.length <= 1) return;
                dragIndexRef.current = index;
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData(REORDER_DRAG_MIME, String(index));
              }}
              onDragOver={(event) => {
                if (dragIndexRef.current === null) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                if (dragOverIndex !== index) setDragOverIndex(index);
              }}
              onDragLeave={() => {
                if (dragOverIndex === index) setDragOverIndex(null);
              }}
              onDrop={(event) => {
                if (dragIndexRef.current === null) return;
                event.preventDefault();
                event.stopPropagation();
                const from = dragIndexRef.current;
                dragIndexRef.current = null;
                setDragOverIndex(null);
                moveExample(from, index);
              }}
              onDragEnd={() => {
                dragIndexRef.current = null;
                setDragOverIndex(null);
              }}
              className={`relative w-[5.5rem] rounded-lg p-0.5 transition ${examples.length > 1 && !disabled ? "cursor-grab active:cursor-grabbing" : ""} ${dragOverIndex === index ? "ring-2 ring-primary bg-primary/5" : ""}`}
            >
              <div className="relative">
                <CreativeImage file={"file" in example ? example.file : undefined} source={"source" in example ? example.source : undefined}
                  alt={`示例图 ${index + 1}`} className="aspect-square w-full rounded-md border object-cover" />
                {examples.length > 1 && (
                  <span aria-hidden="true" className="pointer-events-none absolute top-1 left-1 inline-flex size-5 items-center justify-center rounded-full bg-black/55 text-white">
                    <GripVertical className="size-3" />
                  </span>
                )}
                <Button type="button" aria-label={`移除示例图 ${index + 1}`} disabled={disabled} size="icon" variant="outline"
                  className="absolute top-1 right-1 size-6 rounded-full bg-background/95"
                  onClick={() => { setError(""); onChange(examples.filter(({ key }) => key !== example.key)); }}><X className="size-3" /></Button>
              </div>
              <div className="flex items-center justify-between gap-0.5 pt-1">
                {examples.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`前移示例图 ${index + 1}`}
                    disabled={disabled || index === 0}
                    onClick={() => moveExample(index, index - 1)}
                    className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                  >
                    <ArrowLeft className="size-3" />
                  </button>
                ) : <span />}
                {index === 0 ? (
                  <span className="whitespace-nowrap text-[11px] font-medium text-muted-foreground">封面</span>
                ) : (
                  <button type="button" disabled={disabled} className="whitespace-nowrap text-[11px] text-primary hover:underline"
                    onClick={() => moveExample(index, 0)}>设封面</button>
                )}
                {examples.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`后移示例图 ${index + 1}`}
                    disabled={disabled || index === examples.length - 1}
                    onClick={() => moveExample(index, index + 1)}
                    className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                  >
                    <ArrowRight className="size-3" />
                  </button>
                ) : <span />}
              </div>
            </div>
          ))}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
