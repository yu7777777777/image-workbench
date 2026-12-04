import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CanvasAssetRole, CanvasNode, TaskParams } from '../../types'
import { useStore } from '../../store'
import { isPoolBuild } from '../../lib/accountPool'
import { isAgentTextApiProfile } from '../../lib/apiProfiles'
import { getCanvasGenerationProfiles, resolveCanvasGenerationProfile } from '../../lib/canvasGenerationProfiles'
import { CANVAS_ASSET_ROLE_LABELS, CANVAS_ASSET_ROLE_SHORT_LABELS, type SmartComposerImageRef } from '../../lib/canvasWorkflow'
import {
  ensureImageCached,
  ensureImageThumbnailCached,
  getCachedImage,
  getCachedThumbnailUrl,
  subscribeImageThumbnail,
} from '../../lib/imageCache'
import { fetchAvailableImageModels, filterHiddenImageModels } from '../../lib/modelsCatalog'
import { POOL_PROFILE_ID } from '../../lib/poolProfileIds'
import { CanvasIcon } from './CanvasIcon'

const SIZE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'auto', label: '比例 自动' },
  { value: '1254x1254', label: '比例 1:1' },
  { value: '1024x1536', label: '比例 2:3' },
  { value: '1536x1024', label: '比例 3:2' },
  { value: '940x1672', label: '比例 9:16' },
  { value: '1672x940', label: '比例 16:9' },
]

const QUALITY_OPTIONS: ReadonlyArray<{ value: TaskParams['quality']; label: string }> = [
  { value: 'auto', label: '画质 自动' },
  { value: 'low', label: '画质 低' },
  { value: 'medium', label: '画质 中' },
  { value: 'high', label: '画质 高' },
]

const ROLE_OPTIONS = Object.entries(CANVAS_ASSET_ROLE_SHORT_LABELS) as Array<[CanvasAssetRole, string]>

function ComposerRefThumb({
  item,
  onInsertMention,
  onRemove,
  onRoleChange,
}: {
  item: SmartComposerImageRef
  onInsertMention: () => void
  onRemove: () => void
  onRoleChange: (role: CanvasAssetRole) => void
}) {
  const [src, setSrc] = useState(() =>
    item.imageId ? getCachedThumbnailUrl(item.imageId) || getCachedImage(item.imageId) || '' : item.node.imageUrl || '',
  )
  useEffect(() => {
    let cancelled = false
    if (item.imageId) {
      const cachedThumb = getCachedThumbnailUrl(item.imageId)
      if (cachedThumb) {
        setSrc(cachedThumb)
        return () => { cancelled = true }
      }
      const fallbackFull = getCachedImage(item.imageId) || ''
      setSrc(fallbackFull)
      const unsubscribe = subscribeImageThumbnail(item.imageId, (thumb) => {
        if (!cancelled && thumb.dataUrl) setSrc(thumb.dataUrl)
      })
      void ensureImageThumbnailCached(item.imageId)
        .then((thumb) => {
          if (cancelled) return
          if (thumb?.dataUrl) {
            setSrc(thumb.dataUrl)
            return
          }
          if (!fallbackFull) {
            return ensureImageCached(item.imageId!).then((url) => {
              if (!cancelled && url) setSrc((prev) => prev || url)
            })
          }
        })
        .catch(() => {
          if (!cancelled && !fallbackFull) {
            void ensureImageCached(item.imageId!)
              .then((url) => {
                if (!cancelled && url) setSrc((prev) => prev || url)
              })
              .catch(() => {})
          }
        })
      return () => {
        cancelled = true
        unsubscribe()
      }
    }
    setSrc(item.node.imageUrl || '')
    return () => { cancelled = true }
  }, [item.imageId, item.node.imageUrl])

  const role = item.node.assetRole || 'other'

  return (
    <div className="canvas-composer-thumb">
      <div className="canvas-composer-thumb-box" title={`点击插入 @图${item.index + 1}`}>
        <button type="button" className="canvas-composer-thumb-btn" onClick={onInsertMention}>
          {src ? <img src={src} alt={`图${item.index + 1}`} decoding="async" /> : <CanvasIcon name="image" size={14} />}
          <span className="canvas-composer-thumb-idx">@图{item.index + 1}</span>
          {(item.node.maskImageId || (item.node.comments?.length ?? 0) > 0) && (
            <span className="canvas-composer-thumb-dot" title="含遮罩或标注" />
          )}
        </button>
        <button
          type="button"
          className="canvas-composer-thumb-remove"
          aria-label={`移出 图${item.index + 1}`}
          title="移出本次参考"
          onClick={(event) => {
            event.stopPropagation()
            onRemove()
          }}
        >
          ×
        </button>
      </div>
      <select
        aria-label={`图${item.index + 1} 角色`}
        className={`canvas-composer-role-select ${role !== 'other' ? 'is-tagged' : ''}`}
        value={role}
        onChange={(event) => onRoleChange(event.target.value as CanvasAssetRole)}
      >
        {ROLE_OPTIONS.map(([value, label]) => (
          <option key={value} value={value}>{label}</option>
        ))}
      </select>
    </div>
  )
}

interface CanvasComposerProps {
  prompt: string
  onPromptChange: (value: string) => void
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  selectedImages: SmartComposerImageRef[]
  selectedTextNodes: CanvasNode[]
  hasPinnedRefs: boolean
  onDeselectNode: (nodeId: string) => void
  onClearRefs: () => void
  onStartPickRef: () => void
  onRoleChange: (nodeId: string, role: CanvasAssetRole) => void
  profileId: string
  onProfileChange: (profileId: string) => void
  poolModel: string
  onPoolModelChange: (model: string) => void
  size: string
  onSizeChange: (size: string) => void
  quality: TaskParams['quality']
  onQualityChange: (quality: TaskParams['quality']) => void
  count: number
  onCountChange: (count: number) => void
  canSubmit: boolean
  submitting: boolean
  rewriting: boolean
  onSubmit: () => void
  onOpenPromptLibrary: () => void
  onRewritePrompt: (textProfileId: string) => void
  hasNodes: boolean
  focusSignal: number
}

export const CanvasComposer = memo(function CanvasComposer(props: CanvasComposerProps) {
  const settings = useStore((state) => state.settings)
  const profiles = getCanvasGenerationProfiles(settings)
  const activeProfile = resolveCanvasGenerationProfile(settings, profiles, props.profileId)
  const resolvedProfileId = activeProfile?.id ?? ''
  const isSitePoolProfile = isPoolBuild && activeProfile?.id === POOL_PROFILE_ID
  const textProfiles = settings.profiles.filter((profile) => isAgentTextApiProfile(profile))
  const rewriteProfileId = settings.agentTextProfileId || textProfiles[0]?.id || ''

  const [poolModels, setPoolModels] = useState<string[]>([])
  const [mention, setMention] = useState<{ start: number; end: number; query: string; active: number } | null>(null)
  const [caret, setCaret] = useState(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mentionListRef = useRef<HTMLDivElement>(null)
  const isComposingRef = useRef(false)

  useEffect(() => {
    if (!isSitePoolProfile) return
    let cancelled = false
    void fetchAvailableImageModels()
      .then((models) => {
        if (cancelled) return
        const visible = filterHiddenImageModels(models)
        setPoolModels(visible)
        if (visible.length > 0 && (!props.poolModel || !visible.includes(props.poolModel))) {
          props.onPoolModelChange(visible[0])
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [isSitePoolProfile, props.poolModel, props.onPoolModelChange])

  useEffect(() => {
    if (!props.focusSignal) return
    props.onExpandedChange(true)
    window.requestAnimationFrame(() => textareaRef.current?.focus())
  }, [props.focusSignal, props.onExpandedChange])

  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.max(44, Math.min(136, el.scrollHeight))}px`
  }, [props.prompt, props.expanded, props.selectedImages.length])

  const mentionOptions = mention
    ? props.selectedImages.filter(
        (ref) =>
          `${ref.index + 1}`.includes(mention.query)
          || CANVAS_ASSET_ROLE_LABELS[ref.node.assetRole || 'other'].includes(mention.query),
      )
    : []
  const mentionOpen = Boolean(mention && mentionOptions.length > 0)

  useLayoutEffect(() => {
    const list = mentionListRef.current
    if (!list) return
    const item = list.querySelector<HTMLElement>(`[data-mention-index="${mention?.active ?? 0}"]`)
    item?.scrollIntoView({ block: 'nearest' })
  }, [mention?.active, mention?.query, mentionOpen])

  const syncMention = (value: string, position: number) => {
    if (!props.selectedImages.length) {
      setMention(null)
      return
    }
    const before = value.slice(0, position)
    const hit = /@([^\s@]{0,8})$/.exec(before)
    if (!hit) {
      setMention(null)
      return
    }
    setMention({ start: before.length - hit[0].length, end: position, query: hit[1], active: 0 })
  }

  const acceptMention = (index: number) => {
    if (!mention) return
    const tag = `@图${index + 1}`
    const next = `${props.prompt.slice(0, mention.start)}${tag} ${props.prompt.slice(mention.end)}`
    props.onPromptChange(next)
    const pos = mention.start + tag.length + 1
    setMention(null)
    window.requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(pos, pos)
    })
  }

  const insertAtCaret = (snippet: string) => {
    const el = textareaRef.current
    const start = el ? el.selectionStart : caret
    const end = el ? el.selectionEnd : caret
    const next = `${props.prompt.slice(0, start)}${snippet}${props.prompt.slice(end)}`
    props.onPromptChange(next)
    const pos = start + snippet.length
    setCaret(pos)
    window.requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(pos, pos)
    })
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || isComposingRef.current || event.nativeEvent.keyCode === 229)) {
      return
    }
    if (mentionOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setMention((current) => current && { ...current, active: (current.active + step + mentionOptions.length) % mentionOptions.length })
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        const option = mentionOptions[mention?.active ?? 0]
        if (!option) return
        event.preventDefault()
        acceptMention(option.index)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMention(null)
        return
      }
    }
    if (event.key === 'Escape') {
      if (!props.selectedImages.length && !props.selectedTextNodes.length && !props.prompt.trim() && props.hasNodes) {
        props.onExpandedChange(false)
      }
      textareaRef.current?.blur()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      props.onSubmit()
    }
  }

  const hasSelection = props.selectedImages.length > 0 || props.selectedTextNodes.length > 0 || props.hasPinnedRefs
  const showFull = hasSelection || !props.hasNodes || props.expanded || Boolean(props.prompt.trim())

  if (!showFull) {
    return (
      <button
        type="button"
        className="canvas-composer-pill"
        data-canvas-ui
        onClick={() => {
          props.onExpandedChange(true)
          window.requestAnimationFrame(() => textareaRef.current?.focus())
        }}
      >
        <CanvasIcon name="sparkles" size={16} />
        <span>描述画面直接生成，或点选/连线图片开始创作…</span>
        <span className="canvas-composer-pill-cta">创作</span>
      </button>
    )
  }

  const submitLabel = props.submitting
    ? '提交中…'
    : props.selectedImages.length > 1
      ? '融合生成'
      : props.selectedImages.length === 1
        ? '编辑生成'
        : '生成'

  return (
    <section
      className="canvas-composer"
      data-canvas-ui
      aria-label="画布底部创作框"
    >
      <div className="canvas-composer-refs">
        {props.selectedImages.map((item) => (
          <ComposerRefThumb
            key={item.node.id}
            item={item}
            onInsertMention={() => insertAtCaret(`@图${item.index + 1} `)}
            onRemove={() => props.onDeselectNode(item.node.id)}
            onRoleChange={(role) => props.onRoleChange(item.node.id, role)}
          />
        ))}
        {props.selectedTextNodes.map((textNode) => (
          <div key={textNode.id} className="canvas-composer-text-chip" title={textNode.prompt || textNode.label}>
            <CanvasIcon name="text" size={12} />
            <span>{(textNode.prompt || textNode.label || '提示词便签').slice(0, 26)}</span>
            <button
              type="button"
              aria-label="取消关联提示词便签"
              onClick={() => props.onDeselectNode(textNode.id)}
            >
              ×
            </button>
          </div>
        ))}
        {props.hasNodes && (
          <button
            type="button"
            className="canvas-composer-add-ref"
            title="点击画布中的其他图片或便签加入本次融合参考"
            onClick={props.onStartPickRef}
          >
            <CanvasIcon name="plus" size={12} />
            <span>{props.selectedImages.length > 0 ? '加参考' : '添加参考图'}</span>
          </button>
        )}
        {props.hasPinnedRefs && (
          <button
            type="button"
            className="canvas-composer-clear-refs"
            title="清空当前参考与待生成连线"
            onClick={props.onClearRefs}
          >
            清空
          </button>
        )}
      </div>

      <div className="canvas-composer-input-wrap">
        <textarea
          ref={textareaRef}
          aria-label="画布生成提示词"
          className="canvas-composer-textarea"
          rows={2}
          value={props.prompt}
          placeholder={
            props.selectedImages.length > 1
              ? '描述如何融合参考图（点击缩略图或输入 @ 引用 @图1/@图2；Enter 生成，Shift+Enter 换行）…'
              : props.selectedImages.length === 1
                ? '描述基于 @图1 的修改要求（也可从节点右侧 + 连线多图；Enter 生成，Shift+Enter 换行）…'
                : '描述想生成的画面（Enter 生成，Shift+Enter 换行）…'
          }
          onCompositionStart={() => { isComposingRef.current = true }}
          onCompositionEnd={(event) => {
            isComposingRef.current = false
            syncMention(event.currentTarget.value, event.currentTarget.selectionStart)
          }}
          onChange={(event) => {
            const val = event.target.value
            const pos = event.target.selectionStart
            props.onPromptChange(val)
            setCaret(pos)
            syncMention(val, pos)
          }}
          onKeyDown={handleKeyDown}
          onBlur={() => setMention(null)}
        />

        {mentionOpen && (
          <div className="canvas-mention-popup" role="listbox" aria-label="引用参考图" ref={mentionListRef}>
            {mentionOptions.map((ref, pos) => (
              <button
                key={ref.assetId}
                type="button"
                role="option"
                aria-selected={pos === (mention?.active ?? 0)}
                data-mention-index={pos}
                className={pos === (mention?.active ?? 0) ? 'active' : ''}
                onMouseDown={(event) => {
                  event.preventDefault()
                  acceptMention(ref.index)
                }}
              >
                <b>@图{ref.index + 1}</b>
                <span>{CANVAS_ASSET_ROLE_LABELS[ref.node.assetRole || 'other']}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="canvas-composer-toolbar">
        <div className="canvas-composer-controls">
          <select
            aria-label="生图配置"
            className="canvas-composer-select is-profile"
            value={resolvedProfileId}
            disabled={!profiles.length}
            onChange={(event) => props.onProfileChange(event.target.value)}
          >
            {!profiles.length && <option value="">暂无生图配置</option>}
            {profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name}{isPoolBuild && profile.id === POOL_PROFILE_ID ? '' : ` · ${profile.model}`}
              </option>
            ))}
          </select>

          {isSitePoolProfile && poolModels.length > 0 && (
            <select
              aria-label="账号池生图模型"
              className="canvas-composer-select"
              value={props.poolModel || poolModels[0]}
              onChange={(event) => props.onPoolModelChange(event.target.value)}
            >
              {poolModels.map((model) => (
                <option key={model} value={model}>{model}</option>
              ))}
            </select>
          )}

          <select
            aria-label="画面比例"
            className="canvas-composer-select"
            value={props.size}
            onChange={(event) => props.onSizeChange(event.target.value)}
          >
            {SIZE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>

          <select
            aria-label="画面质量"
            className="canvas-composer-select"
            value={props.quality}
            onChange={(event) => props.onQualityChange(event.target.value as TaskParams['quality'])}
          >
            {QUALITY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>

          <select
            aria-label="生成数量"
            className="canvas-composer-select"
            value={props.count}
            onChange={(event) => props.onCountChange(Number(event.target.value) || 1)}
          >
            {[1, 2, 3, 4].map((num) => (
              <option key={num} value={num}>{num} 张</option>
            ))}
          </select>

          <button
            type="button"
            className="canvas-composer-tool-btn"
            title="打开提示词词库"
            onClick={props.onOpenPromptLibrary}
          >
            词库
          </button>

          {textProfiles.length > 0 && (
            <button
              type="button"
              className="canvas-composer-tool-btn"
              title="使用 AI 润色当前提示词"
              disabled={!props.prompt.trim() || props.rewriting}
              onClick={() => props.onRewritePrompt(rewriteProfileId)}
            >
              {props.rewriting ? '润色中…' : 'AI 润色'}
            </button>
          )}
        </div>

        <button
          type="button"
          className="canvas-composer-submit"
          disabled={props.submitting || !profiles.length || !props.canSubmit}
          onClick={props.onSubmit}
        >
          <CanvasIcon name="sparkles" size={14} />
          <span>{submitLabel}</span>
        </button>
      </div>
    </section>
  )
})
