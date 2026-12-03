"use client";

import { isValidElement, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { Check, ChevronRight, Copy } from "lucide-react";
import { toast } from "sonner";
import "katex/dist/katex.min.css";

import { tokenizeCode } from "@/lib/chat-code-highlight";
import { parseMarkdownFrontmatter } from "./frontmatter";
import "./knowledge.css";

export async function copyKnowledgeText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand on HTTP internal origins or denied clipboard permissions.
  }

  const focused = document.activeElement;
  const selection = window.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
    : [];
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    if (document.execCommand("copy")) return true;
  } catch {
    // Ignored: browser blocked copy command.
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    if (selection) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
  toast.error("复制失败，请手动选择文字复制");
  return false;
}

let mermaidCounter = 0;
let mermaidThemeLoaded: "dark" | "neutral" | undefined;
let mermaidModule: typeof import("mermaid")["default"] | undefined;

async function loadMermaid(dark: boolean) {
  const theme = dark ? "dark" : "neutral";
  if (!mermaidModule) {
    mermaidModule = (await import("mermaid")).default;
  }
  if (mermaidThemeLoaded !== theme) {
    mermaidModule.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      htmlLabels: false,
      maxTextSize: 15000,
      maxEdges: 100,
      suppressErrorRendering: true,
      theme,
    });
    mermaidThemeLoaded = theme;
  }
  return mermaidModule;
}

function useDarkTheme(): boolean {
  const [dark, setDark] = useState(
    () => typeof document !== "undefined" && document.documentElement.classList.contains("dark"),
  );
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setDark(root.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

function KnowledgeMermaid({ source }: { source: string }) {
  const dark = useDarkTheme();
  const [preview, setPreview] = useState<{ url: string; width?: number }>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (source.length > 15000 || /^\s*---|%%\s*\{|(?:img|icon)\s*:/im.test(source)) {
      setFailed(true);
      return;
    }
    let active = true;
    let url = "";
    setFailed(false);
    setPreview(undefined);
    void loadMermaid(dark)
      .then((mermaid) => mermaid.render(`kb-mermaid-${++mermaidCounter}`, source))
      .then(({ svg }) => {
        if (!active) return;
        const viewBox = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement.getAttribute("viewBox");
        const width = Number(viewBox?.trim().split(/[\s,]+/)[2]);
        url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        setPreview({ url, width: Number.isFinite(width) && width > 0 ? Math.ceil(width) : undefined });
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, dark]);

  if (failed) return <p className="kb-code-status">暂时无法预览此 Mermaid 图，可展开源码查看。</p>;
  return preview ? (
    <figure className="kb-diagram">
      <img src={preview.url} width={preview.width} alt="Mermaid 图表" />
    </figure>
  ) : (
    <p className="kb-code-status" role="status">
      正在渲染图表…
    </p>
  );
}

function KnowledgeCodeBlock({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : undefined;
  const language = code?.className?.match(/\blanguage-([\w.+-]+)/)?.[1]?.toLowerCase();
  const source = typeof code?.children === "string" ? code.children.replace(/\n$/, "") : "";
  const isDiagram = language === "mermaid" && Boolean(source);
  const highlighted = useMemo(
    () => (source && !isDiagram && language !== "text" && language !== "txt" && language !== "plaintext"
      ? tokenizeCode(source, language)
      : null),
    [source, isDiagram, language],
  );
  const renderedCode = highlighted ? (
    <code className={code?.className}>
      {highlighted.map((tok, index) =>
        tok.kind === "plain" ? tok.text : <span key={index} data-tok={tok.kind}>{tok.text}</span>,
      )}
    </code>
  ) : (
    children
  );

  return (
    <div className="kb-code">
      <div className="kb-code-tools">
        <span className="kb-code-lang">{language || "text"}</span>
        <button
          type="button"
          aria-label="复制代码块"
          onClick={async () => {
            if (await copyKnowledgeText(source || ref.current?.textContent || "")) {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1800);
            }
          }}
        >
          {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      {isDiagram && <KnowledgeMermaid key={source} source={source} />}
      {isDiagram ? (
        <details className="kb-code-source">
          <summary>查看源码</summary>
          <pre ref={ref}>{renderedCode}</pre>
        </details>
      ) : (
        <pre ref={ref}>{renderedCode}</pre>
      )}
    </div>
  );
}

export const KnowledgeMarkdown = memo(function KnowledgeMarkdown({ text }: { text: string }) {
  const { entries, body } = useMemo(() => parseMarkdownFrontmatter(text), [text]);

  return (
    <div className="space-y-4">
      {entries.length > 0 && (
        <details className="group rounded-lg border bg-muted/35 text-xs">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-medium text-muted-foreground select-none hover:text-foreground">
            <ChevronRight aria-hidden="true" className="size-3.5 transition-transform group-open:rotate-90" />
            文档属性 · {entries.length} 项
          </summary>
          <dl className="grid grid-cols-[minmax(84px,auto)_1fr] gap-x-4 gap-y-1.5 border-t px-3 py-2.5 text-xs">
            {entries.map((entry) => (
              <div key={entry.key} className="contents">
                <dt className="font-mono text-muted-foreground">{entry.key}</dt>
                <dd className="min-w-0 [overflow-wrap:anywhere] text-foreground">{entry.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}

      {body.trim() ? (
        <div className="kb-markdown">
          <ReactMarkdown
            remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: true }]]}
            rehypePlugins={[[rehypeKatex, { trust: false, strict: "ignore" }]]}
            urlTransform={(url) => defaultUrlTransform(url)}
            components={{
              pre: ({ children }) => <KnowledgeCodeBlock>{children}</KnowledgeCodeBlock>,
              table: ({ node: _node, children, ...props }) => (
                <div className="kb-table-wrap">
                  <table {...props}>{children}</table>
                </div>
              ),
              a: ({ node: _node, children, href, ...props }) =>
                href ? (
                  <a {...props} href={href} target="_blank" rel="noopener noreferrer">
                    {children}
                  </a>
                ) : (
                  <span>{children}</span>
                ),
            }}
          >
            {body}
          </ReactMarkdown>
        </div>
      ) : entries.length > 0 ? (
        <p className="text-sm text-muted-foreground">此文档仅包含顶部属性元数据，暂无正文内容。</p>
      ) : null}
    </div>
  );
});
