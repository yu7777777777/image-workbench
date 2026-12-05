import { POOL_KEY } from './accountPool'

export const MAX_CREATIVE_TITLE_LENGTH = 60
export const MAX_CREATIVE_CONTENT_LENGTH = 16_000
export const MAX_CREATIVE_EXAMPLES = 6
export const MAX_CREATIVE_TAGS = 10
export const MAX_CREATIVE_TAG_LENGTH = 16

const CLIENT_COMPRESS_THRESHOLD_BYTES = 4 * 1024 * 1024
const CLIENT_COMPRESS_MAX_SIDE = 1600
const CLIENT_COMPRESS_TARGET_BYTES = 3.5 * 1024 * 1024
const SUPPORTED_UPLOAD_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

export type AssetCategory = 'model' | 'scene' | 'product' | 'style'

export const ASSET_CATEGORY_OPTIONS: ReadonlyArray<{ value: AssetCategory; label: string }> = [
  { value: 'model', label: '角色·模特' },
  { value: 'scene', label: '场景·背景' },
  { value: 'product', label: '商品·道具' },
  { value: 'style', label: '风格·色调' },
]

export function getAssetCategoryLabel(category?: string | null): string {
  return ASSET_CATEGORY_OPTIONS.find((item) => item.value === category)?.label || ''
}

export interface CreativeItem {
  id: string
  updated_at?: string
  title: string
  display_title: string
  content: string
  kind: 'prompt' | 'skill' | 'asset'
  asset_category?: AssetCategory | ''
  example_ids?: string[]
  tags?: string[]
  has_cover: boolean
  is_favorite: boolean
}

export type CanvasCreativeTransfer = {
  item: CreativeItem
  ref?: string
  includeText?: boolean
  signal: AbortSignal
  finish: () => void
}

export interface CreateCreativeItemPayload {
  kind: 'prompt' | 'asset'
  asset_category?: AssetCategory
  title: string
  content: string
  tags: string[]
  examples: Array<{ data: string }>
}

export interface CreateCreativePromptPayload {
  title: string
  content: string
  tags: string[]
  examples: Array<{ data: string }>
}

export function normalizeCreativeTags(tags?: string[]): string[] {
  return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0) : []
}

export function normalizeCreativeTag(raw: string): string {
  return raw.trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim()
}

export function parseCreativeTagDraft(existing: string[], draft: string): { tags: string[]; error?: string } {
  const parts = draft.split(/[,，\n]/).map(normalizeCreativeTag).filter(Boolean)
  const next = [...existing]
  for (const part of parts) {
    if (part.length > MAX_CREATIVE_TAG_LENGTH) {
      return { tags: existing, error: `单个标签最多 ${MAX_CREATIVE_TAG_LENGTH} 个字符` }
    }
    if (next.some((tag) => tag.toLocaleLowerCase() === part.toLocaleLowerCase())) continue
    if (next.length >= MAX_CREATIVE_TAGS) {
      return { tags: existing, error: `每条最多添加 ${MAX_CREATIVE_TAGS} 个标签` }
    }
    next.push(part)
  }
  return { tags: next }
}

export function extractSuggestedCreativeTags(items: CreativeItem[], limit = 12): string[] {
  const counts = new Map<string, { tag: string; count: number }>()
  for (const item of items) {
    for (const tag of normalizeCreativeTags(item.tags)) {
      const normalized = normalizeCreativeTag(tag)
      if (!normalized) continue
      const key = normalized.toLocaleLowerCase()
      const existing = counts.get(key)
      if (existing) existing.count += 1
      else counts.set(key, { tag: normalized, count: 1 })
    }
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hans-CN'))
    .slice(0, limit)
    .map((entry) => entry.tag)
}

export function extractBase64FromDataUrl(dataUrl: string): { mimeType: string; base64: string } {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim())
  if (!match) {
    throw new Error('图片格式无效，无法读取示例图数据')
  }
  const mimeType = match[1].toLowerCase()
  const base64 = match[2].replace(/\s+/g, '')
  if (!base64) {
    throw new Error('图片数据为空，无法上传示例图')
  }
  return { mimeType, base64 }
}

function readBlobAsBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const commaIndex = result.indexOf(',')
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : '')
    }
    reader.onerror = () => reject(new Error('读取示例图失败'))
    reader.readAsDataURL(blob)
  })
}

async function decodeImageFromDataUrl(
  dataUrl: string,
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image()
    element.onload = () => resolve(element)
    element.onerror = () => reject(new Error('解码示例图失败'))
    element.src = dataUrl
  })
  return {
    source: img,
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
    cleanup: () => {},
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mimeType, quality))
}

export async function prepareCreativeImageUploadData(dataUrl: string): Promise<string> {
  const { mimeType, base64 } = extractBase64FromDataUrl(dataUrl)
  const estimatedBytes = Math.floor((base64.length * 3) / 4)
  if (estimatedBytes <= CLIENT_COMPRESS_THRESHOLD_BYTES && SUPPORTED_UPLOAD_MIME_TYPES.has(mimeType)) {
    return base64
  }

  try {
    const { source, width, height, cleanup } = await decodeImageFromDataUrl(dataUrl)
    try {
      const longest = Math.max(width, height, 1)
      const scale = longest > CLIENT_COMPRESS_MAX_SIDE ? CLIENT_COMPRESS_MAX_SIDE / longest : 1
      const targetWidth = Math.max(1, Math.round(width * scale))
      const targetHeight = Math.max(1, Math.round(height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = targetWidth
      canvas.height = targetHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        if (SUPPORTED_UPLOAD_MIME_TYPES.has(mimeType)) return base64
        throw new Error('当前浏览器不支持转换此图片格式')
      }
      ctx.drawImage(source, 0, 0, targetWidth, targetHeight)

      let bestBlob: Blob | null = null
      for (const targetMime of ['image/webp', 'image/jpeg']) {
        for (const quality of [0.86, 0.74, 0.62]) {
          const blob = await canvasToBlob(canvas, targetMime, quality)
          if (!blob) continue
          if (!bestBlob || blob.size < bestBlob.size) bestBlob = blob
          if (blob.size <= CLIENT_COMPRESS_TARGET_BYTES) {
            return readBlobAsBase64(blob)
          }
        }
        if (bestBlob && bestBlob.size < estimatedBytes) break
      }
      if (bestBlob) {
        return readBlobAsBase64(bestBlob)
      }
    } finally {
      cleanup()
    }
  } catch (err) {
    if (SUPPORTED_UPLOAD_MIME_TYPES.has(mimeType)) return base64
    throw err instanceof Error ? err : new Error('处理示例图失败')
  }

  if (SUPPORTED_UPLOAD_MIME_TYPES.has(mimeType)) return base64
  throw new Error('处理示例图失败')
}

async function extractCreativeErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const payload = await response.json() as {
      error?: unknown
      detail?: unknown
    } | null
    if (payload && typeof payload === 'object') {
      if (typeof payload.detail === 'string' && payload.detail.trim()) return payload.detail.trim()
      if (payload.detail && typeof payload.detail === 'object' && !Array.isArray(payload.detail)) {
        const detailError = (payload.detail as { error?: unknown }).error
        if (typeof detailError === 'string' && detailError.trim()) return detailError.trim()
      }
      if (Array.isArray(payload.detail)) {
        const firstMsg = (payload.detail[0] as { msg?: unknown } | undefined)?.msg
        if (typeof firstMsg === 'string' && firstMsg.trim()) return firstMsg.trim()
      }
      if (typeof payload.error === 'string' && payload.error.trim()) return payload.error.trim()
    }
  } catch {
    // 非 JSON 响应回退默认提示
  }
  return fallback
}

export async function fetchCreative<T>(suffix: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/creative${suffix}`, {
    signal,
    cache: 'no-store',
    headers: { Authorization: `Bearer ${POOL_KEY}` },
  })
  if (response.status === 404) throw new Error('此条目已删除或不存在')
  if (!response.ok) throw new Error('未能读取创意广场条目')
  return response.json()
}

export async function fetchCreativeCover(id: string, signal: AbortSignal, thumbnail = false, revision?: string): Promise<Blob> {
  const params = new URLSearchParams()
  if (thumbnail) {
    params.set('thumbnail', 'true')
    if (revision) params.set('revision', revision)
  }
  const query = params.toString()
  const response = await fetch(`/api/creative/${id}/cover${query ? `?${query}` : ''}`, {
    signal,
    headers: { Authorization: `Bearer ${POOL_KEY}` },
  })
  if (!response.ok) throw new Error('示例图读取失败')
  return response.blob()
}

export async function fetchCreativeExample(itemId: string, exampleId: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(`/api/creative/${itemId}/examples/${exampleId}`, {
    signal,
    headers: { Authorization: `Bearer ${POOL_KEY}` },
  })
  if (!response.ok) throw new Error('示例图读取失败')
  return response.blob()
}

export async function fetchCreativeItemImages(
  item: CreativeItem,
  ref: string | undefined,
  signal: AbortSignal,
): Promise<Blob[]> {
  const exampleIds = Array.isArray(item.example_ids) ? item.example_ids.filter(Boolean) : []
  if (ref && /^[0-9a-f-]{36}$/i.test(ref)) {
    return [await fetchCreativeExample(item.id, ref, signal)]
  }
  if (ref === 'all' || (item.kind === 'asset' && !ref)) {
    if (exampleIds.length > 0) {
      return Promise.all(
        exampleIds.slice(0, MAX_CREATIVE_EXAMPLES).map((exampleId) => fetchCreativeExample(item.id, exampleId, signal)),
      )
    }
    if (item.has_cover) return [await fetchCreativeCover(item.id, signal)]
    return []
  }
  if (ref === 'cover') {
    if (item.has_cover) return [await fetchCreativeCover(item.id, signal)]
    if (exampleIds.length > 0) return [await fetchCreativeExample(item.id, exampleIds[0], signal)]
  }
  return []
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片数据失败'))
    reader.readAsDataURL(blob)
  })
}

export async function createCreativeItem(
  payload: CreateCreativeItemPayload,
  signal?: AbortSignal,
): Promise<CreativeItem> {
  const response = await fetch('/api/creative', {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${POOL_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      kind: payload.kind,
      ...(payload.kind === 'asset' && payload.asset_category ? { asset_category: payload.asset_category } : {}),
      title: payload.title,
      content: payload.content,
      tags: payload.tags,
      examples: payload.examples,
    }),
  })
  if (!response.ok) {
    throw new Error(await extractCreativeErrorMessage(response, payload.kind === 'asset' ? '存入视觉资产失败' : '存入生图提示词失败'))
  }
  return response.json()
}

export async function createCreativePrompt(
  payload: CreateCreativePromptPayload,
  signal?: AbortSignal,
): Promise<CreativeItem> {
  return createCreativeItem({ kind: 'prompt', ...payload }, signal)
}

export async function setCreativeFavorite(
  id: string,
  favorite: boolean,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`/api/creative/${id}/favorite`, {
    method: 'PUT',
    signal,
    headers: {
      Authorization: `Bearer ${POOL_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ favorite }),
  })
  if (!response.ok) {
    throw new Error(await extractCreativeErrorMessage(response, '更新收藏状态失败'))
  }
}

export function appendCreativeText(draft: string, text: string) {
  return draft ? `${draft}\n\n${text}` : text
}
