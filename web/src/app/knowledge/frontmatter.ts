export type FrontmatterEntry = {
  key: string;
  value: string;
};

export type ParsedFrontmatter = {
  entries: FrontmatterEntry[];
  body: string;
};

const FRONTMATTER_BLOCK_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/;
const KEY_VALUE_RE = /^([A-Za-z0-9_.\u4e00-\u9fff-]+)[ \t]*:[ \t]*(.*)$/;
const LIST_ITEM_RE = /^[ \t]+-[ \t]+(.+)$/;
const TOP_LIST_ITEM_RE = /^-[ \t]+(.+)$/;

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function formatInlineList(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return "—";
    return inner
      .split(/[,，]/)
      .map((item) => stripOuterQuotes(item))
      .filter(Boolean)
      .join(" · ");
  }
  return stripOuterQuotes(trimmed);
}

/**
 * Parse YAML-like frontmatter at the very top of a Markdown document.
 * Leaves ordinary horizontal rules (`---`) untouched when the block does not look like key-value metadata.
 */
export function parseMarkdownFrontmatter(source: string): ParsedFrontmatter {
  const match = FRONTMATTER_BLOCK_RE.exec(source);
  if (!match) {
    return { entries: [], body: source };
  }

  const rawHeader = match[1];
  const restBody = match[2] ?? "";
  const lines = rawHeader.split(/\r?\n/);
  const entries: FrontmatterEntry[] = [];
  let currentListKey: { entry: FrontmatterEntry; items: string[] } | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const listMatch = currentListKey ? LIST_ITEM_RE.exec(rawLine) ?? TOP_LIST_ITEM_RE.exec(rawLine) : null;
    if (listMatch && currentListKey) {
      const item = stripOuterQuotes(listMatch[1]);
      if (item) currentListKey.items.push(item);
      currentListKey.entry.value = currentListKey.items.join(" · ");
      continue;
    }

    const kvMatch = KEY_VALUE_RE.exec(rawLine);
    if (!kvMatch) {
      return { entries: [], body: source };
    }

    const key = kvMatch[1].trim();
    const rawValue = kvMatch[2].trim();
    if (!rawValue) {
      const entry: FrontmatterEntry = { key, value: "—" };
      entries.push(entry);
      currentListKey = { entry, items: [] };
    } else {
      currentListKey = null;
      entries.push({ key, value: formatInlineList(rawValue) || "—" });
    }
  }

  if (entries.length === 0) {
    return { entries: [], body: source };
  }

  return { entries, body: restBody };
}
