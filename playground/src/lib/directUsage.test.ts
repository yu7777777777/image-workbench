import { afterEach, expect, it, vi } from 'vitest'
import { createDefaultOpenAIProfile } from './apiProfiles'
import { directImageReporter } from './directUsage'
import { setWorkbenchOwner } from './workbenchOwner'

afterEach(() => {
  setWorkbenchOwner('')
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('reports only bounded personal image metadata and drops a result after the viewer changes', () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('window', { fetch, location: { origin: 'http://test-site.example' } })
  vi.stubEnv('VITE_ACCOUNT_POOL', 'true')
  setWorkbenchOwner('user:a')
  const profile = createDefaultOpenAIProfile({ baseUrl: 'https://example-provider.test/v1', apiKey: 'private-provider-key' })
  const report = directImageReporter(profile)
  expect(report).toBeDefined()
  report?.('partial', 2)
  expect(fetch).toHaveBeenCalledOnce()
  const [target, request] = fetch.mock.calls[0]
  expect(target).toBe('/api/analytics/me/browser-image-calls')
  expect(JSON.parse(request.body)).toEqual({ id: expect.any(String), provider: 'openai', status: 'partial', images: 2 })
  expect(request.body).not.toContain('provider.test')
  expect(request.body).not.toContain('private-provider-key')
  setWorkbenchOwner('user:b')
  report?.('partial', 2)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(directImageReporter({ ...profile, baseUrl: 'http://test-site.example/v1/workbench/shared/m' })).toBeUndefined()
})
