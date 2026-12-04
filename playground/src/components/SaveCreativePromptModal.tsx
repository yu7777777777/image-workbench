import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useCloseOnEscape } from '../hooks/useCloseOnEscape'
import { useStore } from '../store'
import { getAgentTextApiProfile } from '../lib/apiProfiles'
import { getImage } from '../lib/db'
import { ensureImageCached, getCachedImage } from '../lib/imageCache'
import {
  ASSET_CATEGORY_OPTIONS,
  createCreativeItem,
  extractSuggestedCreativeTags,
  fetchCreative,
  getAssetCategoryLabel,
  MAX_CREATIVE_CONTENT_LENGTH,
  MAX_CREATIVE_EXAMPLES,
  MAX_CREATIVE_TAG_LENGTH,
  MAX_CREATIVE_TAGS,
  MAX_CREATIVE_TITLE_LENGTH,
  parseCreativeTagDraft,
  prepareCreativeImageUploadData,
  setCreativeFavorite,
  type AssetCategory,
  type CreativeItem,
} from '../lib/creativeLibrary'
import {
  REVERSE_PROMPT_MODE_OPTIONS,
  reverseAssetsFromImage,
  reversePromptFromImage,
  type AssetDraftEntry,
  type AssetDraftMap,
  type ReversePromptMode,
} from '../lib/imageReversePrompt'
import { CloseIcon } from './icons'

export type SaveCreativeKind = 'prompt' | 'asset'

export interface SaveCreativePromptModalProps {
  initialPrompt: string
  initialKind?: SaveCreativeKind
  initialAssetCategory?: AssetCategory
  initialAssetCategories?: AssetCategory[]
  initialAssetDrafts?: AssetDraftMap
  outputImageIds: string[]
  currentOutputImageId: string
  imageSrcs: Record<string, string>
  modalRef?: React.RefObject<HTMLDivElement | null>
  onClose: () => void
  onSaved: (result: { item: CreativeItem; items?: CreativeItem[]; kind: SaveCreativeKind; favoriteWarning?: boolean }) => void
}

const ASSET_TITLE_PLACEHOLDER: Record<AssetCategory, string> = {
  model: '例如：蓝眼布偶猫 / 模特小夏',
  scene: '例如：日系原木风客厅',
  product: '例如：奶油风陶瓷杯',
  style: '例如：暖阳奶油胶片色调',
}

function normalizeOrderedAssetCategories(
  categories: ReadonlyArray<AssetCategory> | undefined,
  fallback: AssetCategory,
): AssetCategory[] {
  const source = categories && categories.length > 0 ? categories : [fallback]
  const wanted = new Set(source)
  const ordered = ASSET_CATEGORY_OPTIONS.map((opt) => opt.value).filter((cat) => wanted.has(cat))
  return ordered.length > 0 ? ordered : [fallback]
}

function createInitialAssetDrafts(
  categories: ReadonlyArray<AssetCategory>,
  initialPrompt: string,
  initialKind: SaveCreativeKind,
  initialAssetDrafts?: AssetDraftMap,
): Record<AssetCategory, AssetDraftEntry> {
  const base: Record<AssetCategory, AssetDraftEntry> = {
    model: { title: '', content: '' },
    scene: { title: '', content: '' },
    product: { title: '', content: '' },
    style: { title: '', content: '' },
  }
  if (initialAssetDrafts) {
    for (const option of ASSET_CATEGORY_OPTIONS) {
      const entry = initialAssetDrafts[option.value]
      if (entry) {
        base[option.value] = {
          title: entry.title || '',
          content: entry.content || '',
        }
      }
    }
  }
  const firstCat = categories[0] ?? 'model'
  if (initialKind === 'asset' && initialPrompt.trim() && !base[firstCat].content.trim()) {
    base[firstCat] = {
      ...base[firstCat],
      content: initialPrompt.slice(0, MAX_CREATIVE_CONTENT_LENGTH),
    }
  }
  return base
}

export default function SaveCreativePromptModal({
  initialPrompt,
  initialKind = 'prompt',
  initialAssetCategory = 'model',
  initialAssetCategories,
  initialAssetDrafts,
  outputImageIds,
  currentOutputImageId,
  imageSrcs,
  modalRef,
  onClose,
  onSaved,
}: SaveCreativePromptModalProps) {
  const settings = useStore((s) => s.settings)
  const titleInputId = useId()
  const contentInputId = useId()
  const tagInputId = useId()

  const initialOrderedCategories = useMemo(
    () => normalizeOrderedAssetCategories(initialAssetCategories, initialAssetCategory),
    [initialAssetCategories, initialAssetCategory],
  )

  const [kind, setKind] = useState<SaveCreativeKind>(initialKind)
  const [selectedAssetCategories, setSelectedAssetCategories] = useState<AssetCategory[]>(
    () => initialOrderedCategories,
  )
  const [promptTitle, setPromptTitle] = useState('')
  const [promptContent, setPromptContent] = useState(() => (initialKind === 'prompt' ? initialPrompt : ''))
  const [assetDrafts, setAssetDrafts] = useState<Record<AssetCategory, AssetDraftEntry>>(() =>
    createInitialAssetDrafts(initialOrderedCategories, initialPrompt, initialKind, initialAssetDrafts),
  )
  const [tags, setTags] = useState<string[]>([])
  const [tagDraft, setTagDraft] = useState('')
  const [suggestedTags, setSuggestedTags] = useState<string[]>([])
  const [alsoFavorite, setAlsoFavorite] = useState(true)
  const [selectedImageIds, setSelectedImageIds] = useState<string[]>(() => {
    if (currentOutputImageId && outputImageIds.includes(currentOutputImageId)) {
      return [currentOutputImageId]
    }
    return outputImageIds.slice(0, 1)
  })
  const [resolvedSrcs, setResolvedSrcs] = useState<Record<string, string>>({})
  const [reverseMode, setReverseMode] = useState<ReversePromptMode>('full')
  const [reversing, setReversing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [savingProgress, setSavingProgress] = useState<{ current: number; total: number } | null>(null)
  const [error, setError] = useState('')
  const backdropPointerDownRef = useRef(false)
  const reverseAbortRef = useRef<AbortController | null>(null)

  useCloseOnEscape(true, () => {
    if (!busy) {
      reverseAbortRef.current?.abort()
      onClose()
    }
  })

  useEffect(() => () => {
    reverseAbortRef.current?.abort()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void fetchCreative<{ items?: CreativeItem[] }>(`?kind=${kind}`, controller.signal)
      .then((data) => {
        if (controller.signal.aborted || !Array.isArray(data?.items)) return
        setSuggestedTags(extractSuggestedCreativeTags(data.items, 12))
      })
      .catch(() => {})
    return () => controller.abort()
  }, [kind])

  useEffect(() => {
    if (!outputImageIds.length) return
    let cancelled = false
    for (const id of outputImageIds) {
      if (imageSrcs[id] || resolvedSrcs[id]) continue
      const cached = getCachedImage(id)
      if (cached) {
        setResolvedSrcs((prev) => (prev[id] ? prev : { ...prev, [id]: cached }))
        continue
      }
      void ensureImageCached(id)
        .then((url) => {
          if (!cancelled && url) {
            setResolvedSrcs((prev) => (prev[id] ? prev : { ...prev, [id]: url }))
          }
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [imageSrcs, outputImageIds, resolvedSrcs])

  const previewSrcs = useMemo(
    () => ({ ...resolvedSrcs, ...imageSrcs }),
    [imageSrcs, resolvedSrcs],
  )

  const toggleImage = (id: string) => {
    if (busy || reversing) return
    setError('')
    setSelectedImageIds((prev) => {
      if (prev.includes(id)) {
        return prev.filter((item) => item !== id)
      }
      if (prev.length >= MAX_CREATIVE_EXAMPLES) {
        setError(`最多选择 ${MAX_CREATIVE_EXAMPLES} 张图片`)
        return prev
      }
      return [...prev, id]
    })
  }

  const commitTagDraft = (raw: string) => {
    if (!raw.trim()) {
      setTagDraft('')
      return
    }
    const result = parseCreativeTagDraft(tags, raw)
    if (result.error) {
      setError(result.error)
      return
    }
    setError('')
    setTags(result.tags)
    setTagDraft('')
  }

  const toggleSuggestedTag = (tag: string) => {
    if (busy) return
    const exists = tags.some((existing) => existing.toLocaleLowerCase() === tag.toLocaleLowerCase())
    if (exists) {
      setError('')
      setTags(tags.filter((existing) => existing.toLocaleLowerCase() !== tag.toLocaleLowerCase()))
      return
    }
    if (tags.length >= MAX_CREATIVE_TAGS) {
      setError(`每条最多添加 ${MAX_CREATIVE_TAGS} 个标签`)
      return
    }
    setError('')
    setTags([...tags, tag])
  }

  const resolveImageDataUrl = async (id: string): Promise<string> => {
    const known = previewSrcs[id] || getCachedImage(id)
    if (known) return known
    const loaded = await ensureImageCached(id)
    if (loaded) return loaded
    const stored = await getImage(id)
    if (stored?.dataUrl) return stored.dataUrl
    throw new Error('读取图片数据失败，请取消勾选或重试')
  }

  const isMultiAssetMode = kind === 'asset' && selectedAssetCategories.length > 1
  const singleAssetCategory = selectedAssetCategories[0] ?? 'model'
  const activeTitle = kind === 'prompt' ? promptTitle : assetDrafts[singleAssetCategory].title
  const activeContent = kind === 'prompt' ? promptContent : assetDrafts[singleAssetCategory].content

  const setActiveTitle = (nextTitle: string) => {
    if (kind === 'prompt') {
      setPromptTitle(nextTitle)
      return
    }
    setAssetDrafts((prev) => ({
      ...prev,
      [singleAssetCategory]: { ...prev[singleAssetCategory], title: nextTitle },
    }))
  }

  const setActiveContent = (nextContent: string) => {
    if (kind === 'prompt') {
      setPromptContent(nextContent)
      return
    }
    setAssetDrafts((prev) => ({
      ...prev,
      [singleAssetCategory]: { ...prev[singleAssetCategory], content: nextContent },
    }))
  }

  const updateAssetDraft = (category: AssetCategory, patch: Partial<AssetDraftEntry>) => {
    setAssetDrafts((prev) => ({
      ...prev,
      [category]: { ...prev[category], ...patch },
    }))
  }

  const toggleAssetCategory = (cat: AssetCategory) => {
    if (busy || reversing) return
    setError('')
    if (selectedAssetCategories.includes(cat)) {
      if (selectedAssetCategories.length <= 1) return
      const remaining = selectedAssetCategories.filter((item) => item !== cat)
      if (remaining.length === 1) {
        const targetCat = remaining[0]
        setAssetDrafts((drafts) => {
          const targetEmpty = !drafts[targetCat].title.trim() && !drafts[targetCat].content.trim()
          const sourceHasData = Boolean(drafts[cat].title.trim() || drafts[cat].content.trim())
          if (!targetEmpty || !sourceHasData) return drafts
          return {
            ...drafts,
            [targetCat]: { ...drafts[cat] },
            [cat]: { title: '', content: '' },
          }
        })
      }
      setSelectedAssetCategories(remaining)
      return
    }
    const next = new Set([...selectedAssetCategories, cat])
    setSelectedAssetCategories(
      ASSET_CATEGORY_OPTIONS.map((item) => item.value).filter((value) => next.has(value)),
    )
  }

  const handleSwitchKind = (nextKind: SaveCreativeKind) => {
    if (busy || reversing || nextKind === kind) return
    setError('')
    if (nextKind === 'asset' && selectedAssetCategories.length === 1) {
      const targetCat = selectedAssetCategories[0]
      if (promptContent.trim() || promptTitle.trim()) {
        setAssetDrafts((prev) => {
          const cur = prev[targetCat]
          if (cur.content.trim() || cur.title.trim()) return prev
          return {
            ...prev,
            [targetCat]: {
              title: promptTitle,
              content: promptContent.slice(0, MAX_CREATIVE_CONTENT_LENGTH),
            },
          }
        })
      }
    } else if (nextKind === 'prompt' && selectedAssetCategories.length === 1) {
      const source = assetDrafts[selectedAssetCategories[0]]
      if (!promptContent.trim() && source.content.trim()) {
        setPromptContent(source.content)
      }
      if (!promptTitle.trim() && source.title.trim()) {
        setPromptTitle(source.title)
      }
    }
    setKind(nextKind)
  }

  const handleReversePrompt = async () => {
    if (busy || reversing) return
    const targetImageId = selectedImageIds[0] || currentOutputImageId || outputImageIds[0]
    if (!targetImageId) {
      setError('请先选择至少一张图片再反推')
      return
    }
    const profile = getAgentTextApiProfile(settings)
    if (!profile) {
      setError('当前未配置可用的视觉文本模型，请先在设置中配置 Agent 对话模型')
      return
    }

    reverseAbortRef.current?.abort()
    const controller = new AbortController()
    reverseAbortRef.current = controller
    setError('')
    setReversing(true)
    try {
      const dataUrl = await resolveImageDataUrl(targetImageId)
      if (isMultiAssetMode) {
        const drafts = await reverseAssetsFromImage({
          settings,
          profile,
          dataUrl,
          categories: selectedAssetCategories,
          signal: controller.signal,
        })
        if (!controller.signal.aborted) {
          setAssetDrafts((prev) => {
            const next = { ...prev }
            for (const cat of selectedAssetCategories) {
              const incoming = drafts[cat]
              if (!incoming) continue
              next[cat] = {
                title: incoming.title || prev[cat].title,
                content: incoming.content || prev[cat].content,
              }
            }
            return next
          })
        }
        return
      }

      const reversed = await reversePromptFromImage({
        settings,
        profile,
        dataUrl,
        mode: reverseMode,
        assetCategory: kind === 'asset' ? singleAssetCategory : undefined,
        signal: controller.signal,
      })
      if (!controller.signal.aborted) {
        setActiveContent(reversed)
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'AI 反推提示词失败')
      }
    } finally {
      if (reverseAbortRef.current === controller) {
        reverseAbortRef.current = null
      }
      setReversing(false)
    }
  }

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || reversing) return

    if (kind === 'prompt' && !promptContent.trim()) {
      setError('请输入提示词内容')
      return
    }
    if (kind === 'asset' && selectedImageIds.length === 0) {
      const missingCategory = selectedAssetCategories.find((cat) => !assetDrafts[cat].content.trim())
      if (missingCategory) {
        setError(
          isMultiAssetMode
            ? `请为「${getAssetCategoryLabel(missingCategory)}」填写特征描述，或至少选择一张参考图`
            : '视觉资产至少需要选择一张参考图或填写特征描述',
        )
        return
      }
    }

    let finalTags = tags
    if (tagDraft.trim()) {
      const parsed = parseCreativeTagDraft(tags, tagDraft)
      if (parsed.error) {
        setError(parsed.error)
        return
      }
      finalTags = parsed.tags
      setTags(parsed.tags)
      setTagDraft('')
    }

    setError('')
    setBusy(true)
    setSavingProgress(null)
    try {
      const examples = await Promise.all(
        selectedImageIds.slice(0, MAX_CREATIVE_EXAMPLES).map(async (id) => {
          const dataUrl = await resolveImageDataUrl(id)
          const data = await prepareCreativeImageUploadData(dataUrl)
          return { data }
        }),
      )

      if (kind === 'prompt') {
        const savedItem = await createCreativeItem({
          kind: 'prompt',
          title: promptTitle.trim(),
          content: promptContent.trim(),
          tags: finalTags,
          examples,
        })

        let favoriteWarning = false
        if (alsoFavorite) {
          try {
            await setCreativeFavorite(savedItem.id, true)
            try {
              if (window.location.origin && window.location.origin !== 'null') {
                window.postMessage({ type: 'creative-favorites-sync' }, window.location.origin)
              }
            } catch {
              // 忽略跨上下文消息异常
            }
          } catch {
            favoriteWarning = true
          }
        }

        onSaved({ item: savedItem, items: [savedItem], kind: 'prompt', favoriteWarning })
        return
      }

      const targets = [...selectedAssetCategories]
      const savedItems: CreativeItem[] = []
      const succeededCategories: AssetCategory[] = []
      let favoriteWarning = false

      for (let i = 0; i < targets.length; i += 1) {
        const cat = targets[i]
        if (targets.length > 1) {
          setSavingProgress({ current: i + 1, total: targets.length })
        }
        const draft = assetDrafts[cat]
        try {
          const saved = await createCreativeItem({
            kind: 'asset',
            asset_category: cat,
            title: draft.title.trim(),
            content: draft.content.trim(),
            tags: finalTags,
            examples,
          })
          savedItems.push(saved)
          succeededCategories.push(cat)
          if (alsoFavorite) {
            try {
              await setCreativeFavorite(saved.id, true)
            } catch {
              favoriteWarning = true
            }
          }
        } catch (err) {
          if (succeededCategories.length > 0) {
            if (alsoFavorite) {
              try {
                if (window.location.origin && window.location.origin !== 'null') {
                  window.postMessage({ type: 'creative-favorites-sync' }, window.location.origin)
                }
              } catch {
                // 忽略跨上下文消息异常
              }
            }
            const succeededSet = new Set(succeededCategories)
            setSelectedAssetCategories((prev) => prev.filter((item) => !succeededSet.has(item)))
            const msg = err instanceof Error ? err.message : '保存失败'
            setError(`已成功存入 ${succeededCategories.length} 项，但保存「${getAssetCategoryLabel(cat)}」失败：${msg}`)
            return
          }
          throw err
        }
      }

      if (alsoFavorite && savedItems.length > 0) {
        try {
          if (window.location.origin && window.location.origin !== 'null') {
            window.postMessage({ type: 'creative-favorites-sync' }, window.location.origin)
          }
        } catch {
          // 忽略跨上下文消息异常
        }
      }

      onSaved({ item: savedItems[0], items: savedItems, kind: 'asset', favoriteWarning })
    } catch (err) {
      setError(err instanceof Error ? err.message : (kind === 'asset' ? '存入视觉资产失败' : '存入生图提示词失败'))
    } finally {
      setBusy(false)
      setSavingProgress(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm sm:p-6"
      onPointerDown={(e) => {
        backdropPointerDownRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        e.stopPropagation()
        if (!busy && backdropPointerDownRef.current && e.target === e.currentTarget) {
          reverseAbortRef.current?.abort()
          onClose()
        }
        backdropPointerDownRef.current = false
      }}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="save-creative-prompt-title"
        className={`flex w-full ${isMultiAssetMode ? 'max-w-xl' : 'max-w-lg'} max-h-[90dvh] flex-col overflow-hidden rounded-2xl bg-white shadow-xl dark:bg-[#1c1c1e] transition-[max-width] duration-150`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-gray-100 px-5 py-4 dark:border-white/[0.08] shrink-0">
          <div>
            <h3 id="save-creative-prompt-title" className="text-base font-semibold text-gray-900 dark:text-white">
              {kind === 'asset' ? '存入视觉资产' : '存入生图提示词'}
            </h3>
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              {kind === 'asset'
                ? '全站共享的参考图库，可在画廊参考图与无限画布中一键复用'
                : '保存到创意广场的「生图提示词」，随时可在画廊、Agent 与画布中复用'}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              reverseAbortRef.current?.abort()
              onClose()
            }}
            className="rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-500 disabled:opacity-40 dark:hover:bg-white/[0.08] dark:hover:text-gray-300 transition-colors"
            aria-label="关闭存入弹窗"
          >
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSave} className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 space-y-4">
          {/* 类型切换：生图提示词 / 视觉资产 */}
          <div role="tablist" aria-label="保存类型" className="grid grid-cols-2 gap-1 rounded-xl bg-gray-100 p-1 dark:bg-white/[0.06]">
            {([
              { value: 'prompt', label: '生图提示词' },
              { value: 'asset', label: '视觉资产（共享参考图）' },
            ] as const).map((tab) => {
              const active = kind === tab.value
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={busy || reversing}
                  onClick={() => handleSwitchKind(tab.value)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'bg-white text-gray-900 shadow-sm dark:bg-[#2c2c2e] dark:text-white'
                      : 'text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200'
                  }`}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>

          {kind === 'asset' && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <span className="text-xs font-medium text-gray-700 dark:text-gray-300">
                  资产分类
                </span>
                <span className="text-[11px] text-gray-400 dark:text-gray-500">
                  可多选，勾选多项可一次拆存为独立资产
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {ASSET_CATEGORY_OPTIONS.map((option) => {
                  const active = selectedAssetCategories.includes(option.value)
                  return (
                    <button
                      key={option.value}
                      type="button"
                      disabled={busy || reversing}
                      aria-pressed={active}
                      onClick={() => toggleAssetCategory(option.value)}
                      className={`inline-flex items-center justify-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                        active
                          ? 'border-blue-500 bg-blue-50 text-blue-600 dark:border-blue-400 dark:bg-blue-500/15 dark:text-blue-300'
                          : 'border-gray-200 bg-gray-50/70 text-gray-600 hover:bg-gray-100 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-gray-300 dark:hover:bg-white/[0.08]'
                      }`}
                    >
                      {active && (
                        <svg aria-hidden="true" className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none">
                          <path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                      {option.label}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {isMultiAssetMode ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-100 bg-blue-50/60 px-3 py-2 dark:border-blue-500/20 dark:bg-blue-500/10">
                <span className="text-xs text-blue-700 dark:text-blue-200">
                  已选 {selectedAssetCategories.length} 类资产（共用下方参考图，分别入库）
                </span>
                {selectedImageIds.length > 0 && (
                  <button
                    type="button"
                    disabled={busy || reversing}
                    onClick={() => void handleReversePrompt()}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-700 hover:bg-amber-100 disabled:opacity-50 dark:bg-amber-500/20 dark:text-amber-300 dark:hover:bg-amber-500/30 transition"
                    title="调用一次视觉模型，为所有已选分类分别提取名称与解耦特征描述"
                  >
                    ✨ {reversing ? '拆解中…' : 'AI 一键拆解'}
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                {selectedAssetCategories.map((cat) => {
                  const label = getAssetCategoryLabel(cat)
                  const draft = assetDrafts[cat]
                  return (
                    <div
                      key={cat}
                      data-asset-category={cat}
                      className="rounded-xl border border-gray-200/90 bg-gray-50/50 p-3 space-y-2 dark:border-white/[0.08] dark:bg-white/[0.03]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-600 dark:bg-blue-500/15 dark:text-blue-300">
                          {label}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-gray-400 dark:text-gray-500">
                            {draft.content.length} / {MAX_CREATIVE_CONTENT_LENGTH}
                          </span>
                          <button
                            type="button"
                            disabled={busy || reversing || selectedAssetCategories.length <= 1}
                            aria-label={`取消选择 ${label}`}
                            onClick={() => toggleAssetCategory(cat)}
                            className="rounded-full p-0.5 text-gray-400 hover:bg-gray-200/70 hover:text-gray-600 disabled:opacity-30 dark:hover:bg-white/[0.08] dark:hover:text-gray-200 transition"
                          >
                            <CloseIcon className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <input
                        type="text"
                        aria-label={`${label} 名称`}
                        value={draft.title}
                        maxLength={MAX_CREATIVE_TITLE_LENGTH}
                        disabled={busy}
                        onChange={(e) => updateAssetDraft(cat, { title: e.target.value })}
                        placeholder={`名称（可选），${ASSET_TITLE_PLACEHOLDER[cat]}`}
                        className="w-full rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs text-gray-900 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none dark:border-white/[0.08] dark:bg-white/[0.05] dark:text-white dark:placeholder:text-gray-500"
                      />
                      <textarea
                        rows={3}
                        aria-label={`${label} 特征描述`}
                        value={draft.content}
                        maxLength={MAX_CREATIVE_CONTENT_LENGTH}
                        disabled={busy || reversing}
                        onChange={(e) => {
                          updateAssetDraft(cat, { content: e.target.value })
                          if (error) setError('')
                        }}
                        placeholder="特征描述（可选），可留空只存参考图或点击上方「AI 一键拆解」"
                        className="w-full rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs leading-relaxed text-gray-900 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none dark:border-white/[0.08] dark:bg-white/[0.05] dark:text-white dark:placeholder:text-gray-500"
                      />
                    </div>
                  )
                })}
              </div>
            </div>
          ) : (
            <>
              <div>
                <label htmlFor={titleInputId} className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                  名称（可选）
                </label>
                <input
                  id={titleInputId}
                  type="text"
                  value={activeTitle}
                  maxLength={MAX_CREATIVE_TITLE_LENGTH}
                  disabled={busy}
                  onChange={(e) => setActiveTitle(e.target.value)}
                  placeholder={kind === 'asset' ? ASSET_TITLE_PLACEHOLDER[singleAssetCategory] : '留空将自动截取提示词前段'}
                  className="w-full rounded-xl border border-gray-200 bg-gray-50/70 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-white dark:placeholder:text-gray-500 dark:focus:bg-white/[0.06]"
                />
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label htmlFor={contentInputId} className="text-xs font-medium text-gray-700 dark:text-gray-300">
                    {kind === 'asset' ? '特征描述（可选）' : '提示词内容'}
                  </label>
                  <div className="flex items-center gap-1.5">
                    {selectedImageIds.length > 0 && (
                      <>
                        {kind === 'prompt' && (
                          <div className="inline-flex rounded-lg bg-gray-100 p-0.5 dark:bg-white/[0.06]" role="group" aria-label="反推模式">
                            {REVERSE_PROMPT_MODE_OPTIONS.map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                disabled={busy || reversing}
                                onClick={() => setReverseMode(opt.value)}
                                title={opt.description}
                                className={`rounded-md px-1.5 py-0.5 text-[11px] transition ${
                                  reverseMode === opt.value
                                    ? 'bg-white font-medium text-gray-900 shadow-xs dark:bg-[#2c2c2e] dark:text-white'
                                    : 'text-gray-500 hover:text-gray-800 dark:text-gray-400'
                                }`}
                              >
                                {opt.label === '拆解主体·场景' ? '拆解' : opt.label}
                              </button>
                            ))}
                          </div>
                        )}
                        <button
                          type="button"
                          disabled={busy || reversing}
                          onClick={() => void handleReversePrompt()}
                          className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-100 disabled:opacity-50 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25 transition"
                          title={kind === 'asset' ? '根据所选分类自动提取该资产的特征描述' : '使用视觉模型从选中图片反推提示词'}
                        >
                          ✨ {reversing ? '反推中…' : 'AI 反推'}
                        </button>
                      </>
                    )}
                    <span className="text-[11px] text-gray-400 dark:text-gray-500">
                      {activeContent.length} / {MAX_CREATIVE_CONTENT_LENGTH}
                    </span>
                  </div>
                </div>
                <textarea
                  id={contentInputId}
                  rows={5}
                  value={activeContent}
                  maxLength={MAX_CREATIVE_CONTENT_LENGTH}
                  disabled={busy || reversing}
                  onChange={(e) => {
                    setActiveContent(e.target.value)
                    if (error) setError('')
                  }}
                  placeholder={
                    kind === 'asset'
                      ? '可留空只存参考图，或点击「AI 反推」提取该分类特征描述'
                      : '输入要保存的生图提示词，或点击上方「AI 反推」从图片生成'
                  }
                  className="w-full rounded-xl border border-gray-200 bg-gray-50/70 px-3 py-2 text-sm leading-relaxed text-gray-900 placeholder:text-gray-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-white dark:placeholder:text-gray-500 dark:focus:bg-white/[0.06]"
                />
              </div>
            </>
          )}

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-medium text-gray-700 dark:text-gray-300">
                {kind === 'asset' ? `参考图（最多 ${MAX_CREATIVE_EXAMPLES} 张）` : `示例图（可选，最多 ${MAX_CREATIVE_EXAMPLES} 张）`}
              </span>
              {outputImageIds.length > 0 && (
                <span className="text-[11px] text-gray-400 dark:text-gray-500">
                  已选 {selectedImageIds.length} / {outputImageIds.length} 张（最多 {MAX_CREATIVE_EXAMPLES} 张）
                </span>
              )}
            </div>
            {outputImageIds.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {outputImageIds.map((id, idx) => {
                  const selectedIdx = selectedImageIds.indexOf(id)
                  const isSelected = selectedIdx !== -1
                  const src = previewSrcs[id] || ''
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={busy || reversing}
                      onClick={() => toggleImage(id)}
                      aria-pressed={isSelected}
                      aria-label={`示例图 ${idx + 1}`}
                      className={`relative w-16 h-16 rounded-xl overflow-hidden border transition ${
                        isSelected
                          ? 'border-blue-500 ring-2 ring-blue-500/80'
                          : 'border-gray-200 opacity-55 hover:opacity-85 dark:border-white/[0.1]'
                      }`}
                    >
                      {src ? (
                        <img src={src} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <span className="flex h-full w-full items-center justify-center bg-gray-100 text-[10px] text-gray-400 dark:bg-white/[0.05]">
                          加载中
                        </span>
                      )}
                      {isSelected && (
                        <span className="absolute left-1 top-1 rounded bg-blue-500/95 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white">
                          {selectedIdx === 0 ? '封面' : selectedIdx + 1}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            ) : (
              <p className="text-xs text-gray-400 dark:text-gray-500">
                当前任务暂无生成图，将仅保存文字内容
              </p>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor={tagInputId} className="text-xs font-medium text-gray-700 dark:text-gray-300">
                标签（可选）
              </label>
              <span className="text-[11px] text-gray-400 dark:text-gray-500">
                {tags.length} / {MAX_CREATIVE_TAGS}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-gray-200 bg-gray-50/70 px-2.5 py-1.5 focus-within:border-blue-500 focus-within:bg-white dark:border-white/[0.08] dark:bg-white/[0.04] dark:focus-within:bg-white/[0.06]">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-600 dark:bg-blue-500/15 dark:text-blue-300"
                >
                  #{tag}
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`移除标签 ${tag}`}
                    onClick={() => setTags(tags.filter((item) => item !== tag))}
                    className="rounded-full hover:bg-blue-100 dark:hover:bg-blue-500/30 p-0.5"
                  >
                    <CloseIcon className="w-3 h-3" />
                  </button>
                </span>
              ))}
              <input
                id={tagInputId}
                type="text"
                value={tagDraft}
                disabled={busy}
                maxLength={MAX_CREATIVE_TAG_LENGTH * 2}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
                    e.preventDefault()
                    commitTagDraft(tagDraft)
                  } else if (e.key === 'Backspace' && !tagDraft && tags.length > 0) {
                    setTags(tags.slice(0, -1))
                  }
                }}
                onBlur={() => {
                  if (tagDraft.trim()) commitTagDraft(tagDraft)
                }}
                placeholder={tags.length < MAX_CREATIVE_TAGS ? '输入标签按回车或逗号添加' : '已达标签上限'}
                className="min-w-[8rem] flex-1 bg-transparent py-1 text-xs text-gray-900 placeholder:text-gray-400 focus:outline-none dark:text-white dark:placeholder:text-gray-500"
              />
            </div>
            {suggestedTags.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-gray-400 dark:text-gray-500">常用标签：</span>
                {suggestedTags.map((tag) => {
                  const active = tags.some((existing) => existing.toLocaleLowerCase() === tag.toLocaleLowerCase())
                  return (
                    <button
                      key={tag}
                      type="button"
                      disabled={busy}
                      onClick={() => toggleSuggestedTag(tag)}
                      className={`rounded-full px-2 py-0.5 text-[11px] transition ${
                        active
                          ? 'bg-blue-500 text-white'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/[0.12]'
                      }`}
                    >
                      #{tag}
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={alsoFavorite}
              disabled={busy}
              onChange={(e) => setAlsoFavorite(e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <span>
              {kind === 'asset'
                ? '同时收藏，方便在画廊「视觉资产」与画布中优先看到'
                : '同时收藏，方便在画廊「提示词预览」与画布中快捷选用'}
            </span>
          </label>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-400"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100 dark:border-white/[0.08]">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                reverseAbortRef.current?.abort()
                onClose()
              }}
              className="px-4 py-2 rounded-xl bg-gray-100 text-gray-700 hover:bg-gray-200 disabled:opacity-40 dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/[0.12] text-sm font-medium transition"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busy || reversing}
              className="px-4 py-2 rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 text-sm font-medium transition"
            >
              {busy
                ? (savingProgress ? `保存中 (${savingProgress.current}/${savingProgress.total})…` : '保存中…')
                : (kind === 'asset'
                  ? (isMultiAssetMode ? `一键存入 ${selectedAssetCategories.length} 项视觉资产` : '存入视觉资产')
                  : '存入生图提示词')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
