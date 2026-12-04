import { afterEach, describe, expect, it, vi } from 'vitest'
import { POOL_KEY } from './accountPool'
import {
  createCreativeItem,
  createCreativePrompt,
  extractBase64FromDataUrl,
  extractSuggestedCreativeTags,
  fetchCreativeExample,
  fetchCreativeItemImages,
  getAssetCategoryLabel,
  MAX_CREATIVE_TAG_LENGTH,
  MAX_CREATIVE_TAGS,
  normalizeCreativeTag,
  parseCreativeTagDraft,
  prepareCreativeImageUploadData,
  setCreativeFavorite,
  type CreativeItem,
} from './creativeLibrary'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('creativeLibrary tag helpers', () => {
  it('normalizes tags by trimming, stripping leading hashes, and collapsing whitespace', () => {
    expect(normalizeCreativeTag('  ##美食  教程  ')).toBe('美食 教程')
    expect(normalizeCreativeTag('   ')).toBe('')
  })

  it('parses drafts with case-insensitive deduplication and limit enforcement', () => {
    const first = parseCreativeTagDraft(['美食'], '#美食, 手账， #插画 \n 教程')
    expect(first).toEqual({ tags: ['美食', '手账', '插画', '教程'] })

    const tooLong = parseCreativeTagDraft([], 'a'.repeat(MAX_CREATIVE_TAG_LENGTH + 1))
    expect(tooLong.error).toContain(`最多 ${MAX_CREATIVE_TAG_LENGTH} 个字符`)
    expect(tooLong.tags).toEqual([])

    const existingTen = Array.from({ length: MAX_CREATIVE_TAGS }, (_, idx) => `tag-${idx}`)
    const tooMany = parseCreativeTagDraft(existingTen, 'extra')
    expect(tooMany.error).toContain(`最多添加 ${MAX_CREATIVE_TAGS} 个标签`)
    expect(tooMany.tags).toEqual(existingTen)
  })

  it('extracts suggested tags ordered by frequency then Chinese locale', () => {
    const items: CreativeItem[] = [
      { id: '1', title: 'A', display_title: 'A', content: 'x', kind: 'prompt', tags: ['手账', '美食'], has_cover: false, is_favorite: false },
      { id: '2', title: 'B', display_title: 'B', content: 'y', kind: 'prompt', tags: ['美食', '摄影'], has_cover: false, is_favorite: false },
      { id: '3', title: 'C', display_title: 'C', content: 'z', kind: 'prompt', tags: ['美食', '摄影', '插画'], has_cover: false, is_favorite: false },
    ]
    expect(extractSuggestedCreativeTags(items, 3)).toEqual(['美食', '摄影', '插画'])
  })
})

describe('creativeLibrary image and API helpers', () => {
  it('extracts base64 from valid data URLs and returns raw base64 directly for small supported images', async () => {
    const dataUrl = 'data:image/png;base64,aGVsbG8='
    expect(extractBase64FromDataUrl(dataUrl)).toEqual({ mimeType: 'image/png', base64: 'aGVsbG8=' })
    await expect(prepareCreativeImageUploadData(dataUrl)).resolves.toBe('aGVsbG8=')
    expect(() => extractBase64FromDataUrl('https://example.com/a.png')).toThrow('图片格式无效')
  })

  it('posts a creative prompt and surfaces backend validation errors', async () => {
    const created: CreativeItem = {
      id: '1a274a44-c633-4494-9599-cc37da5fd638',
      title: '香煎脆皮豆腐',
      display_title: '香煎脆皮豆腐',
      content: 'ins手账风格',
      kind: 'prompt',
      tags: ['美食'],
      has_cover: true,
      is_favorite: false,
    }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(created), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: { error: '示例图数量超过上限' } }), { status: 422 }))
    globalThis.fetch = fetchMock as typeof fetch

    const result = await createCreativePrompt({
      title: '香煎脆皮豆腐',
      content: 'ins手账风格',
      tags: ['美食'],
      examples: [{ data: 'aGVsbG8=' }],
    })
    expect(result).toEqual(created)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/creative')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${POOL_KEY}`)
    expect(JSON.parse(String(init?.body))).toEqual({
      kind: 'prompt',
      title: '香煎脆皮豆腐',
      content: 'ins手账风格',
      tags: ['美食'],
      examples: [{ data: 'aGVsbG8=' }],
    })

    await expect(createCreativePrompt({
      title: '',
      content: 'x',
      tags: [],
      examples: [],
    })).rejects.toThrow('示例图数量超过上限')
  })

  it('updates favorite status via PUT /api/creative/{id}/favorite', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    globalThis.fetch = fetchMock as typeof fetch

    await setCreativeFavorite('1a274a44-c633-4494-9599-cc37da5fd638', true)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/creative/1a274a44-c633-4494-9599-cc37da5fd638/favorite')
    expect(init?.method).toBe('PUT')
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${POOL_KEY}`)
    expect(JSON.parse(String(init?.body))).toEqual({ favorite: true })
  })

  it('creates visual assets with category and fetches single/all example images', async () => {
    expect(getAssetCategoryLabel('model')).toBe('角色·模特')
    const asset: CreativeItem = {
      id: '1a274a44-c633-4494-9599-cc37da5fd638',
      title: '布偶猫',
      display_title: '布偶猫',
      content: '',
      kind: 'asset',
      asset_category: 'model',
      example_ids: [
        '2b385b55-d744-45a5-86aa-dd48eb6fe749',
        '3c496c66-e855-46b6-97bb-ee59fc70855a',
      ],
      tags: ['宠物'],
      has_cover: true,
      is_favorite: false,
    }

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(asset), { status: 201 }))
      .mockResolvedValueOnce(new Response(new Blob(['one']), { status: 200 }))
      .mockResolvedValueOnce(new Response(new Blob(['two']), { status: 200 }))
      .mockResolvedValueOnce(new Response(new Blob(['single']), { status: 200 }))
    globalThis.fetch = fetchMock as typeof fetch

    const created = await createCreativeItem({
      kind: 'asset',
      asset_category: 'model',
      title: '布偶猫',
      content: '',
      tags: ['宠物'],
      examples: [{ data: 'aGVsbG8=' }],
    })
    expect(created.asset_category).toBe('model')
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      kind: 'asset',
      asset_category: 'model',
    })

    const controller = new AbortController()
    const allBlobs = await fetchCreativeItemImages(asset, undefined, controller.signal)
    expect(allBlobs).toHaveLength(2)
    const singleBlob = await fetchCreativeExample(asset.id, asset.example_ids![0], controller.signal)
    expect(await singleBlob.text()).toBe('single')
  })
})
