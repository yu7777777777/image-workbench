import type { AxiosRequestConfig } from "axios";

import type { EditableExample } from "@/app/creative/creative-images";
import { request } from "@/lib/request";

export type AssetCategory = "model" | "scene" | "product" | "style";

export const ASSET_CATEGORY_OPTIONS: ReadonlyArray<{ value: AssetCategory; label: string }> = [
  { value: "model", label: "角色·模特" },
  { value: "scene", label: "场景·背景" },
  { value: "product", label: "商品·道具" },
  { value: "style", label: "风格·色调" },
];

export function getAssetCategoryLabel(category?: string | null): string {
  return ASSET_CATEGORY_OPTIONS.find((item) => item.value === category)?.label || "";
}

export type ReversePromptMode = "full" | "style" | "structured";

export const REVERSE_PROMPT_MODE_OPTIONS: ReadonlyArray<{
  value: ReversePromptMode;
  label: string;
  description: string;
}> = [
  { value: "full", label: "完整复刻", description: "还原主体、场景、构图、色调与质感，适合直接复用生图" },
  { value: "style", label: "仅风格色调", description: "剥离具体主体，只提炼光线、色彩氛围与画面质感" },
  { value: "structured", label: "拆解主体·场景", description: "分块列出主体特征、场景环境与色调光影，方便按需取用" },
];

export interface AssetDraftEntry {
  title: string;
  content: string;
}

export type AssetDraftMap = Partial<Record<AssetCategory, AssetDraftEntry>>;

export const MAX_CREATIVE_TITLE_LENGTH = 60;
export const MAX_CREATIVE_CONTENT_LENGTH = 16_000;

const VISION_MAX_SIDE = 1024;
const VISION_GUARD =
  "严格只输出最终提炼出的中文结果，禁止输出任何思考过程、开场白、过渡语或元描述（不要出现“好的”“以下是”“这张图展示了”等字样）。";

const REWRITE_LEAD_PATTERN = /^(?:好的|好|当然|没问题|可以|收到|明白|明白了|以下是|这是|下面是|给你|为你)[\s，,、:：.。!！~～-]*/;
const REWRITE_PREFIX_PATTERN = /^(?:\*\*)?(?:润色后(?:的)?(?:提示词|结果)|修改后(?:的)?(?:提示词|结果)|提示词)\s*[:：](?:\*\*)?\s*/i;
const REWRITE_NARRATION_PATTERN = /整理|撰写|润色|构思|描述|生成|思考|改写|处理/;

const STRUCTURED_SECTION_CATEGORY_MAP: Record<string, AssetCategory> = {
  主体特征: "model",
  角色模特: "model",
  模特特征: "model",
  主体: "model",
  角色: "model",
  场景环境: "scene",
  场景背景: "scene",
  环境背景: "scene",
  场景: "scene",
  商品道具: "product",
  商品特征: "product",
  产品特征: "product",
  商品: "product",
  道具: "product",
  色调与光影: "style",
  风格色调: "style",
  风格与色调: "style",
  光影色调: "style",
  风格: "style",
};

function orderAssetCategories(categories: ReadonlyArray<AssetCategory>): AssetCategory[] {
  const wanted = new Set(categories);
  return ASSET_CATEGORY_OPTIONS.map((item) => item.value).filter((cat) => wanted.has(cat));
}

export function buildReversePromptInstruction(mode: ReversePromptMode, assetCategory?: AssetCategory): string {
  if (assetCategory) {
    const categoryGuidance: Record<AssetCategory, string> = {
      model:
        "请重点描述画面中主体（人物或宠物/角色）的品种或外貌特征、五官神态、毛发/发型与颜色、体态、服装配饰，输出一段 80-180 字可直接作为角色设定复用的中文描述，尽量忽略与主体无关的背景细节。",
      scene:
        "请重点描述画面中的环境与空间布局、家具陈设、背景材质、窗户与采光方向、景深与整体氛围，输出一段 80-180 字可直接作为场景参考复用的中文描述，不要把前景人物或宠物写为主体。",
      product:
        "请重点描述画面中核心商品或道具的外观轮廓、材质纹理、色彩配色、关键结构细节与表面质感，输出一段 80-180 字可直接作为商品参考复用的中文描述。",
      style:
        "请只提炼画面中的色彩倾向、光影氛围、色调冷暖、镜头感与材质风格，输出一段 60-140 字通用风格色调提示词，不要包含任何具体人物、宠物或物品名称。",
    };
    return `${VISION_GUARD}\n你是专业的视觉资产归档助手。${categoryGuidance[assetCategory]}\n不要使用 Markdown 标题、项目符号或引号。`;
  }

  if (mode === "style") {
    return [
      VISION_GUARD,
      "你是专业的图像提示词分析师。请忽略图片中的具体人物、动物或物体，只提炼这套画面的风格配方：光线方向与质感、色彩搭配与色调冷暖、景深与镜头透视、材质颗粒与整体氛围。",
      "输出一段 80 至 160 字、可直接拼接到任意新主体后的中文风格提示词；不要出现“图片中的猫/人/产品”等具体主体，不要标题、分点或引号。",
    ].join("\n");
  }

  if (mode === "structured") {
    return [
      VISION_GUARD,
      "你是专业的图像提示词分析师。请把这张图拆解为三行中文描述，严格使用以下三个前缀（每项 1~2 句，具体有画面感）：",
      "【主体特征】描写主体外观、神态、姿势、毛发或服饰细节",
      "【场景环境】描写所处空间、道具陈设、背景虚实与构图视角",
      "【色调与光影】描写光源方向、色彩基调、曝光氛围与画面质感",
      "除上述三行外不要输出任何其他内容或 Markdown 符号。",
    ].join("\n");
  }

  return [
    VISION_GUARD,
    "你是专业的图像生成提示词反推专家。请仔细观察图片，将它反推为一段可直接交给生图模型复刻类似效果的高质量中文提示词。",
    "按画面实际情况写清：核心主体外观与神态动作、所处场景与周边道具陈设、构图景别与拍摄视角、光线来源与色调氛围、真实材质与画面质感。",
    "输出一段连贯具体的中文提示词，120 至 260 字；不要出现“生成一张图片”“提示词如下”等元话术，不要标题、Markdown、分点或引号。",
  ].join("\n");
}

function sanitizeSinglePromptText(raw: string): string {
  let text = raw.replace(/\r\n?/g, "\n").trim();
  if (!text) throw new Error("AI 未返回反推结果，请更换模型后重试。");
  text = text.replace(/^```[a-zA-Z]*\n?/, "").replace(/\n?```\s*$/, "").trim();
  const hadLabel = REWRITE_PREFIX_PATTERN.test(text);
  text = text.replace(REWRITE_PREFIX_PATTERN, "").trim();
  const leading = text.match(/^[^\n。！？!?]{0,80}[。！？!?]\s*/);
  if (leading && leading[0].length < 60 && REWRITE_NARRATION_PATTERN.test(leading[0])) {
    text = text.slice(leading[0].length).trim();
  }
  text = text.replace(REWRITE_LEAD_PATTERN, "").trim();
  text = text.replace(/^["'“”‘’`]+/, "").replace(/["'“”‘’`]+$/, "").trim();
  text = text.replace(/^#{1,6}\s*/gm, "").replace(/^\s*[-*+]\s+/gm, "").trim();
  text = text.replace(/\n{3,}/g, "\n\n");
  if (!text) throw new Error("AI 未返回反推结果，请更换模型后重试。");
  const looksLikeProcess = !hadLabel && text.length < 40 && REWRITE_NARRATION_PATTERN.test(text);
  if (looksLikeProcess) {
    throw new Error("该模型只返回了过程描述而不是反推结果，请在设置中更换模型后重试。");
  }
  return text;
}

export function sanitizeReversePrompt(raw: string, mode: ReversePromptMode): string {
  if (mode === "structured") {
    const cleaned = raw
      .replace(/\r\n?/g, "\n")
      .replace(/^```[a-zA-Z]*\n?/, "")
      .replace(/\n?```\s*$/, "")
      .trim();
    if (!cleaned) throw new Error("AI 未返回反推结果，请更换模型后重试。");
    const lines = cleaned
      .split("\n")
      .map((line) => line.replace(/^\s*[-*+]\s+/, "").trim())
      .filter(Boolean);
    const result = lines.join("\n");
    if (!result) throw new Error("AI 未返回反推结果，请更换模型后重试。");
    return result;
  }
  return sanitizeSinglePromptText(raw);
}

function cleanDraftText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  try {
    return sanitizeSinglePromptText(normalized).slice(0, maxLength).trim();
  } catch {
    return "";
  }
}

function cleanDraftTitle(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/\r\n?/g, " ")
    .replace(/^["'“”‘’`#]+/, "")
    .replace(/["'“”‘’`]+$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CREATIVE_TITLE_LENGTH);
}

export function parseStructuredReverseToAssetDrafts(text: string): AssetDraftMap {
  const normalized = text
    .replace(/\r\n?/g, "\n")
    .replace(/^```[a-zA-Z]*\n?/, "")
    .replace(/\n?```\s*$/, "")
    .trim();
  if (!normalized) return {};

  const markerRegex = /(?:^|\n)\s*(?:[-*+]|\d+[.)、])?\s*【([^】]{1,20})】\s*[:：]?\s*/g;
  const matches = Array.from(normalized.matchAll(markerRegex));
  if (!matches.length) return {};

  const drafts: AssetDraftMap = {};
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    const rawLabel = (match[1] || "").replace(/[·・\s]+/g, "").trim();
    const category = STRUCTURED_SECTION_CATEGORY_MAP[rawLabel];
    if (!category) continue;
    const start = (match.index ?? 0) + match[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? normalized.length) : normalized.length;
    const body = normalized
      .slice(start, end)
      .split("\n")
      .map((line) => line.replace(/^\s*[-*+]\s+/, "").trim())
      .filter(Boolean)
      .join("\n")
      .slice(0, MAX_CREATIVE_CONTENT_LENGTH)
      .trim();
    if (!body) continue;
    drafts[category] = { title: "", content: body };
  }
  return drafts;
}

export function buildBatchAssetReverseInstruction(categories: ReadonlyArray<AssetCategory>): string {
  const ordered = orderAssetCategories(categories);
  const categorySpecs: Record<AssetCategory, string> = {
    model: "- \"model\"（角色·模特）：title 为 4~12 字主体简名；content 为 60~160 字重点描写主体外貌/品种、五官神态、毛发或发型服饰细节的中文描述，尽量忽略背景细节。",
    scene: "- \"scene\"（场景·背景）：title 为 4~12 字场景简名；content 为 60~160 字重点描写空间布局、家具陈设、采光与景深的中文描述，不要把前景人物或宠物写为主体。",
    product: "- \"product\"（商品·道具）：title 为 4~12 字核心物品简名；content 为 60~160 字重点描写外观轮廓、材质纹理、配色与结构细节的中文描述。",
    style: "- \"style\"（风格·色调）：title 为 4~12 字风格简名；content 为 60~140 字通用色彩倾向、光影冷暖与画面质感的中文描述，不要包含具体人物、宠物或物品名称。",
  };
  const selectedSpecs = ordered.map((cat) => categorySpecs[cat]).join("\n");
  const keyList = ordered.map((cat) => `"${cat}"`).join("、");
  return [
    VISION_GUARD,
    "你是专业的视觉资产归档助手。请仔细观察图片，将可独立复用的维度一次性拆解为多个视觉资产条目。",
    `请严格只输出一个合法 JSON 对象（不要使用 Markdown 代码块，不要输出任何额外说明），顶层 key 仅包含 ${keyList}：`,
    selectedSpecs,
    "每个 key 的值必须为 {\"title\":\"简短资产名称\",\"content\":\"独立复用的中文特征描述\"}，各维度内容保持解耦互不串台。",
  ].join("\n");
}

export function parseBatchAssetReverseResponse(raw: string, categories: ReadonlyArray<AssetCategory>): AssetDraftMap {
  const ordered = orderAssetCategories(categories);
  if (!ordered.length) return {};

  const stripped = raw
    .replace(/\r\n?/g, "\n")
    .replace(/^```[a-zA-Z]*\n?/, "")
    .replace(/\n?```\s*$/, "")
    .trim();

  const drafts: AssetDraftMap = {};
  const firstBrace = stripped.indexOf("{");
  const lastBrace = stripped.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(stripped.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const cat of ordered) {
          const entry = parsed[cat];
          if (typeof entry === "string") {
            const content = cleanDraftText(entry, MAX_CREATIVE_CONTENT_LENGTH);
            if (content) drafts[cat] = { title: "", content };
            continue;
          }
          if (entry && typeof entry === "object" && !Array.isArray(entry)) {
            const record = entry as Record<string, unknown>;
            const content = cleanDraftText(record.content ?? record.description ?? record.prompt, MAX_CREATIVE_CONTENT_LENGTH);
            const title = cleanDraftTitle(record.title ?? record.name);
            if (content || title) {
              drafts[cat] = { title, content };
            }
          }
        }
      }
    } catch {
      // JSON 解析失败时走分块文本降级
    }
  }

  if (!Object.values(drafts).some((entry) => Boolean(entry?.content))) {
    const structured = parseStructuredReverseToAssetDrafts(stripped);
    for (const cat of ordered) {
      const hit = structured[cat];
      if (hit?.content) {
        drafts[cat] = hit;
      }
    }
  }

  if (!Object.values(drafts).some((entry) => Boolean(entry?.content))) {
    throw new Error("AI 未能拆解出有效的资产描述，请重试。");
  }
  return drafts;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片数据失败"));
    reader.readAsDataURL(blob);
  });
}

async function downscaleBlobForVision(blob: Blob): Promise<string> {
  if (typeof document === "undefined") return readBlobAsDataUrl(blob);
  try {
    let source: CanvasImageSource;
    let width: number;
    let height: number;
    let cleanup: () => void;

    if (typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(blob);
      source = bitmap;
      width = bitmap.width;
      height = bitmap.height;
      cleanup = () => bitmap.close();
    } else if (typeof Image !== "undefined") {
      const url = URL.createObjectURL(blob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const element = new Image();
          element.onload = () => resolve(element);
          element.onerror = () => reject(new Error("图片解码失败"));
          element.src = url;
        });
        source = img;
        width = img.naturalWidth || img.width;
        height = img.naturalHeight || img.height;
        cleanup = () => URL.revokeObjectURL(url);
      } catch (err) {
        URL.revokeObjectURL(url);
        throw err;
      }
    } else {
      return readBlobAsDataUrl(blob);
    }

    try {
      if (!width || !height) return readBlobAsDataUrl(blob);
      const longest = Math.max(width, height);
      const scale = longest > VISION_MAX_SIDE ? VISION_MAX_SIDE / longest : 1;
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return readBlobAsDataUrl(blob);
      ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
      const encoded = canvas.toDataURL("image/jpeg", 0.84);
      return encoded.startsWith("data:image/") ? encoded : readBlobAsDataUrl(blob);
    } finally {
      cleanup();
    }
  } catch {
    return readBlobAsDataUrl(blob);
  }
}

export async function prepareVisionDataUrlFromExample(example: EditableExample, signal?: AbortSignal): Promise<string> {
  if ("file" in example) {
    return downscaleBlobForVision(example.file);
  }
  const { itemId, exampleId } = example.source;
  const response = await request.get<Blob>(`/api/creative/${itemId}/examples/${exampleId}`, {
    responseType: "blob",
    signal,
    timeout: 60_000,
    redirectOnUnauthorized: false,
  } as AxiosRequestConfig & { redirectOnUnauthorized?: boolean });
  return downscaleBlobForVision(response.data);
}

function extractChatCompletionText(payload: { choices?: Array<{ message?: { content?: unknown } }> }): string {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item === "object" && item && "text" in item ? String((item as { text?: unknown }).text || "") : ""))
      .join("");
  }
  return "";
}

async function callVisionChatCompletion(prompt: string, imageDataUrl: string, signal?: AbortSignal): Promise<string> {
  const config: AxiosRequestConfig & { redirectOnUnauthorized?: boolean } = {
    signal,
    timeout: 180_000,
    redirectOnUnauthorized: false,
  };
  const response = await request.post<{ choices?: Array<{ message?: { content?: unknown } }> }>(
    "/v1/chat/completions",
    {
      model: "auto",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: imageDataUrl } },
          ],
        },
      ],
      temperature: 0.4,
    },
    config,
  );
  return extractChatCompletionText(response.data);
}

export async function reverseCreativePromptFromExample(opts: {
  example: EditableExample;
  mode: ReversePromptMode;
  assetCategory?: AssetCategory;
  signal?: AbortSignal;
}): Promise<string> {
  const { example, mode, assetCategory, signal } = opts;
  const imageDataUrl = await prepareVisionDataUrlFromExample(example, signal);
  const instruction = buildReversePromptInstruction(mode, assetCategory);
  const raw = await callVisionChatCompletion(instruction, imageDataUrl, signal);
  return sanitizeReversePrompt(raw, assetCategory ? "full" : mode);
}

export async function reverseCreativeAssetsFromExample(opts: {
  example: EditableExample;
  categories: ReadonlyArray<AssetCategory>;
  signal?: AbortSignal;
}): Promise<AssetDraftMap> {
  const ordered = orderAssetCategories(opts.categories);
  if (!ordered.length) return {};
  const imageDataUrl = await prepareVisionDataUrlFromExample(opts.example, opts.signal);
  const instruction = buildBatchAssetReverseInstruction(ordered);
  const raw = await callVisionChatCompletion(instruction, imageDataUrl, opts.signal);
  return parseBatchAssetReverseResponse(raw, ordered);
}
