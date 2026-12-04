import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { appendCreativeText, blobToDataUrl, fetchCreativeCover, normalizeCreativeTags, type CreativeItem } from '../../lib/creativeLibrary'
import { storeImage } from '../../lib/db'
import { cacheImage } from '../../lib/imageCache'
import { useCreativePresets } from '../../hooks/useCreativePresets'
import { useStore } from '../../store'
import { FavoriteIcon } from '../icons'
import CreativeLibraryLink from '../CreativeLibraryLink'

export default function CreativePromptControl() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="studio-agent-control" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <FavoriteIcon aria-hidden="true" className="size-4 shrink-0" />提示词预览
      </button>
      {open && <PromptPicker onClose={() => setOpen(false)} />}
    </>
  )
}

function PromptPicker({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const { status, items, retry } = useCreativePresets('prompt')
  const [query, setQuery] = useState('')
  const [selectedTag, setSelectedTag] = useState('')
  const [includeRefImage, setIncludeRefImage] = useState(false)
  const [applyingId, setApplyingId] = useState<string | null>(null)

  const availableTags = useMemo(() => {
    const counts = new Map<string, { tag: string; count: number }>()
    for (const item of items) {
      for (const tag of normalizeCreativeTags(item.tags)) {
        const key = tag.toLocaleLowerCase()
        const existing = counts.get(key)
        if (existing) existing.count += 1
        else counts.set(key, { tag, count: 1 })
      }
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hans-CN'))
  }, [items])

  const filteredItems = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    const tagNeedle = selectedTag.toLocaleLowerCase()
    return items.filter((item) => {
      const tags = normalizeCreativeTags(item.tags)
      if (tagNeedle && !tags.some((tag) => tag.toLocaleLowerCase() === tagNeedle)) return false
      if (!needle) return true
      return (
        item.title.toLocaleLowerCase().includes(needle) ||
        item.content.toLocaleLowerCase().includes(needle) ||
        tags.some((tag) => tag.toLocaleLowerCase().includes(needle))
      )
    })
  }, [items, query, selectedTag])

  const applyPrompt = async (item: CreativeItem) => {
    if (applyingId) return
    const state = useStore.getState()
    let attached = false
    if (includeRefImage && item.has_cover) {
      setApplyingId(item.id)
      const controller = new AbortController()
      try {
        const blob = await fetchCreativeCover(item.id, controller.signal)
        const dataUrl = await blobToDataUrl(blob)
        const imageId = await storeImage(dataUrl, 'upload')
        cacheImage(imageId, dataUrl)
        useStore.getState().addInputImage({ id: imageId, dataUrl })
        attached = true
      } catch {
        state.showToast('示例参考图加载失败，已仅填入提示词', 'info')
      } finally {
        setApplyingId(null)
      }
    }
    const latest = useStore.getState()
    latest.setPrompt(appendCreativeText(latest.prompt, item.content))
    if (!includeRefImage || !item.has_cover || attached) {
      latest.showToast(attached ? '已加入提示词与示例参考图' : '提示词已加入输入框', 'success')
    }
    dialog.current?.close()
  }

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [])

  return <dialog ref={dialog} className="studio-agent-skill-editor studio-prompt-preview-dialog" aria-labelledby={titleId} onClose={onClose}>
    <div className="flex flex-col gap-3">
      <div>
        <h2 id={titleId} className="text-base font-semibold">提示词预览</h2>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">点选收藏的图片或文字卡，即可加入当前提示词。</p>
      </div>
      {status === 'ready' && items.length > 0 && (
        <div className="flex flex-col gap-2">
          <input
            type="search"
            aria-label="搜索收藏提示词"
            placeholder="搜索标题、正文或标签…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="studio-agent-skill-field"
          />
          {availableTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" aria-label="按标签筛选收藏">
              <button
                type="button"
                aria-pressed={!selectedTag}
                onClick={() => setSelectedTag('')}
                className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${!selectedTag ? 'border-blue-500 bg-blue-500/10 font-medium text-blue-600 dark:text-blue-300' : 'border-gray-300/80 text-gray-600 hover:text-gray-900 dark:border-gray-700 dark:text-gray-300'}`}
              >
                全部
              </button>
              {availableTags.map(({ tag, count }) => {
                const active = selectedTag.toLocaleLowerCase() === tag.toLocaleLowerCase()
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedTag(active ? '' : tag)}
                    className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${active ? 'border-blue-500 bg-blue-500/10 font-medium text-blue-600 dark:text-blue-300' : 'border-gray-300/80 text-gray-600 hover:text-gray-900 dark:border-gray-700 dark:text-gray-300'}`}
                  >
                    #{tag} <span className="opacity-65">{count}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
      {status === 'loading' && <p role="status" className="text-sm">正在读取…</p>}
      {status === 'error' && <div className="flex items-center gap-3 text-sm">
        <p role="alert">读取失败</p>
        <button type="button" className="studio-agent-control" onClick={retry}>重试</button>
      </div>}
      {status === 'ready' && (filteredItems.length ? (
        <div className="grid max-h-[52dvh] grid-cols-2 gap-2 overflow-y-auto pr-0.5 sm:grid-cols-3">
          {filteredItems.map((item) => <PromptPreviewTile key={item.id} item={item} disabled={Boolean(applyingId)} onSelect={() => void applyPrompt(item)} />)}
        </div>
      ) : (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {items.length ? '没有符合条件的收藏提示词。' : '在创意广场收藏提示词后，就能在这里选择。'}
        </p>
      ))}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <label className="mr-auto inline-flex cursor-pointer items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 select-none">
          <input
            type="checkbox"
            checked={includeRefImage}
            disabled={Boolean(applyingId)}
            onChange={(event) => setIncludeRefImage(event.target.checked)}
            className="h-3.5 w-3.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <span>同时将示例图选作参考图</span>
        </label>
        <CreativeLibraryLink kind="prompt" className="text-sm underline underline-offset-4" onNavigate={() => dialog.current?.close()} />
        <button type="button" className="studio-agent-control" onClick={() => dialog.current?.close()}>取消</button>
      </div>
    </div>
  </dialog>
}

function PromptPreviewTile({ item, disabled, onSelect }: { item: CreativeItem; disabled?: boolean; onSelect: () => void }) {
  const [src, setSrc] = useState('')
  const tags = normalizeCreativeTags(item.tags)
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
    <button type="button" disabled={disabled} aria-label={`使用提示词 ${item.display_title}`} title={item.display_title} onClick={onSelect}
      className="studio-prompt-preview-tile relative aspect-[3/2] overflow-hidden rounded-xl border text-left transition-colors disabled:opacity-60">
      {src ? (
        <>
          <img src={src} alt="" className="size-full object-cover" />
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
          <span className="line-clamp-3 break-words text-sm font-medium">{item.display_title}</span>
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
