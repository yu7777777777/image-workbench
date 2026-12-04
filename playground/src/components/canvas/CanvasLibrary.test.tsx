// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type CanvasNode, type TaskRecord } from '../../types'
import { useStore } from '../../store'
import {
  CANVAS_LIBRARY_DRAG_MIME,
  parseCanvasLibraryDragPayload,
} from '../../lib/canvasInteraction'
import { CanvasLibrary } from './CanvasLibrary'

let container: HTMLDivElement | null = null
let root: Root | null = null

const sampleTask: TaskRecord = {
  id: 'task-1',
  prompt: '银色头戴耳机产品图',
  params: { ...DEFAULT_PARAMS },
  inputImageIds: [],
  outputImages: ['img-hist-1'],
  status: 'done',
  error: null,
  createdAt: 1,
  finishedAt: 1,
  elapsed: 1000,
}

const sampleNodes: CanvasNode[] = [
  {
    id: 'node-gen',
    type: 'task',
    taskId: 'task-1',
    outputIndex: 0,
    label: '银色耳机主图',
    position: { x: 0, y: 0 },
    width: 240,
    height: 240,
    zIndex: 1,
  },
  {
    id: 'node-upload',
    type: 'image',
    imageId: 'img-up-1',
    label: '模特参考.png',
    position: { x: 300, y: 0 },
    width: 240,
    height: 240,
    zIndex: 2,
  },
  {
    id: 'node-asset',
    type: 'image',
    imageId: 'img-asset-1',
    assetRole: 'style',
    label: '胶片暖调',
    position: { x: 600, y: 0 },
    width: 240,
    height: 240,
    zIndex: 3,
  },
  {
    id: 'node-text',
    type: 'text',
    label: '提示词便签',
    prompt: '忽略纯文本便签',
    position: { x: 0, y: 300 },
    width: 200,
    height: 140,
    zIndex: 4,
  },
]

function renderLibrary(overrides: Partial<Parameters<typeof CanvasLibrary>[0]> = {}) {
  useStore.setState({ tasks: [sampleTask] })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const props: Parameters<typeof CanvasLibrary>[0] = {
    onAdd: vi.fn(),
    onAddCreativeAsset: vi.fn(),
    onClose: vi.fn(),
    canvasNodes: sampleNodes,
    selectedNodeIds: ['node-gen'],
    activeRefNodeIds: ['node-asset'],
    onFocusNode: vi.fn(),
    onToggleNodeRef: vi.fn(),
    onDownloadNode: vi.fn(),
    onRemoveNode: vi.fn(),
    ...overrides,
  }
  act(() => {
    root!.render(<CanvasLibrary {...props} />)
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
  useStore.setState({ tasks: [] })
})

describe('CanvasLibrary', () => {
  it('shows 画布资产 tab by default with current canvas image count, filters, and node actions', () => {
    const props = renderLibrary()
    expect(container!.textContent).toContain('资产管理')
    expect(container!.textContent).toContain('画布资产 (3)')
    expect(container!.textContent).toContain('银色耳机主图')
    expect(container!.textContent).toContain('模特参考.png')
    expect(container!.textContent).toContain('胶片暖调')
    expect(container!.textContent).not.toContain('提示词便签')

    // Source filter: AI生成
    const aiBtn = Array.from(container!.querySelectorAll('button')).find((b) => b.textContent === 'AI生成')!
    act(() => { aiBtn.click() })
    expect(container!.textContent).toContain('银色耳机主图')
    expect(container!.textContent).not.toContain('模特参考.png')

    // Click card to focus
    const focusBtn = container!.querySelector('button[aria-label="定位 银色耳机主图"]') as HTMLButtonElement
    act(() => { focusBtn.click() })
    expect(props.onFocusNode).toHaveBeenCalledWith('node-gen')

    // Drag card out from 画布资产 to canvas
    const dataMap = new Map<string, string>()
    const dataTransfer = {
      effectAllowed: 'none',
      setData: (type: string, value: string) => {
        dataMap.set(type, value)
      },
    }
    act(() => {
      const event = new Event('dragstart', { bubbles: true })
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
      focusBtn.dispatchEvent(event)
    })
    expect(parseCanvasLibraryDragPayload(dataMap.get(CANVAS_LIBRARY_DRAG_MIME) || '')).toEqual({
      kind: 'canvas-node',
      nodeId: 'node-gen',
    })

    // Toggle ref, download, remove
    const refBtn = container!.querySelector('button[aria-label="设为参考 银色耳机主图"]') as HTMLButtonElement
    const dlBtn = container!.querySelector('button[aria-label="下载 银色耳机主图"]') as HTMLButtonElement
    const rmBtn = container!.querySelector('button[aria-label="移除 银色耳机主图"]') as HTMLButtonElement
    act(() => {
      refBtn.click()
      dlBtn.click()
      rmBtn.click()
    })
    expect(props.onToggleNodeRef).toHaveBeenCalledWith('node-gen')
    expect(props.onDownloadNode).toHaveBeenCalledWith('node-gen')
    expect(props.onRemoveNode).toHaveBeenCalledWith('node-gen')
  })

  it('supports switching to 画廊历史 tab and dragging an item to canvas', () => {
    renderLibrary({ canvasNodes: [] })
    const histTab = Array.from(container!.querySelectorAll('[role="tab"]')).find((b) => b.textContent === '画廊历史') as HTMLButtonElement
    act(() => { histTab.click() })

    const draggableCard = container!.querySelector('.canvas-library-image[draggable="true"]') as HTMLButtonElement
    expect(draggableCard).not.toBeNull()

    const dataMap = new Map<string, string>()
    const dataTransfer = {
      effectAllowed: 'none',
      setData: (type: string, value: string) => {
        dataMap.set(type, value)
      },
    }
    act(() => {
      const event = new Event('dragstart', { bubbles: true })
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
      draggableCard.dispatchEvent(event)
    })

    const raw = dataMap.get(CANVAS_LIBRARY_DRAG_MIME) || ''
    expect(parseCanvasLibraryDragPayload(raw)).toEqual({
      kind: 'history',
      taskId: 'task-1',
      imageId: 'img-hist-1',
      outputIndex: 0,
    })
  })
})
