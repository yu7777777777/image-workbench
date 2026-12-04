import type { CanvasNode, TaskRecord } from '../types'
import { getCanvasImageId } from './canvasWorkflow'
import type { CreativeItem } from './creativeLibrary'

export type CanvasInteractionMode = 'scroll' | 'zoom'

export const CANVAS_INTERACTION_MODE_KEY = 'canvas_wheel_mode_v2'
export const CANVAS_SHOW_EDGES_KEY = 'canvas_show_edges'
export const CANVAS_LIBRARY_DRAG_MIME = 'application/x-canvas-library-item'

export interface SnapRect {
  x: number
  y: number
  width: number
  height: number
}

export interface SnapGuide {
  axis: 'x' | 'y'
  pos: number
  from: number
  to: number
}

export interface TidyNodeInput {
  id: string
  position: { x: number; y: number }
  width: number
  height: number
}

export interface CanvasNodeGenerationInfo {
  prompt: string
  inherited: boolean
  kind?: 'generated' | 'inherited' | 'asset'
  model?: string
  size?: string
  quality?: string
}

export type CanvasLibraryDragPayload =
  | {
      kind: 'history'
      taskId: string
      imageId: string
      outputIndex: number
    }
  | {
      kind: 'creative-asset'
      item: CreativeItem
    }
  | {
      kind: 'canvas-node'
      nodeId: string
    }

export function loadCanvasShowEdges(): boolean {
  try {
    return window.localStorage.getItem(CANVAS_SHOW_EDGES_KEY) !== 'false'
  } catch {
    return true
  }
}

export function saveCanvasShowEdges(show: boolean): void {
  try {
    window.localStorage.setItem(CANVAS_SHOW_EDGES_KEY, show ? 'true' : 'false')
  } catch {
    // 忽略受限环境写入失败
  }
}

export function loadCanvasInteractionMode(): CanvasInteractionMode {
  try {
    const raw = window.localStorage.getItem(CANVAS_INTERACTION_MODE_KEY)
    return raw === 'zoom' ? 'zoom' : 'scroll'
  } catch {
    return 'scroll'
  }
}

export function saveCanvasInteractionMode(mode: CanvasInteractionMode): void {
  try {
    window.localStorage.setItem(CANVAS_INTERACTION_MODE_KEY, mode)
  } catch {
    // 忽略受限环境写入失败
  }
}

export function computeWheelGesture(
  mode: CanvasInteractionMode,
  input: {
    deltaX: number
    deltaY: number
    ctrlKey?: boolean
    metaKey?: boolean
    shiftKey?: boolean
  },
): { kind: 'zoom' } | { kind: 'pan'; dx: number; dy: number } {
  if (input.ctrlKey || input.metaKey || mode === 'zoom') {
    return { kind: 'zoom' }
  }
  if (input.shiftKey && input.deltaX === 0) {
    return { kind: 'pan', dx: -input.deltaY, dy: 0 }
  }
  return { kind: 'pan', dx: -input.deltaX, dy: -input.deltaY }
}

function readDirectGenerationInfo(
  node: CanvasNode,
  taskMap: Map<string, TaskRecord>,
  inherited: boolean,
): CanvasNodeGenerationInfo | null {
  const linkedTaskId = node.taskId || node.completedTaskId
  const task = linkedTaskId ? taskMap.get(linkedTaskId) : undefined
  const prompt = (node.prompt || task?.prompt || '').trim()
  if (!prompt) return null

  const actual =
    (node.imageId ? task?.actualParamsByImage?.[node.imageId] : undefined) ?? task?.actualParams
  const size = actual?.size ?? task?.params.size
  const quality = actual?.quality ?? task?.params.quality
  const model = task?.apiModel

  const kind: CanvasNodeGenerationInfo['kind'] = !inherited && !task && Boolean(node.assetRole)
    ? 'asset'
    : inherited
      ? 'inherited'
      : 'generated'

  return {
    prompt,
    inherited,
    kind,
    ...(model ? { model } : {}),
    ...(size ? { size } : {}),
    ...(quality ? { quality } : {}),
  }
}

export function resolveNodeGenerationInfo(
  node: CanvasNode,
  nodes: CanvasNode[],
  tasks: TaskRecord[],
): CanvasNodeGenerationInfo | null {
  if (node.type === 'text' || node.type === 'generation') return null
  const taskMap = new Map(tasks.map((t) => [t.id, t]))
  const direct = readDirectGenerationInfo(node, taskMap, false)
  if (direct) return direct

  const nodeMap = new Map(nodes.map((n) => [n.id, n]))
  const visited = new Set<string>([node.id])
  let frontier: Array<{ id: string; depth: number }> = [
    ...(node.sourceNodeIds ?? []).map((id) => ({ id, depth: 1 })),
    ...(node.parentNodeId ? [{ id: node.parentNodeId, depth: 1 }] : []),
  ]

  while (frontier.length > 0) {
    const nextFrontier: Array<{ id: string; depth: number }> = []
    for (const item of frontier) {
      if (visited.has(item.id) || item.depth > 3) continue
      visited.add(item.id)
      const parent = nodeMap.get(item.id)
      if (!parent) continue
      const info = readDirectGenerationInfo(parent, taskMap, true)
      if (info) return info
      if (item.depth < 3) {
        for (const grandId of [...(parent.sourceNodeIds ?? []), ...(parent.parentNodeId ? [parent.parentNodeId] : [])]) {
          if (!visited.has(grandId)) nextFrontier.push({ id: grandId, depth: item.depth + 1 })
        }
      }
    }
    frontier = nextFrontier
  }

  return null
}

export function resolveCanvasLineageSourceIds(
  source: { sourceNodeIds?: string[]; parentNodeId?: string; taskId?: string },
  canvasNodes: CanvasNode[],
  tasks: TaskRecord[],
): string[] {
  const existingIds = new Set(canvasNodes.map((n) => n.id))
  const seen = new Set<string>()
  const directIds: string[] = []

  for (const id of [...(source.sourceNodeIds ?? []), ...(source.parentNodeId ? [source.parentNodeId] : [])]) {
    if (existingIds.has(id) && !seen.has(id)) {
      seen.add(id)
      directIds.push(id)
    }
  }
  if (directIds.length > 0) return directIds

  if (!source.taskId) return []
  const task = tasks.find((t) => t.id === source.taskId)
  if (!task?.inputImageIds.length) return []

  const matchedIds: string[] = []
  for (const inputImageId of task.inputImageIds) {
    const match = canvasNodes.find((n) => getCanvasImageId(n, tasks) === inputImageId)
    if (match && !seen.has(match.id)) {
      seen.add(match.id)
      matchedIds.push(match.id)
    }
  }
  return matchedIds
}

export function isGeneratedCanvasNode(node: CanvasNode, tasks: TaskRecord[]): boolean {
  if (node.type === 'text' || node.type === 'generation') return false
  if (node.maskImageId || (node.comments?.length ?? 0) > 0) return false
  if (node.type === 'task') {
    const isRunning = !node.imageId && tasks.some((t) => t.id === node.taskId && t.status === 'running')
    return !isRunning
  }
  if (node.assetRole) return false
  return Boolean(
    node.taskId ||
    node.completedTaskId ||
    (node.sourceNodeIds?.length ?? 0) > 0 ||
    node.parentNodeId,
  )
}

export function resolveNodeOriginRefs(
  node: CanvasNode,
  canvasNodes: CanvasNode[],
  tasks: TaskRecord[],
): { canvasSourceIds: string[]; extraImageIds: string[] } {
  const nodeMap = new Map(canvasNodes.map((n) => [n.id, n]))
  const canvasSourceIds = resolveCanvasLineageSourceIds(node, canvasNodes, tasks).filter((id) => {
    if (id === node.id) return false
    const target = nodeMap.get(id)
    return Boolean(target && target.type !== 'generation')
  })

  const coveredImageIds = new Set<string>()
  const ownImageId = getCanvasImageId(node, tasks)
  if (ownImageId) coveredImageIds.add(ownImageId)

  for (const sourceId of canvasSourceIds) {
    const sourceNode = nodeMap.get(sourceId)
    if (!sourceNode) continue
    const imgId = getCanvasImageId(sourceNode, tasks)
    if (imgId) coveredImageIds.add(imgId)
  }

  const extraImageIds: string[] = []
  const linkedTaskId = node.taskId || node.completedTaskId
  const task = linkedTaskId ? tasks.find((t) => t.id === linkedTaskId) : undefined
  for (const inputImageId of task?.inputImageIds ?? []) {
    if (!inputImageId || coveredImageIds.has(inputImageId)) continue
    coveredImageIds.add(inputImageId)
    extraImageIds.push(inputImageId)
  }

  return { canvasSourceIds, extraImageIds }
}

export function computeSnapGuides(
  moving: SnapRect,
  others: SnapRect[],
  threshold: number,
  disabled = false,
): { dx: number; dy: number; guides: SnapGuide[] } {
  if (disabled || !others.length || threshold <= 0) {
    return { dx: 0, dy: 0, guides: [] }
  }

  const movingXs = [moving.x, moving.x + moving.width / 2, moving.x + moving.width]
  const movingYs = [moving.y, moving.y + moving.height / 2, moving.y + moving.height]

  let bestDx = 0
  let bestAbsX = threshold + 1e-6
  let bestTargetX = 0
  const matchedXTargets: SnapRect[] = []

  for (const target of others) {
    const targetXs = [target.x, target.x + target.width / 2, target.x + target.width]
    for (const mx of movingXs) {
      for (const tx of targetXs) {
        const delta = tx - mx
        const absDelta = Math.abs(delta)
        if (absDelta <= threshold && absDelta < bestAbsX - 1e-6) {
          bestAbsX = absDelta
          bestDx = delta
          bestTargetX = tx
          matchedXTargets.length = 0
          matchedXTargets.push(target)
        } else if (absDelta <= threshold && Math.abs(absDelta - bestAbsX) <= 1e-6 && Math.abs(tx - bestTargetX) <= 1e-6) {
          matchedXTargets.push(target)
        }
      }
    }
  }

  let bestDy = 0
  let bestAbsY = threshold + 1e-6
  let bestTargetY = 0
  const matchedYTargets: SnapRect[] = []

  for (const target of others) {
    const targetYs = [target.y, target.y + target.height / 2, target.y + target.height]
    for (const my of movingYs) {
      for (const ty of targetYs) {
        const delta = ty - my
        const absDelta = Math.abs(delta)
        if (absDelta <= threshold && absDelta < bestAbsY - 1e-6) {
          bestAbsY = absDelta
          bestDy = delta
          bestTargetY = ty
          matchedYTargets.length = 0
          matchedYTargets.push(target)
        } else if (absDelta <= threshold && Math.abs(absDelta - bestAbsY) <= 1e-6 && Math.abs(ty - bestTargetY) <= 1e-6) {
          matchedYTargets.push(target)
        }
      }
    }
  }

  const guides: SnapGuide[] = []
  const overhang = 16

  if (matchedXTargets.length > 0) {
    const shiftedTop = moving.y + (matchedYTargets.length > 0 ? bestDy : 0)
    const shiftedBottom = shiftedTop + moving.height
    const fromY = Math.min(shiftedTop, ...matchedXTargets.map((t) => t.y)) - overhang
    const toY = Math.max(shiftedBottom, ...matchedXTargets.map((t) => t.y + t.height)) + overhang
    guides.push({ axis: 'x', pos: bestTargetX, from: fromY, to: toY })
  }

  if (matchedYTargets.length > 0) {
    const shiftedLeft = moving.x + (matchedXTargets.length > 0 ? bestDx : 0)
    const shiftedRight = shiftedLeft + moving.width
    const fromX = Math.min(shiftedLeft, ...matchedYTargets.map((t) => t.x)) - overhang
    const toX = Math.max(shiftedRight, ...matchedYTargets.map((t) => t.x + t.width)) + overhang
    guides.push({ axis: 'y', pos: bestTargetY, from: fromX, to: toX })
  }

  return {
    dx: matchedXTargets.length > 0 ? bestDx : 0,
    dy: matchedYTargets.length > 0 ? bestDy : 0,
    guides,
  }
}

export function computeTidyGridLayout(
  nodes: TidyNodeInput[],
  gap = 24,
): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>()
  if (!nodes.length) return result

  const minX = Math.min(...nodes.map((n) => n.position.x))
  const minY = Math.min(...nodes.map((n) => n.position.y))
  const avgHeight = nodes.reduce((sum, n) => sum + n.height, 0) / nodes.length
  const rowTolerance = Math.max(24, avgHeight * 0.5)

  const sortedByY = [...nodes].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  const sorted: TidyNodeInput[] = []
  let band: TidyNodeInput[] = []
  let bandTop = sortedByY[0].position.y

  for (const node of sortedByY) {
    if (node.position.y - bandTop <= rowTolerance) {
      band.push(node)
    } else {
      band.sort((a, b) => a.position.x - b.position.x)
      sorted.push(...band)
      band = [node]
      bandTop = node.position.y
    }
  }
  if (band.length) {
    band.sort((a, b) => a.position.x - b.position.x)
    sorted.push(...band)
  }

  const columns = sorted.length <= 3 ? sorted.length : Math.min(4, Math.ceil(Math.sqrt(sorted.length)))
  let currentY = minY

  for (let i = 0; i < sorted.length; i += columns) {
    const row = sorted.slice(i, i + columns)
    let currentX = minX
    let rowHeight = 0
    for (const node of row) {
      result.set(node.id, { x: Math.round(currentX), y: Math.round(currentY) })
      currentX += node.width + gap
      if (node.height > rowHeight) rowHeight = node.height
    }
    currentY += rowHeight + gap
  }

  return result
}

export function serializeCanvasLibraryDragPayload(payload: CanvasLibraryDragPayload): string {
  return JSON.stringify(payload)
}

export function parseCanvasLibraryDragPayload(raw: string): CanvasLibraryDragPayload | null {
  if (!raw || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as Partial<CanvasLibraryDragPayload> | null
    if (!parsed || typeof parsed !== 'object') return null
    if (parsed.kind === 'history') {
      if (
        typeof parsed.taskId === 'string' &&
        typeof parsed.imageId === 'string' &&
        typeof parsed.outputIndex === 'number'
      ) {
        return {
          kind: 'history',
          taskId: parsed.taskId,
          imageId: parsed.imageId,
          outputIndex: parsed.outputIndex,
        }
      }
      return null
    }
    if (parsed.kind === 'creative-asset') {
      const item = parsed.item as CreativeItem | undefined
      if (item && typeof item === 'object' && typeof item.id === 'string' && typeof item.kind === 'string') {
        return { kind: 'creative-asset', item }
      }
      return null
    }
    if (parsed.kind === 'canvas-node') {
      if (typeof parsed.nodeId === 'string' && parsed.nodeId.trim()) {
        return { kind: 'canvas-node', nodeId: parsed.nodeId }
      }
      return null
    }
    return null
  } catch {
    return null
  }
}
