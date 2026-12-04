import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useCloseOnEscape } from '../../hooks/useCloseOnEscape'
import { usePreventBackgroundScroll } from '../../hooks/usePreventBackgroundScroll'
import type { SmartCompareSource } from '../../lib/canvasWorkflow'
import { downloadImageIds } from '../../lib/downloadImages'
import { ensureImageCached, getCachedImage } from '../../lib/imageCache'
import { useStore } from '../../store'
import { ComparisonSlider } from '../ComparisonSlider'
import { CanvasIcon } from './CanvasIcon'

interface CanvasCompareModalProps {
  afterImageId: string
  afterLabel?: string
  sources: SmartCompareSource[]
  onClose: () => void
}

export function CanvasCompareModal({
  afterImageId,
  afterLabel = '生成结果',
  sources,
  onClose,
}: CanvasCompareModalProps) {
  useCloseOnEscape(true, onClose)
  usePreventBackgroundScroll(true)

  const [selectedSourceId, setSelectedSourceId] = useState(sources[0]?.imageId || '')
  const [afterSrc, setAfterSrc] = useState(() => getCachedImage(afterImageId) || '')
  const [beforeSrc, setBeforeSrc] = useState(() => (selectedSourceId ? getCachedImage(selectedSourceId) || '' : ''))
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null)
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1200,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }))

  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!sources.some((s) => s.imageId === selectedSourceId)) {
      setSelectedSourceId(sources[0]?.imageId || '')
    }
  }, [sources, selectedSourceId])

  useEffect(() => {
    let cancelled = false
    const cached = getCachedImage(afterImageId)
    if (cached) {
      setAfterSrc(cached)
    } else {
      void ensureImageCached(afterImageId).then((url) => {
        if (!cancelled && url) setAfterSrc(url)
      }).catch(() => {})
    }
    return () => { cancelled = true }
  }, [afterImageId])

  useEffect(() => {
    if (!selectedSourceId) {
      setBeforeSrc('')
      return
    }
    let cancelled = false
    const cached = getCachedImage(selectedSourceId)
    if (cached) {
      setBeforeSrc(cached)
    } else {
      void ensureImageCached(selectedSourceId).then((url) => {
        if (!cancelled && url) setBeforeSrc(url)
      }).catch(() => {})
    }
    return () => { cancelled = true }
  }, [selectedSourceId])

  useEffect(() => {
    if (!afterSrc) return
    let cancelled = false
    const img = new Image()
    img.onload = () => {
      if (!cancelled && img.naturalWidth > 0 && img.naturalHeight > 0) {
        setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight })
      }
    }
    img.src = afterSrc
    return () => { cancelled = true }
  }, [afterSrc])

  const stageSize = useMemo(() => {
    const maxW = Math.min(960, Math.max(280, viewport.width - 72))
    const maxH = Math.min(680, Math.max(240, viewport.height - 210))
    const w = naturalSize?.width ?? 1
    const h = naturalSize?.height ?? 1
    const scale = Math.min(maxW / w, maxH / h)
    return {
      width: Math.max(240, Math.round(w * scale)),
      height: Math.max(200, Math.round(h * scale)),
    }
  }, [naturalSize, viewport.height, viewport.width])

  const activeSource = sources.find((s) => s.imageId === selectedSourceId) ?? sources[0]

  return createPortal(
    <div
      className="canvas-compare-backdrop"
      data-canvas-ui
      role="dialog"
      aria-modal="true"
      aria-label="原图与生成结果对比"
      onClick={onClose}
    >
      <section className="canvas-compare-dialog" onClick={(event) => event.stopPropagation()}>
        <header>
          <div>
            <strong>对比原图</strong>
            <span>左右拖动滑块查看前后细节变化</span>
          </div>
          <div className="canvas-compare-head-actions">
            <button
              type="button"
              onClick={() => {
                void downloadImageIds([afterImageId], afterLabel).then((res) => {
                  if (res.failCount) useStore.getState().showToast('图片下载失败', 'error')
                })
              }}
            >
              <CanvasIcon name="download" size={14} />
              <span>下载结果</span>
            </button>
            <button type="button" className="is-close" aria-label="关闭对比" onClick={onClose}>
              <CanvasIcon name="close" size={16} />
            </button>
          </div>
        </header>

        <div className="canvas-compare-stage">
          {beforeSrc && afterSrc ? (
            <ComparisonSlider
              beforeSrc={beforeSrc}
              afterSrc={afterSrc}
              beforeLabel={activeSource?.label || '原图'}
              afterLabel={afterLabel}
              width={stageSize.width}
              height={stageSize.height}
            />
          ) : (
            <div className="canvas-compare-loading">正在加载对比图片…</div>
          )}
        </div>

        {sources.length > 1 && (
          <footer className="canvas-compare-sources">
            <span>选择对比原图：</span>
            {sources.map((source) => (
              <button
                key={source.id}
                type="button"
                className={source.imageId === activeSource?.imageId ? 'active' : ''}
                onClick={() => setSelectedSourceId(source.imageId)}
              >
                {source.label}
              </button>
            ))}
          </footer>
        )}
      </section>
    </div>,
    document.body,
  )
}
