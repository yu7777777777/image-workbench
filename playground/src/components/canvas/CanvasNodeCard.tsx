import { memo, useEffect, useState } from 'react'
import type { CanvasNode } from '../../types'
import { useStore } from '../../store'
import {
  ensureImageCached,
  ensureImageThumbnailCached,
  getCachedImage,
  getCachedThumbnailUrl,
  subscribeImageThumbnail,
} from '../../lib/imageCache'
import { isAgentTextApiProfile } from '../../lib/apiProfiles'
import { CANVAS_ASSET_ROLE_LABELS } from '../../lib/canvasWorkflow'
import { CanvasIcon } from './CanvasIcon'

interface CanvasNodeCardProps {
  node: CanvasNode
  isSelected: boolean
  isPinnedRef?: boolean
  isWireTarget?: boolean
  wiringPickMode?: boolean
  preferFullRes?: boolean
  composerRefIndex?: number
  onPointerDown: (event: React.PointerEvent, nodeId: string) => void
  onResizeStart: (event: React.PointerEvent, nodeId: string) => void
  onDoubleClick: (nodeId: string) => void
  onMenu: (event: React.MouseEvent, nodeId: string) => void
  onToggleRef?: (nodeId: string) => void
  onPortPointerDown?: (event: React.PointerEvent, nodeId: string) => void
  onRemove?: (nodeId: string) => void
  onRetry?: (node: CanvasNode) => void
  onPromptLibrary?: (nodeId: string) => void
  onPromptRewrite?: (nodeId: string, profileId: string) => void
  promptRewriteBusy?: boolean
  onAdoptLegacyGeneration?: (node: CanvasNode) => void
  onConvertLegacyToText?: (node: CanvasNode) => void
}

export const CanvasNodeCard = memo(function CanvasNodeCard(props: CanvasNodeCardProps) {
  const { node } = props
  const task = useStore((state) => (node.taskId ? state.tasks.find((item) => item.id === node.taskId) : undefined))
  const streamPreview = useStore((state) => (node.taskId ? state.streamPreviews[node.taskId] || '' : ''))
  const settings = useStore((state) => (node.type === 'text' ? state.settings : null))
  const patch = useStore((state) => state.updateCanvasNode)
  const imageId = node.imageId || task?.outputImages[node.outputIndex ?? 0]
  const [imageUrl, setImageUrl] = useState(() =>
    imageId
      ? props.preferFullRes
        ? getCachedImage(imageId) || getCachedThumbnailUrl(imageId) || ''
        : getCachedThumbnailUrl(imageId) || getCachedImage(imageId) || ''
      : node.imageUrl || '',
  )

  useEffect(() => {
    let cancelled = false
    if (imageId) {
      if (props.preferFullRes) {
        const cachedFull = getCachedImage(imageId)
        if (cachedFull) {
          setImageUrl(cachedFull)
          return () => { cancelled = true }
        }
        const existingThumb = getCachedThumbnailUrl(imageId)
        if (existingThumb) setImageUrl((prev) => prev || existingThumb)
        void ensureImageCached(imageId)
          .then((url) => {
            if (!cancelled && url) setImageUrl(url)
          })
          .catch(() => {})
        return () => { cancelled = true }
      }

      const cachedThumb = getCachedThumbnailUrl(imageId)
      if (cachedThumb) {
        setImageUrl(cachedThumb)
        return () => { cancelled = true }
      }
      const fallbackFull = getCachedImage(imageId) || ''
      setImageUrl(fallbackFull)
      const unsubscribe = subscribeImageThumbnail(imageId, (thumb) => {
        if (!cancelled && thumb.dataUrl) setImageUrl(thumb.dataUrl)
      })
      void ensureImageThumbnailCached(imageId)
        .then((thumb) => {
          if (cancelled) return
          if (thumb?.dataUrl) {
            setImageUrl(thumb.dataUrl)
            return
          }
          if (!fallbackFull) {
            return ensureImageCached(imageId).then((url) => {
              if (!cancelled && url) setImageUrl((prev) => prev || url)
            })
          }
        })
        .catch(() => {
          if (!cancelled && !fallbackFull) {
            void ensureImageCached(imageId)
              .then((url) => {
                if (!cancelled && url) setImageUrl((prev) => prev || url)
              })
              .catch(() => {})
          }
        })
      return () => {
        cancelled = true
        unsubscribe()
      }
    }
    setImageUrl(node.imageUrl || '')
    return () => { cancelled = true }
  }, [imageId, node.imageUrl, props.preferFullRes])

  const isText = node.type === 'text'
  const isLegacyGeneration = node.type === 'generation'
  const isRunning = !isText && !isLegacyGeneration && task?.status === 'running' && !imageId
  const isError = !isText && !isLegacyGeneration && task?.status === 'error' && !imageId
  const title = node.label || (isText ? '提示词便签' : isLegacyGeneration ? '旧版生成节点' : '画布图片')
  const textProfiles = isText && settings ? settings.profiles.filter((profile) => isAgentTextApiProfile(profile)) : []
  const [rewriteProfileId, setRewriteProfileId] = useState(settings?.agentTextProfileId || textProfiles[0]?.id || '')
  const hasPrompt = Boolean(node.prompt?.trim())
  const commentCount = node.comments?.length ?? 0
  const roleLabel = node.assetRole && node.assetRole !== 'other' ? CANVAS_ASSET_ROLE_LABELS[node.assetRole] : ''
  const displaySrc = imageUrl || (isRunning && streamPreview ? streamPreview : '')
  const refActive = props.composerRefIndex !== undefined || Boolean(props.isPinnedRef)

  return (
    <article
      className={`canvas-node ${props.isSelected ? 'is-selected' : ''} ${props.isPinnedRef ? 'is-pinned-ref' : ''} ${props.isWireTarget ? 'is-wire-target' : ''} ${isText ? 'is-text-node' : isLegacyGeneration ? 'is-legacy-generation' : 'is-media-node'} ${isRunning ? 'is-running' : ''} ${isError ? 'is-error' : ''}`}
      style={{
        left: node.position.x,
        top: node.position.y,
        width: node.width,
        height: node.height,
        zIndex: props.isSelected ? node.zIndex + 1000 : node.zIndex,
      }}
      data-canvas-node={node.id}
      onPointerDown={(event) => props.onPointerDown(event, node.id)}
      onContextMenu={(event) => {
        if (!(event.target as Element).closest('input,textarea,select,[contenteditable]')) {
          props.onMenu(event, node.id)
        }
      }}
      onDoubleClick={(event) => {
        if (!(event.target as Element).closest('button,input,textarea,select')) {
          props.onDoubleClick(node.id)
        }
      }}
    >
      {isText ? (
        <div className="canvas-note-shell">
          <header className="canvas-note-header">
            <span className="canvas-note-title">
              <CanvasIcon name="text" size={14} />
              <span>{title}</span>
              {node.locked && (
                <span className="canvas-note-lock-pill" title="已锁定（只读且不可拖拽/删除）">
                  <CanvasIcon name="lock" size={11} />
                </span>
              )}
            </span>
            <div className="canvas-note-actions" data-canvas-ui>
              {props.onToggleRef && (
                <button
                  type="button"
                  className={`canvas-note-ref-btn ${refActive ? 'is-active' : ''}`}
                  title={props.isPinnedRef ? '移出本次参考' : '加入本次生成参考'}
                  onClick={() => props.onToggleRef?.(node.id)}
                >
                  {props.isPinnedRef ? '已关联' : '+ 参考'}
                </button>
              )}
              <button type="button" onClick={() => props.onPromptLibrary?.(node.id)}>词库</button>
              {textProfiles.length > 0 && (
                <button
                  type="button"
                  disabled={!hasPrompt || props.promptRewriteBusy || Boolean(node.locked)}
                  onClick={() => props.onPromptRewrite?.(node.id, rewriteProfileId || textProfiles[0]?.id || '')}
                >
                  {props.promptRewriteBusy ? '润色中…' : 'AI 润色'}
                </button>
              )}
              <button
                type="button"
                className="canvas-note-more"
                aria-label={`${title}节点菜单`}
                title="节点菜单"
                onClick={(event) => props.onMenu(event, node.id)}
              >
                ···
              </button>
            </div>
          </header>
          <textarea
            aria-label="提示词节点内容"
            className="canvas-note-textarea"
            readOnly={Boolean(node.locked)}
            placeholder="写下可复用的画面描述，加入参考后将自动带入下方创作框…"
            value={node.prompt ?? ''}
            onChange={(event) => patch(node.id, { prompt: event.target.value })}
          />
          {textProfiles.length > 1 && (
            <div className="canvas-note-footer" data-canvas-ui>
              <select
                aria-label="润色模型"
                disabled={Boolean(node.locked)}
                value={rewriteProfileId}
                onChange={(event) => setRewriteProfileId(event.target.value)}
              >
                {textProfiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name} · {profile.model}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      ) : isLegacyGeneration ? (
        <div className="canvas-legacy-card">
          <header className="canvas-note-header">
            <span className="canvas-note-title">
              <CanvasIcon name="generate" size={14} />
              <span>{title}</span>
            </span>
            <button
              type="button"
              className="canvas-note-more"
              aria-label={`${title}节点菜单`}
              onClick={(event) => props.onMenu(event, node.id)}
            >
              ···
            </button>
          </header>
          <p className="canvas-legacy-prompt">{node.prompt?.trim() || '（旧版生成节点无提示词）'}</p>
          <div className="canvas-legacy-actions" data-canvas-ui>
            <button
              type="button"
              className="canvas-legacy-adopt"
              onClick={() => props.onAdoptLegacyGeneration?.(node)}
            >
              <CanvasIcon name="sparkles" size={14} />
              <span>移入创作框并移除旧卡</span>
            </button>
            {props.onConvertLegacyToText && (
              <button
                type="button"
                className="canvas-legacy-convert"
                onClick={() => props.onConvertLegacyToText?.(node)}
              >
                转为便签
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="canvas-media-frame" title={displaySrc ? (props.wiringPickMode ? '点击加入或移出本次融合参考' : '双击大图预览') : undefined}>
          {displaySrc ? (
            <img
              src={displaySrc}
              alt={title}
              draggable={false}
              decoding="async"
              data-image-id={imageId}
            />
          ) : isError ? (
            <div className="canvas-media-state is-error">
              <strong>生成失败</strong>
              <p title={task?.error || undefined}>{task?.error || '未知错误'}</p>
              <div className="canvas-media-state-actions" data-canvas-ui>
                {props.onRetry && (
                  <button type="button" onClick={() => props.onRetry?.(node)}>
                    重试
                  </button>
                )}
                {props.onRemove && (
                  <button type="button" className="is-danger" onClick={() => props.onRemove?.(node.id)}>
                    移除
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="canvas-media-state is-loading">
              <div className="canvas-loading-pulse" />
              <span>{isRunning ? '正在生成…' : '图片加载中…'}</span>
              {(node.label || task?.prompt) && (
                <small>{node.label || task?.prompt}</small>
              )}
              {isRunning && props.onRemove && (
                <button
                  type="button"
                  data-canvas-ui
                  className="canvas-media-running-remove"
                  title="从画布移除此占位卡片"
                  onClick={(event) => {
                    event.stopPropagation()
                    props.onRemove?.(node.id)
                  }}
                >
                  移除
                </button>
              )}
            </div>
          )}

          {isRunning && displaySrc && (
            <div className="canvas-streaming-overlay">
              <span className="canvas-streaming-pill">生成预览中…</span>
            </div>
          )}

          {!isRunning && !isError && props.onToggleRef && (
            <button
              type="button"
              data-canvas-ui
              className={`canvas-smart-ref-pill ${props.composerRefIndex !== undefined ? 'is-active' : ''}`}
              title={
                props.composerRefIndex !== undefined
                  ? `已加入参考（@图${props.composerRefIndex + 1}），点击移出`
                  : '加入下方创作框作为参考图'
              }
              onClick={(event) => {
                event.stopPropagation()
                props.onToggleRef?.(node.id)
              }}
            >
              {props.composerRefIndex !== undefined ? (
                <>
                  <span>@图{props.composerRefIndex + 1}</span>
                  <span className="canvas-smart-ref-x" aria-hidden="true">×</span>
                </>
              ) : (
                <span>+ 参考</span>
              )}
            </button>
          )}

          {node.locked && (
            <span className="canvas-smart-lock-badge" title="位置已锁定">
              <CanvasIcon name="lock" size={12} />
            </span>
          )}

          {(Boolean(node.maskImageId) || commentCount > 0 || Boolean(roleLabel) || node.assetEnabled === false) && (
            <div className="canvas-smart-meta-pills">
              {node.assetEnabled === false && <span className="is-muted">不参与生成</span>}
              {roleLabel && <span>{roleLabel}</span>}
              {node.maskImageId && <span className="is-accent">已涂遮罩</span>}
              {commentCount > 0 && <span className="is-accent">{commentCount} 处标注</span>}
            </div>
          )}
        </div>
      )}

      {!isLegacyGeneration && !isRunning && !isError && (
        <>
          {props.isWireTarget && <span className="canvas-node-port-in" aria-hidden="true" />}
          {props.onPortPointerDown && (
            <button
              type="button"
              className="canvas-node-port is-output"
              data-canvas-ui
              aria-label="连线或衍生下一步"
              title="拖动连线融合其他素材，或点击选择下一步工作流"
              onPointerDown={(event) => props.onPortPointerDown?.(event, node.id)}
            >
              <CanvasIcon name="plus" size={13} />
            </button>
          )}
        </>
      )}

      {!node.locked && (
        <button
          type="button"
          className="canvas-node-resize"
          data-canvas-ui
          aria-label="调整节点大小"
          title={isText ? '拖动调整大小' : '按比例缩放（按住 Shift 自由调整）'}
          onPointerDown={(event) => props.onResizeStart(event, node.id)}
        />
      )}
    </article>
  )
})
