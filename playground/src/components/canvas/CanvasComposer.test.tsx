// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../../store'
import { CanvasComposer } from './CanvasComposer'

let container: HTMLDivElement | null = null
let root: Root | null = null

function renderComposer(overrides: Partial<Parameters<typeof CanvasComposer>[0]> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)

  const props: Parameters<typeof CanvasComposer>[0] = {
    prompt: '',
    onPromptChange: vi.fn(),
    expanded: true,
    onExpandedChange: vi.fn(),
    selectedImages: [],
    selectedTextNodes: [],
    hasPinnedRefs: false,
    onDeselectNode: vi.fn(),
    onClearRefs: vi.fn(),
    onStartPickRef: vi.fn(),
    onRoleChange: vi.fn(),
    profileId: useStore.getState().settings.activeProfileId,
    onProfileChange: vi.fn(),
    poolModel: 'gpt-image-2',
    onPoolModelChange: vi.fn(),
    size: 'auto',
    onSizeChange: vi.fn(),
    quality: 'auto',
    onQualityChange: vi.fn(),
    count: 1,
    onCountChange: vi.fn(),
    canSubmit: true,
    submitting: false,
    rewriting: false,
    onSubmit: vi.fn(),
    onOpenPromptLibrary: vi.fn(),
    onRewritePrompt: vi.fn(),
    hasNodes: true,
    focusSignal: 0,
    ...overrides,
  }

  act(() => {
    root!.render(<CanvasComposer {...props} />)
  })
  return props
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

describe('CanvasComposer inspectedGeneration panel', () => {
  it('shows 生成提示词 with metadata and triggers copy and fill callbacks', () => {
    const props = renderComposer({
      inspectedGeneration: {
        prompt: '银色头戴式耳机商业摄影，柔和冷灰缎面反光',
        inherited: false,
        model: 'gpt-image-2',
        size: '1024x1536',
        quality: 'high',
      },
      onCopyInspectedPrompt: vi.fn(),
      onUseInspectedPrompt: vi.fn(),
    })

    const region = container!.querySelector('[role="region"][aria-label="图片生成提示词"]')
    expect(region).not.toBeNull()
    expect(region!.textContent).toContain('生成提示词')
    expect(region!.textContent).toContain('gpt-image-2 · 1024x1536 · high')
    expect(region!.textContent).toContain('银色头戴式耳机商业摄影，柔和冷灰缎面反光')

    const copyBtn = Array.from(region!.querySelectorAll('button')).find((b) => b.textContent === '复制')!
    const fillBtn = Array.from(region!.querySelectorAll('button')).find((b) => b.textContent === '填入输入框')!
    act(() => {
      copyBtn.click()
      fillBtn.click()
    })

    expect(props.onCopyInspectedPrompt).toHaveBeenCalledWith('银色头戴式耳机商业摄影，柔和冷灰缎面反光')
    expect(props.onUseInspectedPrompt).toHaveBeenCalledWith('银色头戴式耳机商业摄影，柔和冷灰缎面反光')
  })

  it('shows 原图生成提示词 for inherited child nodes and toggles long prompt expansion', () => {
    const longPrompt = '商业产品精修摄影 '.repeat(25)
    renderComposer({
      inspectedGeneration: {
        prompt: longPrompt,
        inherited: true,
      },
    })

    const region = container!.querySelector('[role="region"][aria-label="图片生成提示词"]')!
    expect(region.textContent).toContain('原图生成提示词')
    const expandBtn = Array.from(region.querySelectorAll('button')).find((b) => b.textContent === '展开')!
    expect(expandBtn).toBeDefined()

    const body = region.querySelector('.canvas-composer-origin-body')!
    expect(body.className).not.toContain('is-expanded')

    act(() => {
      expandBtn.click()
    })
    expect(body.className).toContain('is-expanded')
    expect(expandBtn.textContent).toBe('收起')
  })

  it('labels asset prompts as 资产提示词 and omits the per-thumbnail role dropdown', () => {
    renderComposer({
      selectedImages: [
        {
          index: 0,
          assetId: 'asset-img-1',
          imageId: 'asset-img-1',
          node: {
            id: 'n-asset',
            type: 'image',
            imageId: 'asset-img-1',
            assetRole: 'model',
            label: '蓝眸布偶猫',
            prompt: '蓝眼布偶猫，奶油白毛发',
            position: { x: 0, y: 0 },
            width: 240,
            height: 240,
            zIndex: 1,
          },
        },
      ],
      inspectedGeneration: {
        prompt: '蓝眼布偶猫，奶油白毛发',
        inherited: false,
        kind: 'asset',
      },
    })

    const region = container!.querySelector('[role="region"][aria-label="图片生成提示词"]')!
    expect(region.textContent).toContain('资产提示词')
    expect(container!.querySelector('.canvas-composer-role-select')).toBeNull()
  })

  it('hides the redundant origin header bar when inspecting a generated node while keeping extra refs and 重新生成', () => {
    const onRemoveExtra = vi.fn()
    renderComposer({
      prompt: '一只猫穿着浅蓝色胸背带',
      isInspectingGenerated: true,
      extraOriginRefImageIds: ['extra-ref-1'],
      onRemoveExtraRefImageId: onRemoveExtra,
      inspectedGeneration: {
        prompt: '一只猫穿着浅蓝色胸背带',
        inherited: false,
        kind: 'generated',
        model: 'gpt-image-2',
        size: '1536x1024',
      },
    })

    expect(container!.querySelector('.canvas-composer-origin-prompt')).toBeNull()
    expect(container!.querySelector('[role="region"][aria-label="生成记录"]')).toBeNull()
    expect(container!.querySelector('.canvas-composer-origin-body')).toBeNull()
    expect(container!.querySelector('.canvas-composer-submit')!.textContent).toContain('重新生成')

    const removeExtraBtn = container!.querySelector('button[aria-label="移出 图1"]') as HTMLButtonElement
    expect(removeExtraBtn).not.toBeNull()
    act(() => {
      removeExtraBtn.click()
    })
    expect(onRemoveExtra).toHaveBeenCalledWith('extra-ref-1')
  })
})
