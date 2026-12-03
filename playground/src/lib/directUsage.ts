import type { ApiProfile } from '../types'
import { normalizeBaseUrl, POOL_SESSION_KEY, shouldUseApiProxy } from './devProxy'
import { createLocalId } from './id'
import { getWorkbenchOwner } from './workbenchOwner'

type ResultStatus = 'success' | 'partial' | 'failed' | 'cancelled'

export function directImageReporter(profile: ApiProfile) {
  if (import.meta.env.VITE_ACCOUNT_POOL !== 'true' || typeof window === 'undefined') return undefined
  const owner = getWorkbenchOwner()
  const base = normalizeBaseUrl(profile.baseUrl)
  if (!owner || !base || profile.apiKey === POOL_SESSION_KEY || shouldUseApiProxy(profile.apiProxy)) return undefined
  try {
    if (new URL(base).origin === window.location.origin) return undefined
  } catch {
    return undefined
  }
  const id = createLocalId('usage')
  const provider = profile.provider === 'fal' || profile.provider === 'openai' ? profile.provider : 'custom'

  return (status: ResultStatus, count: number) => {
    if (getWorkbenchOwner() !== owner) return
    void window.fetch('/api/analytics/me/browser-image-calls', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${POOL_SESSION_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, provider, status, images: Math.min(100, count) }),
      keepalive: true,
      redirect: 'error',
    }).catch(() => undefined)
  }
}
