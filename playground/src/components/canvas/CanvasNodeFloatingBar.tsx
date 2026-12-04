import { memo } from 'react'
import type { ImageAnnotatorBrushUsage, ImageAnnotatorMode } from '../ImageAnnotatorModal'
import { CanvasIcon } from './CanvasIcon'

export interface ScreenRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

interface CanvasNodeFloatingBarProps {
  rect: ScreenRect
  viewportWidth: number
  viewportHeight: number
  hasCompare: boolean
  canEdit: boolean
  locked?: boolean
  isPinnedRef?: boolean
  refLabel?: string
  canRegenerate?: boolean
  onToggleRef: () => void
  onRegenerate?: () => void
  onCompare: () => void
  onPreview: () => void
  onOpenEditor: (mode: ImageAnnotatorMode, brushUsage?: ImageAnnotatorBrushUsage) => void
  onDownload: () => void
  onRemove: () => void
}

export const CanvasNodeFloatingBar = memo(function CanvasNodeFloatingBar({
  rect,
  viewportWidth,
  viewportHeight,
  hasCompare,
  canEdit,
  locked,
  isPinnedRef,
  refLabel,
  canRegenerate,
  onToggleRef,
  onRegenerate,
  onCompare,
  onPreview,
  onOpenEditor,
  onDownload,
  onRemove,
}: CanvasNodeFloatingBarProps) {
  if (rect.right < 0 || rect.left > viewportWidth || rect.bottom < 0 || rect.top > viewportHeight) {
    return null
  }
  const centerX = rect.left + rect.width / 2
  const estHalfWidth = Math.min(340, Math.max(200, (viewportWidth - 24) / 2))
  const left = Math.max(estHalfWidth + 12, Math.min(viewportWidth - estHalfWidth - 12, centerX))
  const top = rect.top >= 64
    ? rect.top - 48
    : Math.min(viewportHeight - 190, rect.bottom + 10)

  return (
    <div
      className="canvas-floating-bar"
      data-canvas-ui
      role="toolbar"
      aria-label="图片快捷操作"
      style={{ left, top }}
    >
      <button
        type="button"
        className={isPinnedRef ? 'is-active' : ''}
        title={isPinnedRef ? '移出本次生成参考' : '加入下方创作框作为参考图'}
        onClick={onToggleRef}
      >
        <CanvasIcon name={isPinnedRef ? 'check' : 'plus'} size={14} />
        <span>{isPinnedRef ? (refLabel || '已参考') : '参考'}</span>
      </button>
      {canRegenerate && onRegenerate && (
        <button type="button" title="复用相同参考图与提示词再生成一版" onClick={onRegenerate}>
          <CanvasIcon name="refresh" size={14} />
          <span>再生成</span>
        </button>
      )}
      {hasCompare && (
        <button type="button" title="对比原图与生成结果" onClick={onCompare}>
          <CanvasIcon name="compare" size={15} />
          <span>对比</span>
        </button>
      )}
      <button type="button" title="放大预览（或双击图片）" onClick={onPreview}>
        <CanvasIcon name="preview" size={15} />
        <span>预览</span>
      </button>
      {canEdit && (
        <>
          <button type="button" title="裁剪与缩放" onClick={() => onOpenEditor('crop')}>
            <CanvasIcon name="crop" size={15} />
            <span>裁剪</span>
          </button>
          <button type="button" title="局部涂抹遮罩" onClick={() => onOpenEditor('brush', 'mask')}>
            <CanvasIcon name="mask" size={15} />
            <span>遮罩</span>
          </button>
          <button type="button" title="画笔涂鸦标注" onClick={() => onOpenEditor('brush', 'markup')}>
            <CanvasIcon name="brush" size={15} />
            <span>画笔</span>
          </button>
          <button type="button" title="添加点位评论标注" onClick={() => onOpenEditor('comment')}>
            <CanvasIcon name="comment" size={15} />
            <span>标注</span>
          </button>
          <button type="button" title="宫格切分" onClick={() => onOpenEditor('grid')}>
            <CanvasIcon name="grid" size={15} />
            <span>宫格</span>
          </button>
        </>
      )}
      <button type="button" title="下载图片" disabled={!canEdit} onClick={onDownload}>
        <CanvasIcon name="download" size={15} />
        <span>下载</span>
      </button>
      <i />
      <button
        type="button"
        className="is-danger"
        title={locked ? '已锁定，解锁后可删除' : '从画布移除 (Delete)'}
        disabled={locked}
        onClick={onRemove}
      >
        <CanvasIcon name="trash" size={15} />
      </button>
    </div>
  )
})
