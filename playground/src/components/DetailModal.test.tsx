// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type TaskRecord } from '../types'
import DetailModal from './DetailModal'

const state = vi.hoisted(() => ({
  tasks: [] as TaskRecord[],
  detailTaskId: 'portrait-task',
  settings: { codexCli: false },
  dismissedCodexCliPrompts: [] as string[],
  streamPreviews: {} as Record<string, string>,
  streamPreviewSlots: {},
  setDetailTaskId: vi.fn(),
  setLightboxImageId: vi.fn(),
  setConfirmDialog: vi.fn(),
  showToast: vi.fn(),
  openFavoritePicker: vi.fn(),
  sendImageToCanvas: vi.fn(),
  setPrompt: vi.fn(),
}))

const poolState = vi.hoisted(() => ({ isPoolBuild: false }))
const reverseMock = vi.hoisted(() => ({
  reversePromptFromImage: vi.fn().mockResolvedValue('反推：奶油色蓝眼布偶猫，日系暖光客厅'),
  getAgentTextApiProfile: vi.fn().mockReturnValue({ id: 'shared-text', model: 'gpt-4o' }),
}))

vi.mock('../lib/accountPool', () => ({
  POOL_KEY: 'chatgpt2api-session',
  get isPoolBuild() {
    return poolState.isPoolBuild
  },
}))
vi.mock('../lib/imageReversePrompt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/imageReversePrompt')>()
  return {
    ...actual,
    reversePromptFromImage: reverseMock.reversePromptFromImage,
  }
})
vi.mock('../lib/apiProfiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/apiProfiles')>()
  return {
    ...actual,
    getAgentTextApiProfile: reverseMock.getAgentTextApiProfile,
  }
})

vi.mock('../store', () => ({
  useStore: (selector: (value: typeof state) => unknown) => selector(state),
  getCodexCliPromptKey: () => 'test',
  reuseConfig: vi.fn(),
  editOutputs: vi.fn(),
  removeTask: vi.fn(),
  removeTaskOutput: vi.fn(),
  showCodexCliPrompt: vi.fn(),
  retryTask: vi.fn(),
  submitTask: vi.fn(),
}))
vi.mock('./GalleryAnnotatorHost', () => ({ openGalleryAnnotator: vi.fn() }))
vi.mock('../lib/imageCache', () => ({
  getCachedImage: (id: string) => `blob:test-${id}`,
  ensureImageCached: vi.fn(),
  ensureImageDimensionsCached: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../lib/downloadImages', () => ({
  downloadImageIds: vi.fn().mockResolvedValue({ successCount: 1 }),
  downloadImageEntriesAsZip: vi.fn(),
  getImageZipEntries: vi.fn(),
}))

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  state.tasks = [{
    id: 'portrait-task',
    prompt: '竖幅图片提示词'.repeat(200),
    params: { ...DEFAULT_PARAMS, size: '1024x1536', n: 2 },
    inputImageIds: [],
    outputImages: ['portrait', 'landscape'],
    status: 'done',
    error: null,
    createdAt: 1,
    finishedAt: 2,
    elapsed: null,
  }]
  state.streamPreviews = {}
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  // React 的 act 环境标记只影响测试，不修改应用代码。
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(async () => {
  poolState.isPoolBuild = false
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

it('为桌面提供视口尺寸、全高图片区及独立滚动的参数栏，并约束移动端', async () => {
  await act(async () => root.render(<DetailModal />))
  const overlay = container.firstElementChild!
  const modal = overlay.children[1]
  const [header, preview, details] = Array.from(modal.children)
  expect(modal.classList.contains('w-[94vw]')).toBe(true)
  expect(modal.classList.contains('max-w-full')).toBe(true)
  expect(modal.classList.contains('h-[min(94dvh,calc(100dvh-2rem))]')).toBe(true)
  expect(modal.classList.contains('max-w-4xl')).toBe(false)
  expect(modal.classList.contains('overflow-hidden')).toBe(true)
  expect(modal.classList.contains('flex-col')).toBe(true)
  expect(modal.classList.contains('md:flex-row')).toBe(true)
  expect(header.classList.contains('shrink-0')).toBe(true)
  expect(preview.classList.contains('md:h-full')).toBe(true)
  expect(preview.classList.contains('md:flex-1')).toBe(true)
  expect(preview.classList.contains('min-w-0')).toBe(true)
  expect(preview.classList.contains('h-[min(40dvh,20rem)]')).toBe(true)
  for (const name of ['md:w-96', 'xl:w-[28rem]', 'min-h-0', 'flex-1', 'md:flex-none', 'overflow-y-auto', 'overscroll-contain']) {
    expect(details.classList.contains(name)).toBe(true)
  }
  const actions = details.lastElementChild!
  expect(actions.classList.contains('sm:flex-wrap')).toBe(true)
  expect(actions.classList.contains('shrink-0')).toBe(true)
})

it('完成图与流式预览均在可用宽高内等比包含，不裁剪或拉伸', async () => {
  await act(async () => root.render(<DetailModal />))
  const output = container.querySelector<HTMLImageElement>('img[data-image-id="portrait"]')!
  for (const name of ['w-[calc(100%-2rem)]', 'h-[calc(100%-2rem)]', 'object-contain']) {
    expect(output.classList.contains(name)).toBe(true)
  }
  state.tasks = [{ ...state.tasks[0], status: 'running', outputImages: [] }]
  state.streamPreviews = { 'portrait-task': 'data:image/png;base64,preview' }
  await act(async () => root.render(<DetailModal />))
  const preview = container.querySelector<HTMLImageElement>('img')!
  expect(preview.getAttribute('src')).toBe('data:image/png;base64,preview')
  for (const name of ['w-[calc(100%-2rem)]', 'h-[calc(100%-2rem)]', 'object-contain']) {
    expect(preview.classList.contains(name)).toBe(true)
  }
})

it('保留图片切换、灯箱、下载、标注、编辑、复用及关闭交互', async () => {
  const store = await import('../store')
  const { openGalleryAnnotator } = await import('./GalleryAnnotatorHost')
  const { downloadImageIds } = await import('../lib/downloadImages')
  await act(async () => root.render(<DetailModal />))
  const click = async (selector: string) => {
    const button = container.querySelector<HTMLElement>(selector)!
    expect(button).not.toBeNull()
    await act(async () => button.click())
  }
  await click('button.right-2')
  expect(container.querySelector('img[data-image-id="landscape"]')).not.toBeNull()
  await click('button.left-2')
  await click('img[data-image-id="portrait"]')
  expect(state.setLightboxImageId).toHaveBeenCalledWith('portrait', ['portrait', 'landscape'])
  await click('[aria-label="下载图片"]')
  expect(downloadImageIds).toHaveBeenCalledWith(['portrait'], 'task-portrait-task')
  expect(state.setDetailTaskId).not.toHaveBeenCalled()
  const actions = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
  await act(async () => actions.find((button) => button.textContent?.includes('标注图片'))!.click())
  expect(openGalleryAnnotator).toHaveBeenCalledWith({ imageId: 'portrait', taskId: 'portrait-task' })
  await act(async () => actions.find((button) => button.textContent?.includes('编辑输出'))!.click())
  expect(store.editOutputs).toHaveBeenCalledWith(state.tasks[0])
  await act(async () => actions.find((button) => button.textContent?.includes('复用配置'))!.click())
  expect(store.reuseConfig).toHaveBeenCalledWith(state.tasks[0])
  for (const close of container.querySelectorAll<HTMLButtonElement>('[aria-label="关闭"]')) {
    await act(async () => close.click())
  }
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  await act(async () => (container.firstElementChild as HTMLElement).click())
  expect(state.setDetailTaskId).toHaveBeenLastCalledWith(null)
  expect(state.setDetailTaskId).toHaveBeenCalledTimes(6)
})

it('在账号池构建下显示「存入广场」并打开预填当前提示词与选中图片的弹窗，且支持 AI 反推一键存入资产', async () => {
  poolState.isPoolBuild = true
  state.tasks = [{
    ...state.tasks[0],
    prompt: '生成宠物模特场景图',
  }]
  await act(async () => root.render(<DetailModal />))
  const saveButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.includes('存入广场'))
  expect(saveButton).toBeTruthy()
  await act(async () => saveButton!.click())

  const dialog = container.querySelector('[role="dialog"][aria-labelledby="save-creative-prompt-title"]')
  expect(dialog).not.toBeNull()
  const textarea = dialog!.querySelector('textarea')!
  expect(textarea.value).toBe('生成宠物模特场景图')
  expect(dialog!.querySelector('button[aria-label="示例图 1"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(dialog!.querySelector('button[aria-label="示例图 2"]')?.getAttribute('aria-pressed')).toBe('false')

  // Escape 只关闭存入弹窗，不关闭详情弹窗
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(container.querySelector('[role="dialog"][aria-labelledby="save-creative-prompt-title"]')).toBeNull()
  expect(state.setDetailTaskId).not.toHaveBeenCalled()

  // 点击 AI 反推按钮后支持直接「存为资产」
  const reverseBtn = container.querySelector<HTMLButtonElement>('button[aria-label="AI 反推提示词"]')!
  await act(async () => reverseBtn.click())
  expect(reverseMock.reversePromptFromImage).toHaveBeenCalledWith(expect.objectContaining({
    mode: 'full',
    dataUrl: 'blob:test-portrait',
  }))
  expect(container.textContent).toContain('反推：奶油色蓝眼布偶猫')
  const saveAssetBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    .find((b) => b.textContent === '存为资产')!
  await act(async () => saveAssetBtn.click())
  const assetDialog = container.querySelector('[role="dialog"][aria-labelledby="save-creative-prompt-title"]')!
  expect(assetDialog.querySelector('h3')?.textContent).toBe('存入视觉资产')
  expect(assetDialog.querySelector('textarea')?.value).toBe('反推：奶油色蓝眼布偶猫，日系暖光客厅')
})

it('详情页点击「拆解」反推后可直接「拆存为 3 项资产」并免重跑预填 3 类草稿', async () => {
  poolState.isPoolBuild = true
  reverseMock.reversePromptFromImage.mockResolvedValueOnce(
    '【主体特征】蓝眼奶油色长毛布偶猫\n【场景环境】日系原木客厅\n【色调与光影】暖阳柔和窗光',
  )
  await act(async () => root.render(<DetailModal />))

  const reverseBtn = container.querySelector<HTMLButtonElement>('button[aria-label="AI 反推提示词"]')!
  await act(async () => reverseBtn.click())

  const splitSaveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    .find((b) => b.textContent === '拆存为 3 项资产')!
  expect(splitSaveBtn).toBeTruthy()
  await act(async () => splitSaveBtn.click())

  const assetDialog = container.querySelector('[role="dialog"][aria-labelledby="save-creative-prompt-title"]')!
  expect(assetDialog.textContent).toContain('已选 3 类资产')
  expect(assetDialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="角色·模特 特征描述"]')?.value).toBe('蓝眼奶油色长毛布偶猫')
  expect(assetDialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="场景·背景 特征描述"]')?.value).toBe('日系原木客厅')
  expect(assetDialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="风格·色调 特征描述"]')?.value).toBe('暖阳柔和窗光')
})
