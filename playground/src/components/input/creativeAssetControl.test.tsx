// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../../store'
import CreativeAssetControl from './creativeAssetControl'

const mocks = vi.hoisted(() => ({
  fetchCreative: vi.fn(),
  fetchCreativeCover: vi.fn(),
  fetchCreativeItemImages: vi.fn(),
  blobToDataUrl: vi.fn(),
  storeImage: vi.fn(),
  cacheImage: vi.fn(),
}))

vi.mock('../../lib/creativeLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/creativeLibrary')>()
  return {
    ...actual,
    fetchCreative: mocks.fetchCreative,
    fetchCreativeCover: mocks.fetchCreativeCover,
    fetchCreativeItemImages: mocks.fetchCreativeItemImages,
    blobToDataUrl: mocks.blobToDataUrl,
  }
})

vi.mock('../../lib/db', () => ({
  storeImage: mocks.storeImage,
}))

vi.mock('../../lib/imageCache', () => ({
  cacheImage: mocks.cacheImage,
}))

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
  URL.createObjectURL = vi.fn(() => 'blob:mock-cover')
  URL.revokeObjectURL = vi.fn()

  useStore.setState({
    ...useStore.getInitialState(),
    prompt: '',
    inputImages: [],
  })

  mocks.fetchCreative.mockResolvedValue({
    items: [
      {
        id: 'asset-with-text',
        kind: 'asset',
        asset_category: 'model',
        title: '蓝眼布偶猫',
        display_title: '蓝眼布偶猫',
        content: '奶油白色长毛蓝眼布偶猫',
        tags: ['猫咪'],
        has_cover: true,
        updated_at: '2026-12-05T01:00:00.000Z',
        is_favorite: true,
      },
      {
        id: 'asset-image-only',
        kind: 'asset',
        asset_category: 'scene',
        title: '纯图客厅',
        display_title: '纯图客厅',
        content: '',
        tags: [],
        has_cover: true,
        is_favorite: false,
      },
    ],
  })
  mocks.fetchCreativeCover.mockResolvedValue(new Blob(['cover'], { type: 'image/png' }))
  mocks.fetchCreativeItemImages.mockResolvedValue([new Blob(['img'], { type: 'image/png' })])
  mocks.blobToDataUrl.mockResolvedValue('data:image/png;base64,ASSET_IMG')
  mocks.storeImage.mockResolvedValue('stored-asset-img')

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe('CreativeAssetControl', () => {
  it('only requests thumbnails when a tile nears the scroll viewport', async () => {
    const callbacks = new Map<Element, IntersectionObserverCallback>()
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) { callbacks.set(target, this.callback) }
      disconnect() {}
    })
    try {
      await act(async () => root.render(<CreativeAssetControl />))
      const openButton = container.querySelector<HTMLButtonElement>('button')!
      await act(async () => openButton.click())
      expect(callbacks.size).toBe(2)
      expect(mocks.fetchCreativeCover).not.toHaveBeenCalled()

      const [tile, visible] = [...callbacks.entries()][0]
      await act(async () => visible([{ target: tile, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver))
      expect(mocks.fetchCreativeCover).toHaveBeenCalledExactlyOnceWith('asset-with-text', expect.any(AbortSignal), true, '2026-12-05T01:00:00.000Z')
      expect(mocks.fetchCreativeItemImages).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('imports prompt text by default without fetching reference images', async () => {
    await act(async () => root.render(<CreativeAssetControl />))
    const openBtn = container.querySelector<HTMLButtonElement>('button')!
    await act(async () => openBtn.click())

    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(checkbox.checked).toBe(false)
    expect(container.textContent).toContain('同时导入参考图')

    const tile = container.querySelector<HTMLButtonElement>('button[aria-label="引用资产 蓝眼布偶猫"]')!
    await act(async () => tile.click())

    expect(mocks.fetchCreativeItemImages).not.toHaveBeenCalled()
    expect(useStore.getState().prompt).toBe('奶油白色长毛蓝眼布偶猫')
    expect(useStore.getState().inputImages).toHaveLength(0)
  })

  it('imports both prompt and reference images when checked, and falls back to image for image-only assets', async () => {
    mocks.blobToDataUrl
      .mockResolvedValueOnce('data:image/png;base64,ASSET_1')
      .mockResolvedValueOnce('data:image/png;base64,ASSET_2')
    mocks.storeImage
      .mockResolvedValueOnce('stored-asset-img-1')
      .mockResolvedValueOnce('stored-asset-img-2')

    await act(async () => root.render(<CreativeAssetControl />))
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click())

    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => checkbox.click())
    expect(checkbox.checked).toBe(true)

    const tile = container.querySelector<HTMLButtonElement>('button[aria-label="引用资产 蓝眼布偶猫"]')!
    await act(async () => tile.click())

    expect(mocks.fetchCreativeItemImages).toHaveBeenCalledTimes(1)
    expect(useStore.getState().prompt).toBe('奶油白色长毛蓝眼布偶猫')
    expect(useStore.getState().inputImages).toHaveLength(1)

    // Reopen without checking and click image-only asset -> falls back to importing image
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click())
    const tile2 = container.querySelector<HTMLButtonElement>('button[aria-label="引用资产 纯图客厅"]')!
    await act(async () => tile2.click())
    expect(useStore.getState().inputImages).toHaveLength(2)
  })
})
