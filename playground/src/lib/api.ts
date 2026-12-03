import { getActiveApiProfile, getCustomProviderDefinition } from './apiProfiles'
import { callFalAiImageApi } from './falAiImageApi'
import { callOpenAICompatibleImageApi } from './openaiCompatibleImageApi'
import type { CallApiOptions, CallApiResult } from './imageApiShared'
import { directImageReporter } from './directUsage'

export type { CallApiOptions, CallApiResult } from './imageApiShared'
export { normalizeBaseUrl } from './devProxy'

export async function callImageApi(opts: CallApiOptions): Promise<CallApiResult> {
  opts.signal?.throwIfAborted()
  const profile = getActiveApiProfile(opts.settings)
  const report = directImageReporter(profile)
  try {
    const result = profile.provider === 'fal'
      ? await callFalAiImageApi(opts, profile)
      : await callOpenAICompatibleImageApi(opts, profile, getCustomProviderDefinition(opts.settings, profile.provider))
    opts.signal?.throwIfAborted()
    const imageCount = result.images.length
    const incomplete = Boolean(result.failedRequests?.length) || imageCount < opts.params.n
    report?.(imageCount ? (incomplete ? 'partial' : 'success') : 'failed', imageCount)
    return result
  } catch (error) {
    report?.(opts.signal?.aborted ? 'cancelled' : 'failed', 0)
    throw error
  }
}
