import { expect, test } from "bun:test";
import { parseMarkdownFrontmatter } from "../src/app/knowledge/frontmatter";

test("parseMarkdownFrontmatter extracts key-value and list metadata and strips header", () => {
  const source = [
    "\uFEFF---",
    "source: notion",
    "migrated: 2026-11-04",
    'notion_id: "2f5c605d23f180e58959f08ae1a07d6d"',
    "tags: [AI, 提示词, 宠物]",
    "categories:",
    "  - 摄影",
    "  - 电商",
    "---",
    "",
    "# 正文标题",
    "内容段落",
  ].join("\n");

  const parsed = parseMarkdownFrontmatter(source);
  expect(parsed.entries).toEqual([
    { key: "source", value: "notion" },
    { key: "migrated", value: "2026-11-04" },
    { key: "notion_id", value: "2f5c605d23f180e58959f08ae1a07d6d" },
    { key: "tags", value: "AI · 提示词 · 宠物" },
    { key: "categories", value: "摄影 · 电商" },
  ]);
  expect(parsed.body).toBe("\n# 正文标题\n内容段落");
});

test("parseMarkdownFrontmatter preserves ordinary horizontal rules without key-value lines", () => {
  const source = [
    "---",
    "这是一段普通正文而不是属性元数据",
    "---",
    "",
    "后续内容",
  ].join("\n");

  const parsed = parseMarkdownFrontmatter(source);
  expect(parsed.entries).toEqual([]);
  expect(parsed.body).toBe(source);
});
