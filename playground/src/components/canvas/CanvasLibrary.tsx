import { useEffect, useMemo, useState } from 'react'
import type { CanvasNode } from '../../types'
import { useStore } from '../../store'
import { isPoolBuild } from '../../lib/accountPool'
import {
  ensureImageCached,
  ensureImageThumbnailCached,
  getCachedImage,
  getCachedThumbnailUrl,
  subscribeImageThumbnail,
} from '../../lib/imageCache'
import { createCanvasAssetKey, loadCanvasAssetMetadata, updateCanvasAssetMetadata, type CanvasAssetMetadata, type CanvasAssetMetadataMap } from '../../lib/canvasAssetMetadata'
import { CANVAS_ASSET_ROLE_SHORT_LABELS, getCanvasImageId } from '../../lib/canvasWorkflow'
import {
  CANVAS_LIBRARY_DRAG_MIME,
  serializeCanvasLibraryDragPayload,
} from '../../lib/canvasInteraction'
import {
  ASSET_CATEGORY_OPTIONS,
  fetchCreative,
  fetchCreativeCover,
  getAssetCategoryLabel,
  normalizeCreativeTags,
  type AssetCategory,
  type CreativeItem,
} from '../../lib/creativeLibrary'
import { CanvasIcon } from './CanvasIcon'

type CanvasAssetSourceFilter = 'all' | 'generated' | 'upload' | 'asset'

function useImagePreviewUrl(imageId?: string, directUrl?: string) {
  const [url, setUrl] = useState(() =>
    imageId ? getCachedThumbnailUrl(imageId) || getCachedImage(imageId) || '' : directUrl || '',
  )

  useEffect(() => {
    let cancelled = false
    if (!imageId) {
      setUrl(directUrl || '')
      return () => { cancelled = true }
    }
    const cachedThumb = getCachedThumbnailUrl(imageId)
    if (cachedThumb) {
      setUrl(cachedThumb)
      return () => { cancelled = true }
    }
    const fallbackFull = getCachedImage(imageId) || directUrl || ''
    if (fallbackFull) setUrl(fallbackFull)

    const apply = (thumbnail: { dataUrl: string }) => {
      if (!cancelled && thumbnail.dataUrl) setUrl(thumbnail.dataUrl)
    }
    const unsubscribe = subscribeImageThumbnail(imageId, apply)
    void ensureImageThumbnailCached(imageId)
      .then((thumbnail) => {
        if (cancelled) return
        if (thumbnail?.dataUrl) {
          setUrl(thumbnail.dataUrl)
          return
        }
        if (!fallbackFull) {
          return ensureImageCached(imageId).then((fullUrl) => {
            if (!cancelled && fullUrl) setUrl((prev) => prev || fullUrl)
          })
        }
      })
      .catch(() => {
        if (!cancelled && !fallbackFull) {
          void ensureImageCached(imageId)
            .then((fullUrl) => {
              if (!cancelled && fullUrl) setUrl((prev) => prev || fullUrl)
            })
            .catch(() => {})
        }
      })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [directUrl, imageId])

  return url
}

function LibraryImage({
  taskId,
  imageId,
  outputIndex,
  prompt,
  metadata,
  onAdd,
  onEdit,
}: {
  taskId: string
  imageId: string
  outputIndex: number
  prompt: string
  metadata: CanvasAssetMetadata
  onAdd: () => void
  onEdit: () => void
}) {
  const url = useImagePreviewUrl(imageId)
  const title = prompt.trim() || metadata.category || '历史图片'
  return (
    <div className="canvas-library-card">
      <div className="canvas-library-card-thumb">
        <button
          type="button"
          className="canvas-library-image"
          title={`${title}（点击加入或拖入画布）`}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(
              CANVAS_LIBRARY_DRAG_MIME,
              serializeCanvasLibraryDragPayload({ kind: 'history', taskId, imageId, outputIndex }),
            )
            event.dataTransfer.effectAllowed = 'copy'
          }}
          onClick={onAdd}
        >
          {url ? <img src={url} alt={title} /> : <CanvasIcon name="image" />}
        </button>
        <div className="canvas-library-overlay-tools">
          <button
            type="button"
            className="canvas-library-overlay-btn"
            aria-label={`编辑 ${title}`}
            title="编辑分类和标签"
            onClick={(event) => {
              event.stopPropagation()
              onEdit()
            }}
          >
            改
          </button>
        </div>
      </div>
      <div className="canvas-library-card-title" title={title}>
        {metadata.category ? `[${metadata.category}] ${title}` : title}
      </div>
    </div>
  )
}

function SharedAssetCard({
  item,
  showCategoryBadge,
  onAdd,
}: {
  item: CreativeItem
  showCategoryBadge: boolean
  onAdd: () => void
}) {
  const [url, setUrl] = useState('')
  const catLabel = getAssetCategoryLabel(item.asset_category)

  useEffect(() => {
    if (!item.has_cover) return
    const controller = new AbortController()
    let objectUrl = ''
    void fetchCreativeCover(item.id, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch(() => {})
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [item.has_cover, item.id])

  return (
    <div className="canvas-library-card">
      <div className="canvas-library-card-thumb">
        <button
          type="button"
          className="canvas-library-image"
          title={`${item.display_title}（点击或拖入画布）`}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(
              CANVAS_LIBRARY_DRAG_MIME,
              serializeCanvasLibraryDragPayload({ kind: 'creative-asset', item }),
            )
            event.dataTransfer.effectAllowed = 'copy'
          }}
          onClick={onAdd}
        >
          {url ? <img src={url} alt={item.display_title} /> : <CanvasIcon name="image" />}
        </button>
        {showCategoryBadge && catLabel && <em className="canvas-library-cat-badge">{catLabel}</em>}
      </div>
      <div className="canvas-library-card-title" title={item.display_title}>
        {item.display_title}
      </div>
    </div>
  )
}

function CanvasAssetCard({
  node,
  imageId,
  title,
  sourceBadge,
  isSelected,
  isRef,
  onFocus,
  onToggleRef,
  onDownload,
  onRemove,
}: {
  node: CanvasNode
  imageId?: string
  title: string
  sourceBadge: string
  isSelected: boolean
  isRef: boolean
  onFocus: () => void
  onToggleRef: () => void
  onDownload: () => void
  onRemove: () => void
}) {
  const url = useImagePreviewUrl(imageId, node.imageUrl)
  const canDownload = Boolean(imageId || node.imageUrl)

  return (
    <div className={`canvas-library-card${isSelected ? ' is-selected' : ''}`}>
      <div className="canvas-library-card-thumb">
        <button
          type="button"
          className="canvas-library-image"
          aria-label={`定位 ${title}`}
          title={`${title} · ${sourceBadge}（点击定位；可拖出到画布或下方创作框）`}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(
              CANVAS_LIBRARY_DRAG_MIME,
              serializeCanvasLibraryDragPayload({ kind: 'canvas-node', nodeId: node.id }),
            )
            event.dataTransfer.effectAllowed = 'copy'
          }}
          onClick={onFocus}
        >
          {url ? <img src={url} alt={title} /> : <CanvasIcon name="image" />}
        </button>
        <button
          type="button"
          className={`canvas-library-overlay-ref${isRef ? ' is-active' : ''}`}
          aria-label={isRef ? `取消参考 ${title}` : `设为参考 ${title}`}
          title={isRef ? '已设为参考（点击取消）' : '设为当前参考图'}
          onClick={(event) => {
            event.stopPropagation()
            onToggleRef()
          }}
        >
          <CanvasIcon name={isRef ? 'check' : 'plus'} size={10} />
        </button>
        <div className="canvas-library-overlay-tools">
          <button
            type="button"
            className="canvas-library-overlay-btn"
            disabled={!canDownload}
            aria-label={`下载 ${title}`}
            title="下载"
            onClick={(event) => {
              event.stopPropagation()
              onDownload()
            }}
          >
            <CanvasIcon name="download" size={9} />
          </button>
          <button
            type="button"
            className="canvas-library-overlay-btn is-danger"
            disabled={Boolean(node.locked)}
            aria-label={`移除 ${title}`}
            title="从画布移除"
            onClick={(event) => {
              event.stopPropagation()
              onRemove()
            }}
          >
            <CanvasIcon name="close" size={9} />
          </button>
        </div>
      </div>
      <div className="canvas-library-card-title" title={`${title} (${sourceBadge})`}>
        {title}
      </div>
    </div>
  )
}

export function CanvasLibrary({
  onAdd,
  onAddCreativeAsset,
  onClose,
  canvasNodes = [],
  selectedNodeIds = [],
  activeRefNodeIds = [],
  onFocusNode,
  onToggleNodeRef,
  onDownloadNode,
  onRemoveNode,
}: {
  onAdd: (taskId: string, imageId: string, outputIndex: number) => void
  onAddCreativeAsset?: (item: CreativeItem) => void
  onClose: () => void
  canvasNodes?: CanvasNode[]
  selectedNodeIds?: string[]
  activeRefNodeIds?: string[]
  onFocusNode?: (nodeId: string) => void
  onToggleNodeRef?: (nodeId: string) => void
  onDownloadNode?: (nodeId: string) => void
  onRemoveNode?: (nodeId: string) => void
}) {
  const tasks = useStore((state) => state.tasks)

  const allCanvasAssets = useMemo(() => {
    const taskMap = new Map(tasks.map((task) => [task.id, task]))
    return canvasNodes
      .filter((node) => node.type !== 'text' && node.type !== 'generation')
      .map((node) => {
        const task = node.taskId ? taskMap.get(node.taskId) : undefined
        const imageId = getCanvasImageId(node, tasks)
        const sourceKind: Exclude<CanvasAssetSourceFilter, 'all'> = node.assetRole
          ? 'asset'
          : node.type === 'task'
            ? 'generated'
            : 'upload'
        const sourceBadge =
          sourceKind === 'asset'
            ? (node.assetRole ? CANVAS_ASSET_ROLE_SHORT_LABELS[node.assetRole] : '视觉资产')
            : sourceKind === 'generated'
              ? 'AI生成'
              : '本地上传'
        const title = node.label?.trim() || task?.prompt?.trim() || '画布图片'
        const searchable = `${title} ${node.prompt || ''} ${task?.prompt || ''} ${sourceBadge}`.toLowerCase()
        return { node, imageId, title, sourceKind, sourceBadge, searchable }
      })
  }, [canvasNodes, tasks])

  const [tab, setTab] = useState<'canvas' | 'assets' | 'history'>(() =>
    allCanvasAssets.length > 0 ? 'canvas' : isPoolBuild && onAddCreativeAsset ? 'assets' : 'history',
  )
  const [canvasFilter, setCanvasFilter] = useState<CanvasAssetSourceFilter>('all')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('全部')
  const [assetCategory, setAssetCategory] = useState<'' | AssetCategory>('')
  const [sharedAssets, setSharedAssets] = useState<CreativeItem[]>([])
  const [assetsStatus, setAssetsStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [metadata, setMetadata] = useState<CanvasAssetMetadataMap>(() => loadCanvasAssetMetadata())
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editingCategory, setEditingCategory] = useState('')
  const [editingTags, setEditingTags] = useState('')
  const [limit, setLimit] = useState(40)

  const selectedSet = useMemo(() => new Set(selectedNodeIds), [selectedNodeIds])
  const refSet = useMemo(() => new Set(activeRefNodeIds), [activeRefNodeIds])

  useEffect(() => {
    if (!isPoolBuild || tab !== 'assets' || assetsStatus === 'ready') return
    const controller = new AbortController()
    setAssetsStatus('loading')
    void fetchCreative<{ items: CreativeItem[] }>('?kind=asset', controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        setSharedAssets((data.items || []).map((item) => ({ ...item, tags: normalizeCreativeTags(item.tags) })))
        setAssetsStatus('ready')
      })
      .catch(() => {
        if (!controller.signal.aborted) setAssetsStatus('error')
      })
    return () => controller.abort()
  }, [assetsStatus, tab])

  const filteredCanvasAssets = useMemo(() => {
    const query = search.trim().toLowerCase()
    return allCanvasAssets.filter((entry) => {
      if (canvasFilter !== 'all' && entry.sourceKind !== canvasFilter) return false
      if (query && !entry.searchable.includes(query)) return false
      return true
    })
  }, [allCanvasAssets, canvasFilter, search])

  const entries = useMemo(() => tasks.filter((task) => task.outputImages.length).flatMap((task) => task.outputImages.map((imageId, outputIndex) => {
    const key = createCanvasAssetKey(task.id, imageId, outputIndex)
    return { task, imageId, outputIndex, key, metadata: metadata[key] ?? { category: '', tags: [] } }
  })).filter(({ task, metadata: itemMetadata }) => {
    const query = search.trim().toLowerCase()
    const searchable = `${task.prompt} ${itemMetadata.category} ${itemMetadata.tags.join(' ')}`.toLowerCase()
    return (!query || searchable.includes(query)) && (category === '全部' || itemMetadata.category === category)
  }), [category, metadata, search, tasks])

  const filteredAssets = useMemo(() => {
    const query = search.trim().toLowerCase()
    return sharedAssets.filter((item) => {
      if (assetCategory && item.asset_category !== assetCategory) return false
      if (!query) return true
      const searchable = `${item.title} ${item.display_title} ${item.content} ${getAssetCategoryLabel(item.asset_category)} ${normalizeCreativeTags(item.tags).join(' ')}`.toLowerCase()
      return searchable.includes(query)
    })
  }, [assetCategory, search, sharedAssets])

  const categories = useMemo(() => ['全部', ...Array.from(new Set(Object.values(metadata).map((item) => item.category).filter(Boolean))).sort()], [metadata])
  const editEntry = (key: string) => {
    const item = metadata[key] ?? { category: '', tags: [] }
    setEditingKey(key)
    setEditingCategory(item.category)
    setEditingTags(item.tags.join(', '))
  }
  const saveEntry = () => {
    if (!editingKey) return
    const next = updateCanvasAssetMetadata(editingKey, { category: editingCategory, tags: editingTags.split(/[,，\n]/).map((tag) => tag.trim()).filter(Boolean) }, metadata)
    setMetadata(next)
    setEditingKey(null)
  }

  const subtitle = tab === 'canvas'
    ? '当前画布素材：点击定位，拖入画布或底部复用'
    : tab === 'assets'
      ? '全站共享视觉资产：点击或拖入画布指定位置'
      : '画廊历史生成图：点击或拖入画布指定位置'

  const searchPlaceholder = tab === 'canvas'
    ? '搜索当前画布素材名称、提示词或来源…'
    : tab === 'assets'
      ? '搜索视觉资产名称、特征或标签…'
      : '搜索提示词或标签…'

  return (
    <aside className="canvas-library" data-canvas-ui aria-label="资产管理">
      <header>
        <div>
          <strong>资产管理</strong>
          <p>{subtitle}</p>
        </div>
        <button type="button" aria-label="关闭资产管理" onClick={onClose}><CanvasIcon name="close" /></button>
      </header>
      <div className="canvas-library-filters" role="tablist" aria-label="资产来源">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'canvas'}
          className={tab === 'canvas' ? 'active' : ''}
          onClick={() => setTab('canvas')}
        >
          画布资产 ({allCanvasAssets.length})
        </button>
        {isPoolBuild && onAddCreativeAsset && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'assets'}
            className={tab === 'assets' ? 'active' : ''}
            onClick={() => setTab('assets')}
          >
            视觉资产
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'history'}
          className={tab === 'history' ? 'active' : ''}
          onClick={() => setTab('history')}
        >
          画廊历史
        </button>
      </div>
      <input
        aria-label="搜索素材"
        placeholder={searchPlaceholder}
        value={search}
        onChange={(event) => { setSearch(event.target.value); setLimit(40) }}
      />
      {tab === 'canvas' ? (
        <>
          <div className="canvas-library-filters" role="group" aria-label="画布资产来源筛选">
            {([
              ['all', '全部'],
              ['generated', 'AI生成'],
              ['upload', '本地上传'],
              ['asset', '视觉资产'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={canvasFilter === value ? 'active' : ''}
                onClick={() => setCanvasFilter(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="canvas-library-scroll">
            <div className="canvas-library-grid">
              {filteredCanvasAssets.map(({ node, imageId, title, sourceBadge }) => (
                <CanvasAssetCard
                  key={node.id}
                  node={node}
                  imageId={imageId}
                  title={title}
                  sourceBadge={sourceBadge}
                  isSelected={selectedSet.has(node.id)}
                  isRef={refSet.has(node.id)}
                  onFocus={() => onFocusNode?.(node.id)}
                  onToggleRef={() => onToggleNodeRef?.(node.id)}
                  onDownload={() => onDownloadNode?.(node.id)}
                  onRemove={() => onRemoveNode?.(node.id)}
                />
              ))}
            </div>
            {!filteredCanvasAssets.length && (
              <p className="canvas-library-empty">
                {allCanvasAssets.length ? '当前筛选条件下没有画布素材。' : '当前画布暂无图片素材，可从「视觉资产」「画廊历史」或本地上传添加。'}
              </p>
            )}
          </div>
        </>
      ) : tab === 'assets' ? (
        <>
          <div className="canvas-library-filters" role="group" aria-label="视觉资产分类筛选">
            <button type="button" className={!assetCategory ? 'active' : ''} onClick={() => setAssetCategory('')}>全部</button>
            {ASSET_CATEGORY_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={assetCategory === option.value ? 'active' : ''}
                onClick={() => setAssetCategory(assetCategory === option.value ? '' : option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="canvas-library-scroll">
            {assetsStatus === 'loading' && <p className="canvas-library-empty">正在读取视觉资产…</p>}
            {assetsStatus === 'error' && (
              <p className="canvas-library-empty">
                读取失败，<button type="button" className="canvas-library-edit" onClick={() => setAssetsStatus('idle')}>重试</button>
              </p>
            )}
            {assetsStatus === 'ready' && (
              <>
                <div className="canvas-library-grid">
                  {filteredAssets.map((item) => (
                    <SharedAssetCard
                      key={item.id}
                      item={item}
                      showCategoryBadge={!assetCategory}
                      onAdd={() => onAddCreativeAsset?.(item)}
                    />
                  ))}
                </div>
                {!filteredAssets.length && <p className="canvas-library-empty">暂无匹配的共享视觉资产。</p>}
              </>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="canvas-library-filters" role="group" aria-label="素材分类筛选">
            {categories.map((item) => (
              <button type="button" key={item} className={category === item ? 'active' : ''} onClick={() => { setCategory(item); setLimit(40) }}>{item}</button>
            ))}
          </div>
          <div className="canvas-library-scroll">
            <div className="canvas-library-grid">
              {entries.slice(0, limit).map(({ task, imageId, outputIndex, key, metadata: itemMetadata }) => (
                <LibraryImage
                  key={key}
                  taskId={task.id}
                  imageId={imageId}
                  outputIndex={outputIndex}
                  prompt={task.prompt}
                  metadata={itemMetadata}
                  onAdd={() => onAdd(task.id, imageId, outputIndex)}
                  onEdit={() => editEntry(key)}
                />
              ))}
            </div>
            {!entries.length && <p className="canvas-library-empty">暂无匹配素材，可调整搜索或分类。</p>}
            {entries.length > limit && <button type="button" className="canvas-load-more" onClick={() => setLimit(limit + 40)}>加载更多</button>}
          </div>
          {editingKey && (
            <div className="canvas-library-editor" role="dialog" aria-label="编辑素材分类和标签">
              <strong>编辑素材信息</strong>
              <label>分类<input value={editingCategory} placeholder="例如：产品、灵感、待整理" onChange={(event) => setEditingCategory(event.target.value)} /></label>
              <label>标签<input value={editingTags} placeholder="用逗号分隔，如：红色, 电商" onChange={(event) => setEditingTags(event.target.value)} /></label>
              <div>
                <button type="button" onClick={() => setEditingKey(null)}>取消</button>
                <button type="button" className="primary" onClick={saveEntry}>保存</button>
              </div>
            </div>
          )}
        </>
      )}
    </aside>
  )
}
