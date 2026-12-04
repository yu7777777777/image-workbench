// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../../store'
import InputImageReverseBar from './inputImageReverseBar'

const mocks = vi.hoisted(() => ({
  reversePromptFromImage: vi.fn(),
  getAgentTextApiProfile: vi.fn(),
  fetchCreative: vi.fn().mockResolvedValue({ items: [] }),
}))

vi.mock('../../lib/accountPool', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/accountPool')>()),
  isPoolBuild: true,
}))

vi.mock('../../lib/apiProfiles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/apiProfiles')>()),
  getAgentTextApiProfile: mocks.getAgentTextApiProfile,
}))

vi.mock('../../lib/imageReversePrompt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/imageReversePrompt')>()),
  reversePromptFromImage: mocks.reversePromptFromImage,
}))

vi.mock('../../lib/creativeLibrary', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/creativeLibrary')>()),
  fetchCreative: mocks.fetchCreative,
}))

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  mocks.getAgentTextApiProfile.mockReturnValue({ id: 'shared-text', model: 'gpt-4o' })
  mocks.reversePromptFromImage.mockResolvedValue('外拍阳光草坪中的橘白猫咪，浅景深胶片风')
  useStore.setState({
    ...useStore.getInitialState(),
    prompt: '',
    inputImages: [{ id: 'ext-1', dataUrl: 'data:image/png;base64,EXT1' }],
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe('InputImageReverseBar', () => {
  it('reverses an imported reference image and writes result into the prompt input', async () => {
    const showToast = vi.fn()
    useStore.setState({ showToast })

    await act(async () => {
      root.render(
        <InputImageReverseBar
          inputImages={[
            { id: 'ext-1', dataUrl: 'data:image/png;base64,EXT1' },
            { id: 'ext-2', dataUrl: 'data:image/png;base64,EXT2' },
          ]}
        />,
      )
    })

    const img2Btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '图 2')!
    await act(async () => img2Btn.click())

    const reverseBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('反推参考图'))!
    await act(async () => reverseBtn.click())

    expect(mocks.reversePromptFromImage).toHaveBeenCalledWith(expect.objectContaining({
      dataUrl: 'data:image/png;base64,EXT2',
      mode: 'full',
    }))
    expect(useStore.getState().prompt).toBe('外拍阳光草坪中的橘白猫咪，浅景深胶片风')
    expect(showToast).toHaveBeenCalledWith('已将反推提示词填入输入框', 'success')
  })

  it('opens SaveCreativePromptModal prefilled with 3 asset drafts when prompt has structured split sections', async () => {
    useStore.setState({
      prompt: '【主体特征】外拍橘白长毛猫\n【场景环境】阳光草坪公园\n【色调与光影】暖阳清新通透感',
    })

    await act(async () => {
      root.render(<InputImageReverseBar inputImages={[{ id: 'ext-1', dataUrl: 'data:image/png;base64,EXT1' }]} />)
    })

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '存入广场')!
    await act(async () => saveBtn.click())

    const dialog = document.body.querySelector('[role="dialog"][aria-labelledby="save-creative-prompt-title"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('已选 3 类资产')
    expect(dialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="角色·模特 特征描述"]')?.value).toBe('外拍橘白长毛猫')
    expect(dialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="场景·背景 特征描述"]')?.value).toBe('阳光草坪公园')
    expect(dialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="风格·色调 特征描述"]')?.value).toBe('暖阳清新通透感')
  })

  it('defaults to 风格·色调 when opening 存入广场 after reversing in style mode', async () => {
    useStore.setState({
      prompt: '梦幻唯美的高饱和柔光美学，蜜桃粉与冰川蓝渐变融合',
    })

    await act(async () => {
      root.render(<InputImageReverseBar inputImages={[{ id: 'ext-1', dataUrl: 'data:image/png;base64,EXT1' }]} />)
    })

    const styleModeBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '仅风格色调')!
    await act(async () => styleModeBtn.click())

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '存入广场')!
    await act(async () => saveBtn.click())

    const dialog = document.body.querySelector('[role="dialog"][aria-labelledby="save-creative-prompt-title"]')!
    const modelCatBtn = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === '角色·模特')!
    const styleCatBtn = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === '风格·色调')!
    expect(modelCatBtn.getAttribute('aria-pressed')).toBe('false')
    expect(styleCatBtn.getAttribute('aria-pressed')).toBe('true')
    expect(dialog.querySelector('textarea')?.value).toBe('梦幻唯美的高饱和柔光美学，蜜桃粉与冰川蓝渐变融合')
  })
})
