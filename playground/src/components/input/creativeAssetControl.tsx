import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ASSET_CATEGORY_OPTIONS,
  appendCreativeText,
  blobToDataUrl,
  fetchCreative,
  fetchCreativeCover,
  fetchCreativeItemImages,
  getAssetCategoryLabel,
  normalizeCreativeTags,
  type AssetCategory,
  type CreativeItem,
} from '../../lib/creativeLibrary'
import { storeImage } from '../../lib/db'
import { cacheImage } from '../../lib/imageCache'
import { useStore } from '../../store'
import CreativeLibraryLink from '../CreativeLibraryLink'

export default function CreativeAssetControl() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="studio-agent-control" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        视觉资产
      </button>
      {open && <AssetPicker onClose={() => setOpen(false)} />}
    </>
  )
}

function AssetPicker({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [items, setItems] = useState<CreativeItem[]>([])
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<'' | AssetCategory>('')
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [includeImages, setIncludeImages] = useState(false)
  const [applyingId, setApplyingId] = useState<string | null>(null)

  const refresh = useCallback(() => setAttempt((v) => v + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    setStatus('loading')
    void fetchCreative<{ items: CreativeItem[] }>('?kind=asset', controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        setItems((data.items || []).map((item) => ({ ...item, tags: normalizeCreativeTags(item.tags) })))
        setStatus('ready')
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('error')
      })
    return () => controller.abort()
  }, [attempt])

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [])

  const filteredItems = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return items.filter((item) => {
      if (favoritesOnly && !item.is_favorite) return false
      if (selectedCategory && item.asset_category !== selectedCategory) return false
      if (!needle) return true
      const tags = normalizeCreativeTags(item.tags)
      const catLabel = getAssetCategoryLabel(item.asset_category)
      return (
        item.title.toLocaleLowerCase().includes(needle) ||
        item.display_title.toLocaleLowerCase().includes(needle) ||
        item.content.toLocaleLowerCase().includes(needle) ||
        catLabel.toLocaleLowerCase().includes(needle) ||
        tags.some((tag) => tag.toLocaleLowerCase().includes(needle))
      )
    })
  }, [favoritesOnly, items, query, selectedCategory])

  const applyAsset = async (item: CreativeItem) => {
    if (applyingId) return
    setApplyingId(item.id)
    const controller = new AbortController()
    try {
      const hasText = Boolean(item.content.trim())
      const shouldAddImages = includeImages || !hasText
      let addedCount = 0
      if (shouldAddImages) {
        const blobs = await fetchCreativeItemImages(item, 'all', controller.signal)
        for (const blob of blobs) {
          const dataUrl = await blobToDataUrl(blob)
          const imageId = await storeImage(dataUrl, 'upload')
          cacheImage(imageId, dataUrl)
          useStore.getState().addInputImage({ id: imageId, dataUrl })
          addedCount += 1
        }
      }
      const latest = useStore.getState()
      if (hasText) {
        latest.setPrompt(appendCreativeText(latest.prompt, item.content))
      }
      if (hasText && addedCount > 0) {
        latest.showToast(`已填入「${item.display_title}」提示词并导入参考图（${addedCount} 张）`, 'success')
      } else if (hasText) {
        latest.showToast(`已将「${item.display_title}」提示词填入输入框`, 'success')
      } else if (addedCount > 0) {
        latest.showToast(`该资产暂无描述，已导入参考图（${addedCount} 张）`, 'success')
      } else {
        latest.showToast(`「${item.display_title}」暂无可用文本或图片`, 'info')
      }
      dialog.current?.close()
    } catch (error) {
      useStore.getState().showToast(error instanceof Error ? error.message : '加载视觉资产失败', 'error')
    } finally {
      setApplyingId(null)
    }
  }

  return (
    <dialog ref={dialog} className="studio-agent-skill-editor studio-prompt-preview-dialog" aria-labelledby={titleId} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div>
          <h2 id={titleId} className="text-base font-semibold">视觉资产</h2>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">点选共享的模特、场景、商品或风格资产，一键填入提示词（勾选下方选项可同时导入参考图）。</p>
        </div>

        {status === 'ready' && items.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                aria-label="搜索视觉资产"
                placeholder="搜索名称、特征描述或标签…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="studio-agent-skill-field flex-1 min-w-[10rem]"
              />
              <button
                type="button"
                aria-pressed={favoritesOnly}
                onClick={() => setFavoritesOnly((prev) => !prev)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${favoritesOnly ? 'border-amber-400 bg-amber-500/10 font-medium text-amber-700 dark:text-amber-300' : 'border-gray-300/80 text-gray-600 dark:border-gray-700 dark:text-gray-300'}`}
              >
                仅看收藏
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5" aria-label="按资产分类筛选">
              <button
                type="button"
                aria-pressed={!selectedCategory}
                onClick={() => setSelectedCategory('')}
                className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${!selectedCategory ? 'border-blue-500 bg-blue-500/10 font-medium text-blue-600 dark:text-blue-300' : 'border-gray-300/80 text-gray-600 hover:text-gray-900 dark:border-gray-700 dark:text-gray-300'}`}
              >
                全部
              </button>
              {ASSET_CATEGORY_OPTIONS.map((option) => {
                const active = selectedCategory === option.value
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedCategory(active ? '' : option.value)}
                    className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${active ? 'border-blue-500 bg-blue-500/10 font-medium text-blue-600 dark:text-blue-300' : 'border-gray-300/80 text-gray-600 hover:text-gray-900 dark:border-gray-700 dark:text-gray-300'}`}
                  >
                    {option.label}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {status === 'loading' && <p role="status" className="text-sm">正在读取…</p>}
        {status === 'error' && (
          <div className="flex items-center gap-3 text-sm">
            <p role="alert">读取失败</p>
            <button type="button" className="studio-agent-control" onClick={refresh}>重试</button>
          </div>
        )}
        {status === 'ready' && (filteredItems.length ? (
          <div className="grid max-h-[52dvh] grid-cols-2 gap-2 overflow-y-auto pr-0.5 sm:grid-cols-3">
            {filteredItems.map((item) => (
              <AssetTile key={item.id} item={item} disabled={Boolean(applyingId)} onSelect={() => void applyAsset(item)} />
            ))}
          </div>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {items.length ? '没有符合条件的视觉资产。' : '可在详情弹窗点击「存入广场」或前往资源管理创建视觉资产。'}
          </p>
        ))}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <label className="mr-auto inline-flex cursor-pointer items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 select-none">
            <input
              type="checkbox"
              checked={includeImages}
              disabled={Boolean(applyingId)}
              onChange={(event) => setIncludeImages(event.target.checked)}
              className="h-3.5 w-3.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <span>同时导入参考图</span>
          </label>
          <CreativeLibraryLink kind="asset" className="text-sm underline underline-offset-4" onNavigate={() => dialog.current?.close()} />
          <button type="button" className="studio-agent-control" onClick={() => dialog.current?.close()}>取消</button>
        </div>
      </div>
    </dialog>
  )
}

function AssetTile({ item, disabled, onSelect }: { item: CreativeItem; disabled?: boolean; onSelect: () => void }) {
  const [src, setSrc] = useState('')
  const tags = normalizeCreativeTags(item.tags)
  const catLabel = getAssetCategoryLabel(item.asset_category)

  useEffect(() => {
    if (!item.has_cover) return
    const controller = new AbortController()
    let url = ''
    void fetchCreativeCover(item.id, controller.signal).then((blob) => {
      if (controller.signal.aborted) return
      url = URL.createObjectURL(blob)
      setSrc(url)
    }).catch(() => {})
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [item.has_cover, item.id])

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={`引用资产 ${item.display_title}`}
      title={item.display_title}
      onClick={onSelect}
      className="studio-prompt-preview-tile relative aspect-[3/2] overflow-hidden rounded-xl border text-left transition-colors disabled:opacity-60"
    >
      {src ? (
        <>
          <img src={src} alt="" className="size-full object-cover" />
          {catLabel && (
            <span className="absolute top-1.5 left-1.5 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white">
              {catLabel}
            </span>
          )}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-2.5 pt-6 pb-2 text-white">
            <div className="truncate text-xs font-medium leading-4">{item.display_title}</div>
            {tags.length > 0 && (
              <div className="mt-0.5 flex flex-wrap gap-1">
                {tags.slice(0, 2).map((tag) => (
                  <span key={tag} className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px] leading-none text-white/95">
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="flex h-full w-full flex-col justify-between gap-1.5 p-2.5">
          {catLabel && <span className="text-[10px] font-medium text-blue-600 dark:text-blue-300">{catLabel}</span>}
          <span className="line-clamp-2 break-words text-sm font-medium">{item.display_title}</span>
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {tags.slice(0, 2).map((tag) => (
                <span key={tag} className="rounded-full bg-gray-500/15 px-1.5 py-0.5 text-[10px] text-gray-600 dark:text-gray-300">
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </button>
  )
}
