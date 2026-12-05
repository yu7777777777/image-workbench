import { useEffect, useRef, useState } from 'react'
import { fetchCreativeCover, type CreativeItem } from '../lib/creativeLibrary'

export function useCreativeCoverThumbnail({ id, has_cover: hasCover, updated_at: revision }: CreativeItem) {
  const previewRef = useRef<HTMLButtonElement>(null)
  const [src, setSrc] = useState('')

  useEffect(() => {
    setSrc('')
    const target = previewRef.current
    if (!hasCover || !target) return

    const controller = new AbortController()
    let objectUrl = ''
    let observer: IntersectionObserver | undefined
    const load = () => {
      void fetchCreativeCover(id, controller.signal, true, revision).then((image) => {
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(image)
        setSrc(objectUrl)
      }).catch(() => {})
    }

    if (typeof IntersectionObserver === 'undefined') {
      load()
    } else {
      observer = new IntersectionObserver((entries) => {
        if (!entries.some(({ isIntersecting }) => isIntersecting)) return
        observer?.disconnect()
        load()
      }, { rootMargin: '160px 0px' })
      observer.observe(target)
    }

    return () => {
      observer?.disconnect()
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [id, hasCover, revision])

  return { previewRef, src }
}
