import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { isPoolBuild } from '../../lib/accountPool'
import { getAgentTextApiProfile } from '../../lib/apiProfiles'
import { ASSET_CATEGORY_OPTIONS, appendCreativeText, type AssetCategory } from '../../lib/creativeLibrary'
import { getImage } from '../../lib/db'
import { ensureImageCached, getCachedImage } from '../../lib/imageCache'
import {
  parseStructuredReverseToAssetDrafts,
  REVERSE_PROMPT_MODE_OPTIONS,
  reversePromptFromImage,
  type AssetDraftMap,
  type ReversePromptMode,
} from '../../lib/imageReversePrompt'
import { useStore } from '../../store'
import SaveCreativePromptModal, { type SaveCreativeKind } from '../SaveCreativePromptModal'

export interface InputImageItem {
  id: string
  dataUrl: string
}

export default function InputImageReverseBar({ inputImages }: { inputImages: InputImageItem[] }) {
  const settings = useStore((s) => s.settings)
  const prompt = useStore((s) => s.prompt)
  const showToast = useStore((s) => s.showToast)
  const setPrompt = useStore((s) => s.setPrompt)

  const [activeIndex, setActiveIndex] = useState(0)
  const [reverseMode, setReverseMode] = useState<ReversePromptMode>('full')
  const [reversing, setReversing] = useState(false)
  const [saveModalConfig, setSaveModalConfig] = useState<{
    kind: SaveCreativeKind
    prompt: string
    assetCategories?: AssetCategory[]
    assetDrafts?: AssetDraftMap
  } | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => {
    abortRef.current?.abort()
  }, [])

  const safeIndex = inputImages.length > 0 ? Math.min(activeIndex, inputImages.length - 1) : 0
  const activeImage = inputImages[safeIndex] ?? null

  const imageSrcs = useMemo(() => {
    const map: Record<string, string> = {}
    for (const img of inputImages) {
      if (img.dataUrl) map[img.id] = img.dataUrl
    }
    return map
  }, [inputImages])

  if (!activeImage) return null

  const resolveImageDataUrl = async (img: InputImageItem): Promise<string> => {
    if (img.dataUrl) return img.dataUrl
    const cached = getCachedImage(img.id) || (await ensureImageCached(img.id))
    if (cached) return cached
    const stored = await getImage(img.id)
    if (stored?.dataUrl) return stored.dataUrl
    throw new Error('读取参考图数据失败，请重试')
  }

  const handleReverse = async () => {
    if (reversing) return
    const profile = getAgentTextApiProfile(settings)
    if (!profile) {
      showToast('当前未配置可用的视觉文本模型，请先在设置中配置 Agent 对话模型', 'error')
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setReversing(true)
    try {
      const dataUrl = await resolveImageDataUrl(activeImage)
      const reversed = await reversePromptFromImage({
        settings,
        profile,
        dataUrl,
        mode: reverseMode,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      const latestPrompt = useStore.getState().prompt
      setPrompt(appendCreativeText(latestPrompt, reversed))
      showToast('已将反推提示词填入输入框', 'success')
    } catch (err) {
      if (!controller.signal.aborted) {
        showToast(err instanceof Error ? err.message : 'AI 反推提示词失败', 'error')
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      setReversing(false)
    }
  }

  const handleOpenSaveModal = () => {
    const parsedDrafts = parseStructuredReverseToAssetDrafts(prompt)
    const matchedCategories = ASSET_CATEGORY_OPTIONS
      .map((opt) => opt.value)
      .filter((cat) => Boolean(parsedDrafts[cat]?.content))
    if (matchedCategories.length >= 2) {
      setSaveModalConfig({
        kind: 'asset',
        prompt,
        assetCategories: matchedCategories,
        assetDrafts: parsedDrafts,
      })
      return
    }
    if (reverseMode === 'style') {
      setSaveModalConfig({
        kind: 'asset',
        prompt,
        assetCategories: ['style'],
        assetDrafts: { style: { title: '', content: prompt } },
      })
      return
    }
    setSaveModalConfig({
      kind: 'asset',
      prompt,
    })
  }

  return (
    <>
      <div
        className="mb-2.5 flex flex-wrap items-center gap-1.5 rounded-xl border border-gray-200/80 bg-gray-50/80 px-2.5 py-1.5 dark:border-white/[0.08] dark:bg-white/[0.03]"
        data-no-drag-select
      >
        {inputImages.length > 1 && (
          <div className="inline-flex items-center gap-0.5 rounded-lg bg-white/90 p-0.5 dark:bg-white/[0.06]" role="group" aria-label="选择反推参考图">
            {inputImages.map((img, idx) => (
              <button
                key={img.id}
                type="button"
                disabled={reversing}
                aria-pressed={idx === safeIndex}
                onClick={() => setActiveIndex(idx)}
                className={`rounded-md px-1.5 py-0.5 text-[11px] transition ${
                  idx === safeIndex
                    ? 'bg-blue-50 font-medium text-blue-600 dark:bg-blue-500/20 dark:text-blue-300'
                    : 'text-gray-500 hover:text-gray-800 dark:text-gray-400'
                }`}
              >
                图 {idx + 1}
              </button>
            ))}
          </div>
        )}

        <div className="inline-flex rounded-lg bg-white/90 p-0.5 dark:bg-white/[0.06]" role="group" aria-label="参考图反推模式">
          {REVERSE_PROMPT_MODE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              disabled={reversing}
              onClick={() => setReverseMode(opt.value)}
              title={opt.description}
              className={`rounded-md px-1.5 py-0.5 text-[11px] transition ${
                reverseMode === opt.value
                  ? 'bg-gray-900 font-medium text-white dark:bg-white dark:text-gray-900'
                  : 'text-gray-500 hover:text-gray-800 dark:text-gray-400'
              }`}
            >
              {opt.label === '拆解主体·场景' ? '拆解' : opt.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={reversing}
          onClick={() => void handleReverse()}
          className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-700 hover:bg-amber-100 disabled:opacity-50 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25 transition"
          title="用视觉模型反推当前选中参考图的提示词并填入输入框"
        >
          ✨ {reversing ? '反推中…' : '反推参考图'}
        </button>

        {reversing && (
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort()
              setReversing(false)
            }}
            className="rounded-lg px-2 py-1 text-[11px] text-gray-500 hover:bg-gray-200/70 dark:text-gray-400 dark:hover:bg-white/[0.08] transition"
          >
            取消
          </button>
        )}

        {isPoolBuild && (
          <button
            type="button"
            disabled={reversing}
            onClick={handleOpenSaveModal}
            className="ml-auto inline-flex items-center rounded-lg bg-sky-50 px-2.5 py-1 text-[11px] font-medium text-sky-600 hover:bg-sky-100 disabled:opacity-50 dark:bg-sky-500/15 dark:text-sky-300 dark:hover:bg-sky-500/25 transition"
            title="将外部导入参考图拆存为视觉资产或存为生图提示词"
          >
            存入广场
          </button>
        )}
      </div>

      {saveModalConfig && createPortal(
        <SaveCreativePromptModal
          initialPrompt={saveModalConfig.prompt}
          initialKind={saveModalConfig.kind}
          initialAssetCategories={saveModalConfig.assetCategories}
          initialAssetDrafts={saveModalConfig.assetDrafts}
          outputImageIds={inputImages.map((item) => item.id)}
          currentOutputImageId={activeImage.id}
          imageSrcs={imageSrcs}
          onClose={() => setSaveModalConfig(null)}
          onSaved={({ kind, items, favoriteWarning }) => {
            setSaveModalConfig(null)
            const savedCount = items?.length || 1
            const targetLabel = kind === 'asset'
              ? (savedCount > 1 ? `${savedCount} 项「视觉资产」` : '「视觉资产」')
              : '「生图提示词」'
            showToast(
              favoriteWarning ? `已存入${targetLabel}，但自动收藏失败` : `已存入${targetLabel}`,
              favoriteWarning ? 'info' : 'success',
            )
          }}
        />,
        document.body,
      )}
    </>
  )
}
