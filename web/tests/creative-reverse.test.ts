import { describe, expect, it } from "bun:test";

import {
  buildBatchAssetReverseInstruction,
  buildReversePromptInstruction,
  parseBatchAssetReverseResponse,
  parseStructuredReverseToAssetDrafts,
  sanitizeReversePrompt,
} from "../src/lib/creative-reverse";

describe("creative-reverse", () => {
  it("builds distinct instructions for prompt modes and asset categories", () => {
    expect(buildReversePromptInstruction("full")).toContain("反推专家");
    expect(buildReversePromptInstruction("style")).toContain("不要出现“图片中的猫/人/产品”");
    expect(buildReversePromptInstruction("structured")).toContain("【主体特征】");
    expect(buildReversePromptInstruction("full", "model")).toContain("角色设定");
    expect(buildReversePromptInstruction("full", "scene")).toContain("场景参考");
  });

  it("sanitizes single and structured reverse outputs", () => {
    expect(sanitizeReversePrompt("以下是：“奶油风客厅布偶猫”", "full")).toBe("奶油风客厅布偶猫");
    expect(
      sanitizeReversePrompt("- 【主体特征】猫\n- 【场景环境】客厅\n- 【色调与光影】暖光", "structured"),
    ).toBe("【主体特征】猫\n【场景环境】客厅\n【色调与光影】暖光");
  });

  it("parses batch JSON, fenced JSON, structured fallback, and rejects empty output", () => {
    const batchPrompt = buildBatchAssetReverseInstruction(["style", "model", "scene"]);
    expect(batchPrompt).toContain('"model"');
    expect(batchPrompt).toContain('"scene"');
    expect(batchPrompt).toContain('"style"');

    const fenced = '```json\n{"model":{"title":"蓝眼布偶猫","content":"奶油白长毛幼猫"},"scene":{"title":"原木客厅","content":"温暖木质家具"},"style":{"title":"暖阳色调","content":"柔和漫射窗光"}}\n```';
    expect(parseBatchAssetReverseResponse(fenced, ["model", "scene", "style"])).toEqual({
      model: { title: "蓝眼布偶猫", content: "奶油白长毛幼猫" },
      scene: { title: "原木客厅", content: "温暖木质家具" },
      style: { title: "暖阳色调", content: "柔和漫射窗光" },
    });

    const structured = "【主体特征】布偶猫\n【场景环境】原木客厅\n【色调与光影】暖阳窗光";
    expect(parseStructuredReverseToAssetDrafts(structured)).toEqual({
      model: { title: "", content: "布偶猫" },
      scene: { title: "", content: "原木客厅" },
      style: { title: "", content: "暖阳窗光" },
    });
    expect(parseBatchAssetReverseResponse(structured, ["model", "style"])).toEqual({
      model: { title: "", content: "布偶猫" },
      style: { title: "", content: "暖阳窗光" },
    });

    expect(() => parseBatchAssetReverseResponse("无有效输出", ["model", "scene"])).toThrow("未能拆解出有效的资产描述");
  });
});
