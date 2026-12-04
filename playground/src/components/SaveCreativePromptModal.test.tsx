// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SaveCreativePromptModal from './SaveCreativePromptModal'

const mocks = vi.hoisted(() => ({
  fetchCreative: vi.fn(),
  createCreativeItem: vi.fn(),
  setCreativeFavorite: vi.fn(),
  prepareCreativeImageUploadData: vi.fn(),
  reversePromptFromImage: vi.fn(),
  reverseAssetsFromImage: vi.fn(),
  getAgentTextApiProfile: vi.fn(),
}))

vi.mock('../store', () => ({
  useStore: (selector: (s: { settings: Record<string, unknown> }) => unknown) => selector({ settings: {} }),
}))

vi.mock('../lib/apiProfiles', () => ({
  getAgentTextApiProfile: mocks.getAgentTextApiProfile,
}))

vi.mock('../lib/creativeLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/creativeLibrary')>()
  return {
    ...actual,
    fetchCreative: mocks.fetchCreative,
    createCreativeItem: mocks.createCreativeItem,
    setCreativeFavorite: mocks.setCreativeFavorite,
    prepareCreativeImageUploadData: mocks.prepareCreativeImageUploadData,
  }
})

vi.mock('../lib/imageReversePrompt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/imageReversePrompt')>()
  return {
    ...actual,
    reversePromptFromImage: mocks.reversePromptFromImage,
    reverseAssetsFromImage: mocks.reverseAssetsFromImage,
  }
})

vi.mock('../lib/imageCache', () => ({
  getCachedImage: (id: string) => `data:image/png;base64,cached-${id}`,
  ensureImageCached: vi.fn().mockResolvedValue(''),
}))

vi.mock('../lib/db', () => ({
  getImage: vi.fn(),
}))

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  mocks.getAgentTextApiProfile.mockReturnValue({ id: 'shared-text', model: 'gpt-4o' })
  mocks.reversePromptFromImage.mockResolvedValue('奶油色长毛蓝眼布偶猫，日系原木风客厅，柔和窗光')
  mocks.reverseAssetsFromImage.mockResolvedValue({
    model: { title: '蓝眼布偶猫', content: '奶油色长毛布偶猫，冰蓝色大眼睛' },
    scene: { title: '原木风客厅', content: '浅色木地板与柔光落地窗客厅' },
    style: { title: '暖阳奶油色调', content: '温暖柔和的自然漫射光与低反差奶油色调' },
  })
  mocks.fetchCreative.mockResolvedValue({
    items: [
      { id: '1', title: 'A', display_title: 'A', content: 'x', kind: 'prompt', tags: ['美食', '手账'], has_cover: false, is_favorite: false },
      { id: '2', title: 'B', display_title: 'B', content: 'y', kind: 'prompt', tags: ['美食'], has_cover: false, is_favorite: false },
    ],
  })
  mocks.prepareCreativeImageUploadData.mockImplementation(async (dataUrl: string) => `encoded:${dataUrl}`)
  mocks.createCreativeItem.mockImplementation(async (payload: { kind: string; asset_category?: string }) => ({
    id: 'created-1',
    title: '香煎脆皮豆腐',
    display_title: '香煎脆皮豆腐',
    content: 'ins手账风格',
    kind: payload.kind,
    asset_category: payload.asset_category || '',
    tags: ['美食', '手账'],
    has_cover: true,
    is_favorite: false,
  }))
  mocks.setCreativeFavorite.mockResolvedValue(undefined)

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe('SaveCreativePromptModal', () => {
  it('prefills prompt, selects current output image, submits with tags and favorite', async () => {
    const onSaved = vi.fn()
    await act(async () => {
      root.render(
        <SaveCreativePromptModal
          initialPrompt="ins手账风格"
          outputImageIds={['img-1', 'img-2']}
          currentOutputImageId="img-2"
          imageSrcs={{
            'img-1': 'data:image/png;base64,ONE',
            'img-2': 'data:image/png;base64,TWO',
          }}
          onClose={vi.fn()}
          onSaved={onSaved}
        />,
      )
    })

    const img1Btn = container.querySelector<HTMLButtonElement>('button[aria-label="示例图 1"]')!
    const img2Btn = container.querySelector<HTMLButtonElement>('button[aria-label="示例图 2"]')!
    expect(img2Btn.getAttribute('aria-pressed')).toBe('true')
    expect(img1Btn.getAttribute('aria-pressed')).toBe('false')

    await act(async () => img1Btn.click())
    expect(img1Btn.getAttribute('aria-pressed')).toBe('true')

    const titleInput = container.querySelector<HTMLInputElement>('input[placeholder*="留空"]')!
    const tagInput = container.querySelector<HTMLInputElement>('input[placeholder*="输入标签"]')!
    const setNativeValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }

    await act(async () => setNativeValue(titleInput, '香煎脆皮豆腐'))
    const suggestedChip = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '#美食')!
    await act(async () => suggestedChip.click())
    await act(async () => setNativeValue(tagInput, '#教程'))

    const form = container.querySelector('form')!
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(mocks.createCreativeItem).toHaveBeenCalledWith({
      kind: 'prompt',
      title: '香煎脆皮豆腐',
      content: 'ins手账风格',
      tags: ['美食', '教程'],
      examples: [
        { data: 'encoded:data:image/png;base64,TWO' },
        { data: 'encoded:data:image/png;base64,ONE' },
      ],
    })
    expect(mocks.setCreativeFavorite).toHaveBeenCalledWith('created-1', true)
    expect(onSaved).toHaveBeenCalledWith({
      item: expect.objectContaining({ id: 'created-1' }),
      items: [expect.objectContaining({ id: 'created-1' })],
      kind: 'prompt',
      favoriteWarning: false,
    })
  })

  it('switches to visual asset tab, supports category-aware AI reverse prompt, and allows image-only asset save', async () => {
    const onSaved = vi.fn()
    await act(async () => {
      root.render(
        <SaveCreativePromptModal
          initialPrompt=""
          outputImageIds={['img-1']}
          currentOutputImageId="img-1"
          imageSrcs={{ 'img-1': 'data:image/png;base64,CAT' }}
          onClose={vi.fn()}
          onSaved={onSaved}
        />,
      )
    })

    const assetTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) => b.textContent?.includes('视觉资产')) as HTMLButtonElement
    await act(async () => assetTab.click())

    const modelBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '角色·模特') as HTMLButtonElement
    const sceneBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '场景·背景') as HTMLButtonElement
    await act(async () => sceneBtn.click())
    await act(async () => modelBtn.click())
    expect(sceneBtn.getAttribute('aria-pressed')).toBe('true')
    expect(modelBtn.getAttribute('aria-pressed')).toBe('false')

    const reverseBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('AI 反推')) as HTMLButtonElement
    await act(async () => reverseBtn.click())

    expect(mocks.reversePromptFromImage).toHaveBeenCalledWith(expect.objectContaining({
      dataUrl: 'data:image/png;base64,CAT',
      assetCategory: 'scene',
    }))
    const textarea = container.querySelector('textarea')!
    expect(textarea.value).toBe('奶油色长毛蓝眼布偶猫，日系原木风客厅，柔和窗光')

    // Clear description and verify image-only asset can still save
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, '')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const form = container.querySelector('form')!
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(mocks.createCreativeItem).toHaveBeenCalledWith({
      kind: 'asset',
      asset_category: 'scene',
      title: '',
      content: '',
      tags: [],
      examples: [{ data: 'encoded:data:image/png;base64,CAT' }],
    })
    expect(onSaved).toHaveBeenCalledWith({
      item: expect.objectContaining({ id: 'created-1', kind: 'asset' }),
      items: [expect.objectContaining({ id: 'created-1', kind: 'asset' })],
      kind: 'asset',
      favoriteWarning: false,
    })
  })

  it('supports multi-selecting asset categories, one-click AI split, and batch saving independent assets', async () => {
    const onSaved = vi.fn()
    let seq = 0
    mocks.createCreativeItem.mockImplementation(async (payload: { kind: string; asset_category?: string; title: string; content: string }) => {
      seq += 1
      return {
        id: `asset-${seq}`,
        title: payload.title,
        display_title: payload.title || '资产',
        content: payload.content,
        kind: payload.kind,
        asset_category: payload.asset_category || '',
        tags: [],
        has_cover: true,
        is_favorite: false,
      }
    })

    await act(async () => {
      root.render(
        <SaveCreativePromptModal
          initialPrompt=""
          initialKind="asset"
          outputImageIds={['img-1']}
          currentOutputImageId="img-1"
          imageSrcs={{ 'img-1': 'data:image/png;base64,CAT' }}
          onClose={vi.fn()}
          onSaved={onSaved}
        />,
      )
    })

    const sceneBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '场景·背景') as HTMLButtonElement
    const styleBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '风格·色调') as HTMLButtonElement
    await act(async () => sceneBtn.click())
    await act(async () => styleBtn.click())

    expect(container.textContent).toContain('已选 3 类资产')
    expect(container.querySelectorAll('[data-asset-category]').length).toBe(3)

    const splitBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('AI 一键拆解')) as HTMLButtonElement
    await act(async () => splitBtn.click())

    expect(mocks.reverseAssetsFromImage).toHaveBeenCalledWith(expect.objectContaining({
      dataUrl: 'data:image/png;base64,CAT',
      categories: ['model', 'scene', 'style'],
    }))

    expect(container.querySelector<HTMLInputElement>('input[aria-label="角色·模特 名称"]')?.value).toBe('蓝眼布偶猫')
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="场景·背景 特征描述"]')?.value).toBe('浅色木地板与柔光落地窗客厅')
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="风格·色调 特征描述"]')?.value).toBe('温暖柔和的自然漫射光与低反差奶油色调')

    const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(submitBtn.textContent).toContain('一键存入 3 项视觉资产')

    const form = container.querySelector('form')!
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(mocks.prepareCreativeImageUploadData).toHaveBeenCalledTimes(1)
    expect(mocks.createCreativeItem).toHaveBeenCalledTimes(3)
    expect(mocks.createCreativeItem).toHaveBeenNthCalledWith(1, expect.objectContaining({
      kind: 'asset',
      asset_category: 'model',
      title: '蓝眼布偶猫',
      content: '奶油色长毛布偶猫，冰蓝色大眼睛',
    }))
    expect(mocks.createCreativeItem).toHaveBeenNthCalledWith(2, expect.objectContaining({
      kind: 'asset',
      asset_category: 'scene',
      title: '原木风客厅',
      content: '浅色木地板与柔光落地窗客厅',
    }))
    expect(mocks.createCreativeItem).toHaveBeenNthCalledWith(3, expect.objectContaining({
      kind: 'asset',
      asset_category: 'style',
      title: '暖阳奶油色调',
      content: '温暖柔和的自然漫射光与低反差奶油色调',
    }))
    expect(mocks.setCreativeFavorite).toHaveBeenCalledTimes(3)
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'asset',
      items: expect.arrayContaining([
        expect.objectContaining({ id: 'asset-1', asset_category: 'model' }),
        expect.objectContaining({ id: 'asset-2', asset_category: 'scene' }),
        expect.objectContaining({ id: 'asset-3', asset_category: 'style' }),
      ]),
    }))
  })

  it('validates empty prompt inline and reports favorite warning without failing save', async () => {
    const onSaved = vi.fn()
    mocks.setCreativeFavorite.mockRejectedValueOnce(new Error('收藏失败'))

    await act(async () => {
      root.render(
        <SaveCreativePromptModal
          initialPrompt="   "
          outputImageIds={[]}
          currentOutputImageId=""
          imageSrcs={{}}
          onClose={vi.fn()}
          onSaved={onSaved}
        />,
      )
    })

    const form = container.querySelector('form')!
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('请输入提示词内容')
    expect(mocks.createCreativeItem).not.toHaveBeenCalled()

    const textarea = container.querySelector('textarea')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, '有效提示词')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(mocks.createCreativeItem).toHaveBeenCalledWith({
      kind: 'prompt',
      title: '',
      content: '有效提示词',
      tags: [],
      examples: [],
    })
    expect(onSaved).toHaveBeenCalledWith({
      item: expect.objectContaining({ id: 'created-1' }),
      items: [expect.objectContaining({ id: 'created-1' })],
      kind: 'prompt',
      favoriteWarning: true,
    })
  })

  it('prefills initialAssetCategories and initialAssetDrafts directly without calling AI again', async () => {
    const onSaved = vi.fn()
    await act(async () => {
      root.render(
        <SaveCreativePromptModal
          initialPrompt=""
          initialKind="asset"
          initialAssetCategories={['model', 'scene', 'style']}
          initialAssetDrafts={{
            model: { title: '预设模特', content: '蓝眼奶油色布偶猫' },
            scene: { title: '', content: '原木风客厅' },
            style: { title: '', content: '暖阳奶油色调' },
          }}
          outputImageIds={['img-1']}
          currentOutputImageId="img-1"
          imageSrcs={{ 'img-1': 'data:image/png;base64,CAT' }}
          onClose={vi.fn()}
          onSaved={onSaved}
        />,
      )
    })

    expect(mocks.reverseAssetsFromImage).not.toHaveBeenCalled()
    expect(container.querySelector<HTMLInputElement>('input[aria-label="角色·模特 名称"]')?.value).toBe('预设模特')
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="场景·背景 特征描述"]')?.value).toBe('原木风客厅')
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="风格·色调 特征描述"]')?.value).toBe('暖阳奶油色调')

    const form = container.querySelector('form')!
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(mocks.createCreativeItem).toHaveBeenCalledTimes(3)
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ kind: 'asset' }))
  })

  it('preserves draft when switching single asset category via selecting another and deselecting previous', async () => {
    await act(async () => {
      root.render(
        <SaveCreativePromptModal
          initialPrompt="梦幻柔和逆光美学"
          initialKind="asset"
          outputImageIds={['img-1']}
          currentOutputImageId="img-1"
          imageSrcs={{ 'img-1': 'data:image/png;base64,CAT' }}
          onClose={vi.fn()}
          onSaved={vi.fn()}
        />,
      )
    })

    const modelBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '角色·模特') as HTMLButtonElement
    const styleBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '风格·色调') as HTMLButtonElement

    await act(async () => styleBtn.click())
    await act(async () => modelBtn.click())

    expect(modelBtn.getAttribute('aria-pressed')).toBe('false')
    expect(styleBtn.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('textarea')?.value).toBe('梦幻柔和逆光美学')
  })
})
