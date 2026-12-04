import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDefaultOpenAIProfile, normalizeSettings } from './apiProfiles'
import {
  buildBatchAssetReverseInstruction,
  buildReversePromptInstruction,
  parseBatchAssetReverseResponse,
  parseStructuredReverseToAssetDrafts,
  reverseAssetsFromImage,
  reversePromptFromImage,
  sanitizeReversePrompt,
} from './imageReversePrompt'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('imageReversePrompt', () => {
  it('builds distinct instructions for prompt modes and asset categories', () => {
    expect(buildReversePromptInstruction('full')).toContain('反推专家')
    expect(buildReversePromptInstruction('style')).toContain('不要出现“图片中的猫/人/产品”')
    expect(buildReversePromptInstruction('structured')).toContain('【主体特征】')
    expect(buildReversePromptInstruction('structured')).toContain('【色调与光影】')
    expect(buildReversePromptInstruction('full', 'model')).toContain('毛发/发型与颜色')
    expect(buildReversePromptInstruction('full', 'scene')).toContain('场景参考')
  })

  it('sanitizes structured output while preserving section labels', () => {
    const raw = '```text\n- 【主体特征】蓝眼奶油色长毛布偶猫\n- 【场景环境】原木客厅与米色地毯\n- 【色调与光影】柔和自然窗光，暖奶油色调\n```'
    expect(sanitizeReversePrompt(raw, 'structured')).toBe(
      '【主体特征】蓝眼奶油色长毛布偶猫\n【场景环境】原木客厅与米色地毯\n【色调与光影】柔和自然窗光，暖奶油色调',
    )
  })

  it('sends image_url via chat completions and cleans returned prompt', async () => {
    const profile = createDefaultOpenAIProfile({
      id: 'shared-text',
      name: '[共享] 视觉文本',
      baseUrl: 'https://pool.example/v1',
      apiKey: 'secret',
      model: 'gpt-4o',
      apiMode: 'responses',
    })
    const settings = normalizeSettings({ profiles: [profile], agentTextProfileId: profile.id })
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        choices: [{ message: { content: '以下是：“日系暖光客厅中的蓝眼布偶猫，浅景深自然窗光”' } }],
      }), { status: 200 }),
    )
    globalThis.fetch = fetchMock as typeof fetch

    const result = await reversePromptFromImage({
      settings,
      profile,
      dataUrl: 'data:image/png;base64,aGVsbG8=',
      mode: 'full',
    })

    expect(result).toBe('日系暖光客厅中的蓝眼布偶猫，浅景深自然窗光')
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
    expect(body.messages[0].content[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,aGVsbG8=' },
    })
  })

  it('parses structured reverse prompt into decoupled asset category drafts', () => {
    const structured = [
      '- 【主体特征】一只奶油白色长毛蓝眼布偶猫，佩戴浅蓝胸背带',
      '- 【场景环境】简洁日系原木风客厅，浅灰白地面与绿植点缀',
      '- 【色调与光影】暖阳漫射窗光，柔和低反差奶油胶片质感',
    ].join('\n')
    expect(parseStructuredReverseToAssetDrafts(structured)).toEqual({
      model: { title: '', content: '一只奶油白色长毛蓝眼布偶猫，佩戴浅蓝胸背带' },
      scene: { title: '', content: '简洁日系原木风客厅，浅灰白地面与绿植点缀' },
      style: { title: '', content: '暖阳漫射窗光，柔和低反差奶油胶片质感' },
    })
  })

  it('builds batch asset instruction and parses fenced JSON or structured fallback', async () => {
    const instruction = buildBatchAssetReverseInstruction(['style', 'model', 'scene'])
    expect(instruction).toContain('"model"')
    expect(instruction).toContain('"scene"')
    expect(instruction).toContain('"style"')

    const fencedJson = '```json\n{"model":{"title":"蓝眼布偶猫","content":"奶油白长毛幼猫"},"scene":{"title":"原木客厅","content":"温暖木质家具与窗帘"},"style":{"title":"暖阳奶油风","content":"柔和暖调漫射光"}}\n```'
    expect(parseBatchAssetReverseResponse(fencedJson, ['model', 'scene', 'style'])).toEqual({
      model: { title: '蓝眼布偶猫', content: '奶油白长毛幼猫' },
      scene: { title: '原木客厅', content: '温暖木质家具与窗帘' },
      style: { title: '暖阳奶油风', content: '柔和暖调漫射光' },
    })

    const fallbackStructured = '【主体特征】蓝眼布偶猫\n【色调与光影】柔和暖调漫射光'
    expect(parseBatchAssetReverseResponse(fallbackStructured, ['model', 'style'])).toEqual({
      model: { title: '', content: '蓝眼布偶猫' },
      style: { title: '', content: '柔和暖调漫射光' },
    })

    expect(() => parseBatchAssetReverseResponse('无有效内容', ['model', 'scene'])).toThrow('未能拆解出有效的资产描述')

    const profile = createDefaultOpenAIProfile({
      id: 'shared-text',
      name: '[共享] 视觉文本',
      baseUrl: 'https://pool.example/v1',
      apiKey: 'secret',
      model: 'gpt-4o',
      apiMode: 'responses',
    })
    const settings = normalizeSettings({ profiles: [profile], agentTextProfileId: profile.id })
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        choices: [{ message: { content: fencedJson } }],
      }), { status: 200 }),
    )
    globalThis.fetch = fetchMock as typeof fetch

    const drafts = await reverseAssetsFromImage({
      settings,
      profile,
      dataUrl: 'data:image/png;base64,aGVsbG8=',
      categories: ['model', 'scene', 'style'],
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(drafts.model?.title).toBe('蓝眼布偶猫')
    expect(drafts.scene?.content).toBe('温暖木质家具与窗帘')
    expect(drafts.style?.title).toBe('暖阳奶油风')
  })
})
