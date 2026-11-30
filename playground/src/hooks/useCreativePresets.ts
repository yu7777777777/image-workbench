import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchCreative, normalizeCreativeTags, type CreativeItem } from '../lib/creativeLibrary'

type PresetResult = { status: 'loading' | 'ready' | 'error'; items: CreativeItem[] }

export function useCreativePresets(kind: CreativeItem['kind'] | null) {
  const [result, setResult] = useState<PresetResult>({ status: 'loading', items: [] })
  const [attempt, setAttempt] = useState(0)
  const hasLoadedRef = useRef(false)

  const refresh = useCallback(() => {
    setAttempt((value) => value + 1)
  }, [])

  useEffect(() => {
    hasLoadedRef.current = false
  }, [kind])

  useEffect(() => {
    if (!kind) return
    const controller = new AbortController()
    if (!hasLoadedRef.current) {
      setResult({ status: 'loading', items: [] })
    }
    void fetchCreative<{ items: CreativeItem[] }>(`?kind=${kind}&favorites_only=true`, controller.signal)
      .then(({ items }) => {
        if (controller.signal.aborted) return
        hasLoadedRef.current = true
        setResult({
          status: 'ready',
          items: items.map((item) => ({ ...item, tags: normalizeCreativeTags(item.tags) })),
        })
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ status: 'error', items: [] })
      })
    return () => controller.abort()
  }, [kind, attempt])

  useEffect(() => {
    if (!kind) return
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      if (event.data?.type === 'creative-favorites-sync') {
        refresh()
      }
    }
    const handleFocus = () => refresh()
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('message', handleMessage)
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('message', handleMessage)
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [kind, refresh])

  return { ...result, retry: refresh, refresh }
}
