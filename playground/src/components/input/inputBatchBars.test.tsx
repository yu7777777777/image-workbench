// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_PARAMS, type TaskRecord } from '../../types'
import InputBatchBars from './inputBatchBars'

function makeTask(id: string, isFavorite = false): TaskRecord {
  return {
    id,
    createdAt: 1,
    finishedAt: 1,
    elapsed: null,
    prompt: `task-${id}`,
    inputImageIds: [],
    params: { ...DEFAULT_PARAMS },
    outputImages: [],
    status: 'done',
    error: null,
    isFavorite,
  }
}

let container: HTMLDivElement | null = null
let root: Root | null = null

function renderBar(props: Partial<Parameters<typeof InputBatchBars>[0]> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const defaultProps: Parameters<typeof InputBatchBars>[0] = {
    showFavoriteCollectionBatchBar: false,
    showTaskBatchBar: true,
    selectedTaskIds: ['t1', 't2'],
    tasks: [makeTask('t1', false), makeTask('t2', true)],
    clearFavoriteCollectionSelection: vi.fn(),
    onSelectAllVisibleFavoriteCollections: vi.fn(),
    onInvertVisibleFavoriteCollections: vi.fn(),
    onDownloadSelectedFavoriteCollections: vi.fn(),
    onDeleteSelectedFavoriteCollections: vi.fn(),
    clearSelection: vi.fn(),
    onSelectAllVisibleTasks: vi.fn(),
    onInvertVisibleTasks: vi.fn(),
    onToggleFavorite: vi.fn(),
    onDownloadSelected: vi.fn(),
    onDeleteSelected: vi.fn(),
  }

  const merged = { ...defaultProps, ...props }
  act(() => {
    root!.render(<InputBatchBars {...merged} />)
  })
  return merged
}

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount()
    })
    root = null
  }
  if (container) {
    container.remove()
    container = null
  }
})

describe('InputBatchBars', () => {
  it('renders nothing when both batch bars are hidden', () => {
    renderBar({ showTaskBatchBar: false, showFavoriteCollectionBatchBar: false })
    expect(container?.firstChild).toBeNull()
  })

  it('uses solid high-contrast surfaces instead of invalid Tailwind v3 opacity classes and triggers task actions', () => {
    const props = renderBar()
    const wrapper = container!.firstElementChild as HTMLElement
    expect(wrapper.dataset.noDragSelect).toBe('true')

    const pill = wrapper.firstElementChild as HTMLElement
    expect(pill.className).toContain('bg-white')
    expect(pill.className).toContain('ring-slate-900/[0.06]')
    expect(pill.className).not.toContain('bg-white/94')
    expect(pill.className).not.toContain('bg-gray-800/92')

    expect(container!.textContent).toContain('已选 2 张')
    expect(container!.textContent).toContain('全选')
    expect(container!.textContent).toContain('反选')
    expect(container!.textContent).toContain('收藏')
    expect(container!.textContent).toContain('下载')
    expect(container!.textContent).toContain('删除 (2)')

    const clickByTextOrLabel = (match: string) => {
      const buttons = Array.from(container!.querySelectorAll('button'))
      const target = buttons.find(
        (btn) => btn.getAttribute('aria-label') === match || btn.textContent?.includes(match)
      )
      expect(target).toBeDefined()
      act(() => {
        target!.click()
      })
    }

    clickByTextOrLabel('退出选择')
    clickByTextOrLabel('全选')
    clickByTextOrLabel('反选')
    clickByTextOrLabel('编辑收藏夹')
    clickByTextOrLabel('下载选中')
    clickByTextOrLabel('删除 (2)')

    expect(props.clearSelection).toHaveBeenCalledTimes(1)
    expect(props.onSelectAllVisibleTasks).toHaveBeenCalledTimes(1)
    expect(props.onInvertVisibleTasks).toHaveBeenCalledTimes(1)
    expect(props.onToggleFavorite).toHaveBeenCalledTimes(1)
    expect(props.onDownloadSelected).toHaveBeenCalledTimes(1)
    expect(props.onDeleteSelected).toHaveBeenCalledTimes(1)
  })

  it('shows neutral prompt and disables destructive/item actions when zero tasks are selected', () => {
    renderBar({ selectedTaskIds: [] })
    expect(container!.textContent).toContain('点击图片勾选')

    const buttons = Array.from(container!.querySelectorAll('button'))
    const favoriteBtn = buttons.find((b) => b.getAttribute('aria-label') === '编辑收藏夹')
    const downloadBtn = buttons.find((b) => b.getAttribute('aria-label') === '下载选中')
    const deleteBtn = buttons.find((b) => b.textContent?.includes('删除'))

    expect(favoriteBtn?.disabled).toBe(true)
    expect(downloadBtn?.disabled).toBe(true)
    expect(deleteBtn?.disabled).toBe(true)
  })

  it('renders solid surface for favorite collection batch bar and invokes its actions', () => {
    const props = renderBar({
      showFavoriteCollectionBatchBar: true,
      showTaskBatchBar: false,
    })

    const wrapper = container!.firstElementChild as HTMLElement
    expect(wrapper.dataset.noDragSelect).toBe('true')
    const pill = wrapper.firstElementChild as HTMLElement
    expect(pill.className).toContain('bg-white')
    expect(pill.className).not.toContain('bg-white/90')

    const clickAria = (label: string) => {
      const btn = container!.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null
      expect(btn).not.toBeNull()
      act(() => {
        btn!.click()
      })
    }

    clickAria('取消选择')
    clickAria('全选收藏夹')
    clickAria('反选收藏夹')
    clickAria('下载选中')
    clickAria('删除选中')

    expect(props.clearFavoriteCollectionSelection).toHaveBeenCalledTimes(1)
    expect(props.onSelectAllVisibleFavoriteCollections).toHaveBeenCalledTimes(1)
    expect(props.onInvertVisibleFavoriteCollections).toHaveBeenCalledTimes(1)
    expect(props.onDownloadSelectedFavoriteCollections).toHaveBeenCalledTimes(1)
    expect(props.onDeleteSelectedFavoriteCollections).toHaveBeenCalledTimes(1)
  })
})
