import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createInputImageFromFile, submitTask, useStore } from '../store'
import type { CanvasAssetRole, CanvasNode, CanvasProject, InputImage, TaskParams } from '../types'
import { DEFAULT_PARAMS } from '../types'
import { getImage, storeImage } from '../lib/db'
import { cacheImage, ensureImageCached } from '../lib/imageCache'
import { downloadImageIds } from '../lib/downloadImages'
import {
  buildSmartCanvasInput,
  computeAspectFittedNodeSize,
  computeSizeFromRatioParam,
  findFreeCanvasRect,
  getCanvasImageId,
  getSmartCompareSources,
  mergeCanvasRefIds,
  normalizeCanvasProject,
  resolveSmartComposerSelection,
} from '../lib/canvasWorkflow'
import { rewriteCanvasPrompt } from '../lib/canvasPromptRewrite'
import { fitToRect, getPinchTransform, screenToWorld, zoomAtScreenPoint, zoomByDelta, type CanvasTransform } from '../lib/canvasTransform'
import {
  CANVAS_LIBRARY_DRAG_MIME,
  computeSnapGuides,
  computeTidyGridLayout,
  computeWheelGesture,
  isGeneratedCanvasNode,
  loadCanvasInteractionMode,
  loadCanvasShowEdges,
  parseCanvasLibraryDragPayload,
  resolveCanvasLineageSourceIds,
  resolveNodeGenerationInfo,
  resolveNodeOriginRefs,
  saveCanvasInteractionMode,
  saveCanvasShowEdges,
  type CanvasInteractionMode,
  type SnapGuide,
  type SnapRect,
} from '../lib/canvasInteraction'
import { isPoolBuild } from '../lib/accountPool'
import { getAgentTextApiProfile, isAgentTextApiProfile } from '../lib/apiProfiles'
import { useCanvasProject } from '../hooks/useCanvasProject'
import {
  blobToDataUrl,
  fetchCreativeItemImages,
  type CanvasCreativeTransfer,
  type CreativeItem,
} from '../lib/creativeLibrary'
import type { ImageAnnotatorBrushUsage, ImageAnnotatorMode } from './ImageAnnotatorModal'
import { CanvasNodeCard } from './canvas/CanvasNodeCard'
import { CanvasNodeFloatingBar, type ScreenRect } from './canvas/CanvasNodeFloatingBar'
import { CanvasComposer } from './canvas/CanvasComposer'
import { CanvasCompareModal } from './canvas/CanvasCompareModal'
import { CanvasLibrary } from './canvas/CanvasLibrary'
import { CanvasPromptLibrary } from './canvas/CanvasPromptLibrary'
import { CanvasIcon } from './canvas/CanvasIcon'
import { CanvasMiniMap } from './canvas/CanvasMiniMap'
import { CanvasImageEditorModal } from './canvas/CanvasImageEditorModal'
import type { CanvasImageEditResult } from './canvas/CanvasImageEditorModal'
import { createLocalId } from '../lib/id'
import { getCanvasGenerationProfiles, resolveCanvasGenerationProfile } from '../lib/canvasGenerationProfiles'
import { fetchAvailableImageModels, filterHiddenImageModels } from '../lib/modelsCatalog'
import { POOL_PROFILE_ID } from '../lib/poolProfileIds'
import './canvas/canvas.css'

type Point = { x: number; y: number }
type PendingTargetRect = { x: number; y: number; width: number; height: number }
type Gesture = {
  kind: 'pan' | 'drag' | 'group-drag' | 'resize' | 'box' | 'wire' | 'pending-drag'
  start: Point
  positions?: Array<{ id: string; position: Point }>
  positionMap?: Map<string, Point>
  movingBounds?: SnapRect
  snapOtherRects?: SnapRect[]
  pendingOrigin?: Point
  clickNodeId?: string
  clearSelectionOnClick?: boolean
  resizeNodeId?: string
  resizeWidth?: number
  resizeHeight?: number
  wireSourceId?: string
  wireOriginWorld?: Point
  origin: Point
  moved: boolean
}

const editable = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest('input,textarea,select,[contenteditable="true"]'))

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // HTTP 局域网等环境下退回 textarea 复制
    }
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.left = '-9999px'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    textarea.remove()
    return ok
  } catch {
    return false
  }
}

const snapshotCanvasNodes = (nodes: CanvasNode[]): CanvasNode[] =>
  nodes.map((node) => {
    const { imageUrl, ...rest } = node
    return {
      ...rest,
      ...(node.imageId || !imageUrl ? {} : { imageUrl }),
      position: { ...node.position },
      sourceNodeIds: node.sourceNodeIds ? [...node.sourceNodeIds] : undefined,
      params: node.params ? { ...node.params } : undefined,
    }
  })

export default function CanvasWorkspace({ creativeTransfer }: { creativeTransfer?: CanvasCreativeTransfer | null }) {
  const viewport = useRef<HTMLDivElement>(null)
  const worldRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const zoomReadoutRef = useRef<HTMLButtonElement>(null)
  const uploadInput = useRef<HTMLInputElement>(null)
  const projectInput = useRef<HTMLInputElement>(null)
  const nodes = useStore((state) => state.canvasNodes)
  const tasks = useStore((state) => state.tasks)
  const settings = useStore((state) => state.settings)
  const selected = useStore((state) => state.canvasSelectedNodeIds)
  const transform = useStore((state) => state.canvasTransform)
  const showGrid = useStore((state) => state.canvasShowGrid)
  const projectName = useStore((state) => state.canvasProjectName)
  const pendingCanvasImports = useStore((state) => state.pendingCanvasImports)
  const { loaded, status, save, load, projects, activeProjectId, switchProject, createProject, renameProject, removeProject } = useCanvasProject()

  const [tool, setTool] = useState<'select' | 'hand'>('select')
  const [interactionMode, setInteractionMode] = useState<CanvasInteractionMode>(() => loadCanvasInteractionMode())
  const [showEdges, setShowEdges] = useState<boolean>(() => loadCanvasShowEdges())
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const [spacePressed, setSpacePressed] = useState(false)
  const [panningActive, setPanningActive] = useState(false)
  const [minimapOpen, setMinimapOpen] = useState(false)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false)
  const [promptLibraryTarget, setPromptLibraryTarget] = useState<'composer' | string | null>(null)
  const [dropActive, setDropActive] = useState(false)
  const [box, setBox] = useState<{ from: Point; to: Point } | null>(null)
  const [menu, setMenu] = useState<{ nodeId?: string; x: number; y: number; point: Point } | null>(null)
  const [portMenu, setPortMenu] = useState<{ nodeId: string; x: number; y: number } | null>(null)
  const [promptRewriteBusy, setPromptRewriteBusy] = useState<string[]>([])
  const [imageEditor, setImageEditor] = useState<{
    nodeId: string
    imageId: string
    mode?: ImageAnnotatorMode
    brushUsage?: ImageAnnotatorBrushUsage
    comments?: CanvasNode['comments']
  } | null>(null)
  const [compareNodeId, setCompareNodeId] = useState<string | null>(null)
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false)
  const [interacting, setInteracting] = useState(false)
  const [viewportSize, setViewportSize] = useState({ width: 1200, height: 760 })

  // 底部工作流创作框 & 连线状态
  const [composerPrompt, setComposerPrompt] = useState('')
  const [composerExpanded, setComposerExpanded] = useState(false)
  const [composerFocusSignal, setComposerFocusSignal] = useState(0)
  const [composerRefNodeIds, setComposerRefNodeIds] = useState<string[]>([])
  const [composerOriginRefOverride, setComposerOriginRefOverride] = useState<{
    forNodeId: string
    canvasIds: string[]
    extraImageIds: string[]
  } | null>(null)
  const [pendingTarget, setPendingTarget] = useState<PendingTargetRect | null>(null)
  const [wiringDraft, setWiringDraft] = useState<{ sourceId: string; from: Point; to: Point; hoverNodeId: string | null; hoverPending: boolean } | null>(null)
  const [wiringPickMode, setWiringPickMode] = useState(false)
  const [composerProfileId, setComposerProfileId] = useState('')
  const [composerPoolModel, setComposerPoolModel] = useState('')
  const [composerSize, setComposerSize] = useState('auto')
  const [composerQuality, setComposerQuality] = useState<TaskParams['quality']>('auto')
  const [composerCount, setComposerCount] = useState(1)
  const [composerSubmitting, setComposerSubmitting] = useState(false)
  const [composerRewriting, setComposerRewriting] = useState(false)
  const autoPromptRef = useRef<{ nodeId: string; text: string } | null>(null)
  const composerPromptRef = useRef(composerPrompt)
  composerPromptRef.current = composerPrompt

  const clipboard = useRef<CanvasNode[]>([])
  const gesture = useRef<Gesture | null>(null)
  const pointers = useRef(new Map<number, Point>())
  const pinch = useRef<{ transform: typeof transform; centroid: Point; distance: number } | null>(null)
  const space = useRef(false)
  const suppressGroupClick = useRef(false)
  const interactionModeRef = useRef<CanvasInteractionMode>(interactionMode)
  interactionModeRef.current = interactionMode
  const history = useRef<{ undo: CanvasNode[][]; redo: CanvasNode[][] }>({ undo: [], redo: [] })
  const [, refreshHistory] = useState(0)

  // GPU 直通变换（平移 / 滚轮缩放 / 双指捏合期间绕过 React 状态重绘，结束时一次性提交 store）
  const liveTransformRef = useRef<CanvasTransform>(transform)
  const transformActiveRef = useRef(false)
  const transformRafRef = useRef<number | null>(null)
  const wheelCommitTimerRef = useRef<number | null>(null)
  const lastGridStepRef = useRef<number>(-1)
  const dragRafRef = useRef<number | null>(null)
  const pendingDragFrameRef = useRef<(() => void) | null>(null)

  const applyTransformDom = useCallback((next: CanvasTransform, active = false) => {
    if (worldRef.current) {
      // 仅在交互平移/滚轮缩放帧内用 3D 变换合成；静止回落 2D translate+scale，
      // 让 Chromium 按当前 scale × DPR 重新光栅化矢量文字、边框与线条，避免高倍缩放发糊。
      worldRef.current.style.transform = active
        ? `translate3d(${next.x}px, ${next.y}px, 0) scale(${next.scale})`
        : `translate(${next.x}px, ${next.y}px) scale(${next.scale})`
    }
    if (gridRef.current) {
      const step = Math.max(12, 24 * next.scale)
      if (Math.abs(step - lastGridStepRef.current) > 0.05) {
        gridRef.current.style.backgroundSize = `${step}px ${step}px`
        lastGridStepRef.current = step
      }
      const ox = (((next.x + 140) % step) + step) % step
      const oy = (((next.y + 140) % step) + step) % step
      gridRef.current.style.transform = `translate3d(${ox}px, ${oy}px, 0)`
    }
    if (zoomReadoutRef.current) {
      zoomReadoutRef.current.textContent = `${Math.round(next.scale * 100)}%`
    }
  }, [])

  useEffect(() => {
    if (!transformActiveRef.current) {
      liveTransformRef.current = transform
      applyTransformDom(transform, false)
    }
  }, [transform, applyTransformDom])

  const scheduleTransformDom = useCallback(() => {
    if (transformRafRef.current !== null) return
    transformRafRef.current = window.requestAnimationFrame(() => {
      transformRafRef.current = null
      applyTransformDom(liveTransformRef.current, true)
    })
  }, [applyTransformDom])

  const commitLiveTransform = useCallback(() => {
    if (transformRafRef.current !== null) {
      window.cancelAnimationFrame(transformRafRef.current)
      transformRafRef.current = null
    }
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current)
      wheelCommitTimerRef.current = null
    }
    viewport.current?.classList.remove('is-wheel-zooming')
    const next = liveTransformRef.current
    applyTransformDom(next, false)
    transformActiveRef.current = false
    useStore.getState().setCanvasTransform(next)
  }, [applyTransformDom])

  const scheduleDragFrame = useCallback((fn: () => void) => {
    pendingDragFrameRef.current = fn
    if (dragRafRef.current !== null) return
    dragRafRef.current = window.requestAnimationFrame(() => {
      dragRafRef.current = null
      const task = pendingDragFrameRef.current
      pendingDragFrameRef.current = null
      task?.()
    })
  }, [])

  const flushDragFrame = useCallback(() => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current)
      dragRafRef.current = null
    }
    const task = pendingDragFrameRef.current
    pendingDragFrameRef.current = null
    task?.()
  }, [])

  useEffect(() => {
    return () => {
      if (transformRafRef.current !== null) window.cancelAnimationFrame(transformRafRef.current)
      if (wheelCommitTimerRef.current !== null) window.clearTimeout(wheelCommitTimerRef.current)
      if (dragRafRef.current !== null) window.cancelAnimationFrame(dragRafRef.current)
    }
  }, [])

  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const update = () => setViewportSize({ width: element.clientWidth, height: element.clientHeight })
    update()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    observer?.observe(element)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [])

  useEffect(() => {
    history.current = { undo: [], redo: [] }
    setComposerRefNodeIds([])
    setComposerOriginRefOverride(null)
    autoPromptRef.current = null
    setPendingTarget(null)
    setWiringDraft(null)
    setWiringPickMode(false)
    setPortMenu(null)
    refreshHistory((value) => value + 1)
  }, [activeProjectId])

  useEffect(() => {
    setComposerRefNodeIds((prev) => {
      if (!prev.length) return prev
      const valid = new Set(nodes.filter((n) => n.type !== 'generation' && !n.groupCollapsed).map((n) => n.id))
      const filtered = prev.filter((id) => valid.has(id))
      if (filtered.length === prev.length) return prev
      if (filtered.length === 0) setPendingTarget(null)
      return filtered
    })
  }, [nodes])

  const clearAutoLoadedPrompt = useCallback(() => {
    const tracked = autoPromptRef.current
    if (tracked && composerPromptRef.current === tracked.text) {
      setComposerPrompt('')
    }
    autoPromptRef.current = null
  }, [])

  const inspectedGeneratedNode = useMemo(() => {
    if (composerRefNodeIds.length > 0 || selected.length !== 1) return null
    const target = nodes.find((node) => node.id === selected[0])
    if (!target || target.groupCollapsed) return null
    return isGeneratedCanvasNode(target, tasks) ? target : null
  }, [composerRefNodeIds.length, nodes, selected, tasks])

  const inspectedOriginRefs = useMemo(() => {
    if (!inspectedGeneratedNode) {
      return { canvasSourceIds: [] as string[], extraImageIds: [] as string[] }
    }
    if (composerOriginRefOverride?.forNodeId === inspectedGeneratedNode.id) {
      const existingIds = new Set(nodes.filter((n) => n.type !== 'generation' && !n.groupCollapsed).map((n) => n.id))
      return {
        canvasSourceIds: composerOriginRefOverride.canvasIds.filter((id) => existingIds.has(id)),
        extraImageIds: composerOriginRefOverride.extraImageIds,
      }
    }
    return resolveNodeOriginRefs(inspectedGeneratedNode, nodes, tasks)
  }, [composerOriginRefOverride, inspectedGeneratedNode, nodes, tasks])

  const inspectedGeneration = useMemo(() => {
    if (composerRefNodeIds.length > 0 || selected.length !== 1) return null
    const target = nodes.find((node) => node.id === selected[0])
    if (!target) return null
    return resolveNodeGenerationInfo(target, nodes, tasks)
  }, [composerRefNodeIds.length, nodes, selected, tasks])

  useEffect(() => {
    if (composerRefNodeIds.length === 0 && inspectedGeneratedNode) {
      const genPrompt = inspectedGeneration?.prompt || ''
      if (autoPromptRef.current?.nodeId !== inspectedGeneratedNode.id) {
        const cur = composerPromptRef.current
        if (!cur.trim() || cur === autoPromptRef.current?.text) {
          setComposerPrompt(genPrompt)
          autoPromptRef.current = { nodeId: inspectedGeneratedNode.id, text: genPrompt }
        }
      }
      return
    }
    if (!inspectedGeneratedNode) {
      if (composerOriginRefOverride) setComposerOriginRefOverride(null)
      if (autoPromptRef.current) {
        if (composerPromptRef.current === autoPromptRef.current.text) {
          setComposerPrompt('')
        }
        autoPromptRef.current = null
      }
    }
  }, [composerOriginRefOverride, composerRefNodeIds.length, inspectedGeneratedNode, inspectedGeneration?.prompt])

  const checkpoint = useCallback(() => {
    history.current.undo.push(snapshotCanvasNodes(useStore.getState().canvasNodes))
    if (history.current.undo.length > 40) history.current.undo.shift()
    history.current.redo = []
    refreshHistory((value) => value + 1)
  }, [])

  const undo = useCallback((redo = false) => {
    const from = redo ? history.current.redo : history.current.undo
    const to = redo ? history.current.undo : history.current.redo
    const previous = from.pop()
    if (!previous) return
    to.push(snapshotCanvasNodes(useStore.getState().canvasNodes))
    useStore.setState({ canvasNodes: previous, canvasSelectedNodeIds: [] })
    refreshHistory((value) => value + 1)
  }, [])

  const screenPoint = (client: Point): Point => {
    const rect = viewport.current!.getBoundingClientRect()
    return { x: client.x - rect.left, y: client.y - rect.top }
  }

  const centerPoint = useCallback((): Point => {
    const element = viewport.current
    return screenToWorld(
      { x: (element?.clientWidth ?? 1000) / 2 - (libraryOpen || promptLibraryOpen ? 140 : 0), y: (element?.clientHeight ?? 700) / 2 - 40 },
      useStore.getState().canvasTransform,
    )
  }, [libraryOpen, promptLibraryOpen])

  const duplicateNodes = (sourceNodes: CanvasNode[], offset = 40) => {
    if (!sourceNodes.length) return
    checkpoint()
    const state = useStore.getState()
    const remap = new Map(sourceNodes.map((node) => [node.id, createLocalId('canvas-copy')]))
    const groupRemap = new Map<string, string>()
    const copies = sourceNodes.map((node) => {
      const id = remap.get(node.id)!
      const groupId = node.groupId
        ? groupRemap.get(node.groupId) || (() => {
            const next = createLocalId('canvas-group')
            groupRemap.set(node.groupId!, next)
            return next
          })()
        : undefined
      return {
        ...structuredClone(node),
        id,
        groupId,
        position: { x: node.position.x + offset, y: node.position.y + offset },
        sourceNodeIds: node.sourceNodeIds?.map((sourceId) => remap.get(sourceId)).filter((value): value is string => Boolean(value)),
        parentNodeId: node.parentNodeId ? remap.get(node.parentNodeId) : undefined,
        taskId: node.type === 'generation' ? undefined : node.taskId,
        completedTaskId: undefined,
        zIndex: Math.max(0, ...state.canvasNodes.map((item) => item.zIndex)) + 1,
      }
    })
    useStore.setState((current) => ({
      canvasNodes: [...current.canvasNodes, ...copies],
      canvasSelectedNodeIds: copies.map((node) => node.id),
    }))
  }

  const groupSelected = () => {
    const state = useStore.getState()
    const ids = state.canvasSelectedNodeIds
    if (ids.length < 2) {
      state.showToast('至少选择两个节点才能分组', 'info')
      return
    }
    const existingGroupCount = new Set(state.canvasNodes.map((n) => n.groupId).filter(Boolean)).size
    const groupName = `分组 ${existingGroupCount + 1}`
    checkpoint()
    const groupId = createLocalId('canvas-group')
    useStore.setState((current) => ({
      canvasNodes: current.canvasNodes.map((node) =>
        ids.includes(node.id) ? { ...node, groupId, groupName, groupCollapsed: false } : node,
      ),
    }))
    state.showToast(`已创建「${groupName}」（可在右键菜单重命名）`, 'success')
  }

  const ungroupSelected = () => {
    const state = useStore.getState()
    const groups = new Set(
      state.canvasNodes
        .filter((node) => state.canvasSelectedNodeIds.includes(node.id))
        .map((node) => node.groupId)
        .filter((id): id is string => Boolean(id)),
    )
    if (!groups.size) return
    checkpoint()
    useStore.setState((current) => ({
      canvasNodes: current.canvasNodes.map((node) =>
        node.groupId && groups.has(node.groupId) ? { ...node, groupId: undefined } : node,
      ),
    }))
  }

  const duplicateSelected = () => {
    const state = useStore.getState()
    duplicateNodes(state.canvasNodes.filter((node) => state.canvasSelectedNodeIds.includes(node.id)))
  }

  const toggleSelectedLocked = () => {
    const state = useStore.getState()
    const targets = state.canvasNodes.filter((node) => state.canvasSelectedNodeIds.includes(node.id))
    if (!targets.length) return
    const nextLocked = targets.some((node) => !node.locked)
    checkpoint()
    useStore.setState((current) => ({
      canvasNodes: current.canvasNodes.map((node) =>
        state.canvasSelectedNodeIds.includes(node.id) ? { ...node, locked: nextLocked } : node,
      ),
    }))
  }

  const renameSelectedGroup = () => {
    const state = useStore.getState()
    const groupIds = new Set(
      state.canvasNodes
        .filter((node) => state.canvasSelectedNodeIds.includes(node.id) && node.groupId)
        .map((node) => node.groupId)
        .filter((id): id is string => Boolean(id)),
    )
    if (groupIds.size !== 1) return
    const currentName =
      state.canvasNodes.find((node) => node.groupId && groupIds.has(node.groupId))?.groupName || '未命名分组'
    const nextName = window.prompt('重命名分组', currentName)?.trim()
    if (!nextName || nextName === currentName) return
    checkpoint()
    useStore.setState((current) => ({
      canvasNodes: current.canvasNodes.map((node) =>
        node.groupId && groupIds.has(node.groupId) ? { ...node, groupName: nextName } : node,
      ),
    }))
  }

  const toggleGroup = (groupId: string) => {
    const state = useStore.getState()
    const members = state.canvasNodes.filter((node) => node.groupId === groupId)
    if (!members.length) return
    const nextCollapsed = !members.every((node) => node.groupCollapsed)
    checkpoint()
    useStore.setState((current) => ({
      canvasNodes: current.canvasNodes.map((node) =>
        node.groupId === groupId ? { ...node, groupCollapsed: nextCollapsed } : node,
      ),
      canvasSelectedNodeIds: nextCollapsed ? [] : current.canvasSelectedNodeIds,
    }))
  }

  const toggleSelectedGroups = () => {
    const state = useStore.getState()
    const groupIds = Array.from(
      new Set(
        state.canvasNodes
          .filter((node) => state.canvasSelectedNodeIds.includes(node.id) && node.groupId)
          .map((node) => node.groupId)
          .filter((id): id is string => Boolean(id)),
      ),
    )
    if (!groupIds.length) return
    const members = state.canvasNodes.filter((node) => node.groupId && groupIds.includes(node.groupId))
    const nextCollapsed = members.some((node) => !node.groupCollapsed)
    checkpoint()
    useStore.setState((current) => ({
      canvasNodes: current.canvasNodes.map((node) =>
        node.groupId && groupIds.includes(node.groupId) ? { ...node, groupCollapsed: nextCollapsed } : node,
      ),
      canvasSelectedNodeIds: nextCollapsed ? [] : current.canvasSelectedNodeIds,
    }))
    state.showToast(nextCollapsed ? `已折叠 ${groupIds.length} 个分组` : `已展开 ${groupIds.length} 个分组`, 'success')
  }

  const ungroupById = (groupId: string) => {
    const state = useStore.getState()
    if (!state.canvasNodes.some((node) => node.groupId === groupId)) return
    checkpoint()
    useStore.setState((current) => ({
      canvasNodes: current.canvasNodes.map((node) =>
        node.groupId === groupId ? { ...node, groupId: undefined, groupName: undefined, groupCollapsed: undefined } : node,
      ),
    }))
    state.showToast('已解散分组', 'info')
  }

  const groupPointerDown = (event: React.PointerEvent, groupId: string) => {
    if (!loaded || event.button !== 0 || space.current) return
    if (event.target instanceof Element && event.target.closest('button')) return
    event.preventDefault()
    event.stopPropagation()
    suppressGroupClick.current = false
    const state = useStore.getState()
    const members = state.canvasNodes.filter((node) => node.groupId === groupId)
    state.setCanvasSelectedNodeIds(members.map((node) => node.id))
    setInteracting(true)
    const positions = members.filter((node) => !node.locked).map((node) => ({ id: node.id, position: { ...node.position } }))
    gesture.current = {
      kind: 'group-drag',
      start: { x: event.clientX, y: event.clientY },
      origin: { x: event.clientX, y: event.clientY },
      moved: false,
      positions,
      positionMap: new Map(positions.map((item) => [item.id, item.position])),
    }
    viewport.current?.setPointerCapture(event.pointerId)
  }

  const resizePointerDown = (event: React.PointerEvent, nodeId: string) => {
    if (!loaded || event.button !== 0) return
    const node = useStore.getState().canvasNodes.find((item) => item.id === nodeId)
    if (!node || node.locked) return
    event.preventDefault()
    event.stopPropagation()
    setMenu(null)
    setPortMenu(null)
    useStore.getState().setCanvasSelectedNodeIds([nodeId])
    setInteracting(true)
    gesture.current = {
      kind: 'resize',
      start: { x: event.clientX, y: event.clientY },
      origin: { x: event.clientX, y: event.clientY },
      moved: false,
      resizeNodeId: nodeId,
      resizeWidth: node.width,
      resizeHeight: node.height,
    }
    viewport.current?.setPointerCapture(event.pointerId)
  }

  const computePendingTargetRect = useCallback(
    (refIds: string[], existingNodes: CanvasNode[], targetSize: { width: number; height: number }): PendingTargetRect => {
      const refs = existingNodes.filter((item) => refIds.includes(item.id) && item.type !== 'generation' && !item.groupCollapsed)
      const base = refs.length > 0
        ? {
            x: Math.max(...refs.map((item) => item.position.x + item.width)) + 84,
            y: Math.round(refs.reduce((sum, item) => sum + item.position.y, 0) / refs.length),
          }
        : (() => {
            const c = centerPoint()
            return { x: c.x - Math.round(targetSize.width / 2), y: c.y - Math.round(targetSize.height / 2) }
          })()
      const pos = findFreeCanvasRect(base, targetSize, existingNodes, 28)
      return { x: pos.x, y: pos.y, width: targetSize.width, height: targetSize.height }
    },
    [centerPoint],
  )

  const ensureRectVisible = useCallback((rect: PendingTargetRect) => {
    const element = viewport.current
    if (!element) return
    const state = useStore.getState()
    const t = state.canvasTransform
    const screenRight = (rect.x + rect.width) * t.scale + t.x
    const maxRight = element.clientWidth - 36
    if (screenRight > maxRight) {
      state.setCanvasTransform({ ...t, x: Math.round(t.x - (screenRight - maxRight)) })
    }
  }, [])

  const deriveFromNode = useCallback(
    (nodeId: string) => {
      const state = useStore.getState()
      const target = state.canvasNodes.find((item) => item.id === nodeId)
      if (!target || target.type === 'generation') return
      setPortMenu(null)
      setMenu(null)
      clearAutoLoadedPrompt()
      setComposerOriginRefOverride(null)
      const nextRefs = [nodeId]
      const sz = computeSizeFromRatioParam(composerSize, 260)
      setComposerRefNodeIds(nextRefs)
      const nextRect = computePendingTargetRect(nextRefs, state.canvasNodes, sz)
      setPendingTarget(nextRect)
      ensureRectVisible(nextRect)
      setComposerExpanded(true)
      setComposerFocusSignal((n) => n + 1)
    },
    [clearAutoLoadedPrompt, composerSize, computePendingTargetRect, ensureRectVisible],
  )

  const toggleComposerRef = useCallback(
    (nodeId: string) => {
      const state = useStore.getState()
      const target = state.canvasNodes.find((item) => item.id === nodeId)
      if (!target || target.type === 'generation') return
      setPortMenu(null)
      setMenu(null)
      if (composerRefNodeIds.length === 0 && inspectedGeneratedNode?.id === nodeId) {
        deriveFromNode(nodeId)
        return
      }
      const sz = computeSizeFromRatioParam(composerSize, 260)
      setComposerRefNodeIds((prev) => {
        const wasOnlyViaSelection =
          prev.length === 0 &&
          !inspectedGeneratedNode &&
          state.canvasSelectedNodeIds.includes(nodeId)
        let next: string[]
        if (prev.length === 0) {
          if (wasOnlyViaSelection) {
            next = state.canvasSelectedNodeIds.filter((id) => id !== nodeId)
            state.setCanvasSelectedNodeIds(next)
          } else {
            const seed = inspectedGeneratedNode
              ? inspectedOriginRefs.canvasSourceIds
              : state.canvasSelectedNodeIds.length === 1
                ? state.canvasSelectedNodeIds
                : []
            next = mergeCanvasRefIds(prev, seed, [nodeId], state.canvasNodes, state.tasks)
          }
        } else if (prev.includes(nodeId)) {
          next = prev.filter((id) => id !== nodeId)
          if (state.canvasSelectedNodeIds.includes(nodeId)) {
            state.setCanvasSelectedNodeIds(state.canvasSelectedNodeIds.filter((id) => id !== nodeId))
          }
        } else {
          next = mergeCanvasRefIds(prev, [], [nodeId], state.canvasNodes, state.tasks)
        }
        if (next.length > 0) {
          setPendingTarget((cur) => {
            if (cur) return cur
            const nextRect = computePendingTargetRect(next, state.canvasNodes, sz)
            ensureRectVisible(nextRect)
            return nextRect
          })
          setComposerExpanded(true)
        } else {
          setPendingTarget(null)
        }
        return next
      })
    },
    [
      composerRefNodeIds.length,
      composerSize,
      computePendingTargetRect,
      deriveFromNode,
      ensureRectVisible,
      inspectedGeneratedNode,
      inspectedOriginRefs.canvasSourceIds,
    ],
  )

  const pinSelectedAsWorkflow = useCallback(() => {
    const state = useStore.getState()
    const nextRefs = mergeCanvasRefIds([], state.canvasSelectedNodeIds, [], state.canvasNodes, state.tasks)
    if (!nextRefs.length) return
    clearAutoLoadedPrompt()
    setComposerOriginRefOverride(null)
    const sz = computeSizeFromRatioParam(composerSize, 260)
    setComposerRefNodeIds(nextRefs)
    const nextRect = computePendingTargetRect(nextRefs, state.canvasNodes, sz)
    setPendingTarget(nextRect)
    ensureRectVisible(nextRect)
    setComposerExpanded(true)
    setComposerFocusSignal((n) => n + 1)
  }, [clearAutoLoadedPrompt, composerSize, computePendingTargetRect, ensureRectVisible])

  const clearComposerRefs = useCallback(() => {
    setComposerRefNodeIds([])
    setComposerOriginRefOverride(null)
    clearAutoLoadedPrompt()
    setPendingTarget(null)
    setWiringPickMode(false)
    useStore.getState().setCanvasSelectedNodeIds([])
  }, [clearAutoLoadedPrompt])

  const addTextNode = useCallback(
    (point?: Point, prompt = '', label = '提示词便签') => {
      checkpoint()
      const state = useStore.getState()
      const width = 260
      const height = 210
      const anchor = point || centerPoint()
      const rawPosition = { x: anchor.x - Math.round(width / 2), y: anchor.y - Math.round(height / 2) }
      const position = point ? rawPosition : findFreeCanvasRect(rawPosition, { width, height }, state.canvasNodes, 24)
      const node: CanvasNode = {
        id: createLocalId('canvas-text'),
        type: 'text',
        label,
        prompt,
        position,
        width,
        height,
        zIndex: Math.max(0, ...state.canvasNodes.map((item) => item.zIndex)) + 1,
      }
      state.addCanvasNode(node)
      state.setCanvasSelectedNodeIds([node.id])
      setMenu(null)
      return node.id
    },
    [centerPoint, checkpoint],
  )

  const usePromptFromLibrary = (prompt: string, title = '提示词') => {
    if (promptLibraryTarget && promptLibraryTarget !== 'composer') {
      useStore.getState().updateCanvasNode(promptLibraryTarget, { label: title, prompt })
    } else {
      setComposerPrompt((current) => (current.trim() ? `${current.trim()}\n${prompt}` : prompt))
      setComposerExpanded(true)
      setComposerFocusSignal((n) => n + 1)
    }
    setPromptLibraryOpen(false)
    setPromptLibraryTarget(null)
  }

  const addCreativeItemToCanvas = async (
    item: CreativeItem,
    options?: { ref?: string; includeText?: boolean; signal?: AbortSignal; at?: Point },
  ) => {
    const signal = options?.signal ?? new AbortController().signal
    const refArg = options?.ref || (item.kind === 'asset' ? 'all' : undefined)
    const shouldAddImages = Boolean(refArg) && (item.kind === 'asset' || item.kind === 'prompt')
    const shouldAddText = item.kind === 'prompt'
      ? options?.includeText !== false
      : Boolean(options?.includeText && item.content.trim())

    let addedNodes: CanvasNode[] = []
    if (shouldAddImages) {
      const blobs = await fetchCreativeItemImages(item, refArg, signal)
      if (signal.aborted) return
      if (blobs.length > 0) {
        checkpoint()
        const anchor = options?.at ?? centerPoint()
        const existing = useStore.getState().canvasNodes
        const mappedRole: CanvasAssetRole | undefined = item.kind === 'asset' && item.asset_category
          ? item.asset_category
          : undefined
        for (const blob of blobs) {
          if (signal.aborted) return
          const dataUrl = await blobToDataUrl(blob)
          const imageId = await storeImage(dataUrl, 'upload')
          cacheImage(imageId, dataUrl)
          const stored = await getImage(imageId).catch(() => undefined)
          const size = computeAspectFittedNodeSize(stored?.width, stored?.height, 300, 150)
          const base = {
            x: anchor.x - Math.round(size.width / 2),
            y: anchor.y - Math.round(size.height / 2),
          }
          const position = findFreeCanvasRect(base, size, [...existing, ...addedNodes], 24)
          const assetPrompt = item.content.trim()
          addedNodes.push({
            id: createLocalId('canvas-asset'),
            type: 'image',
            imageId,
            label: item.display_title || '视觉资产',
            ...(assetPrompt ? { prompt: assetPrompt } : {}),
            ...(mappedRole ? { assetRole: mappedRole } : {}),
            position,
            width: size.width,
            height: size.height,
            zIndex: Math.max(0, ...existing.map((n) => n.zIndex), ...addedNodes.map((n) => n.zIndex)) + 1,
          })
        }
        if (addedNodes.length > 0 && !signal.aborted) {
          useStore.setState((state) => ({
            canvasNodes: [...state.canvasNodes, ...addedNodes],
            canvasSelectedNodeIds: addedNodes.map((n) => n.id),
          }))
          const element = viewport.current
          if (element && !options?.at) {
            const minX = Math.min(...addedNodes.map((n) => n.position.x))
            const minY = Math.min(...addedNodes.map((n) => n.position.y))
            const maxX = Math.max(...addedNodes.map((n) => n.position.x + n.width))
            const maxY = Math.max(...addedNodes.map((n) => n.position.y + n.height))
            const cur = useStore.getState().canvasTransform
            const scale = Math.min(1.1, Math.max(0.5, cur.scale))
            useStore.getState().setCanvasTransform({
              scale,
              x: element.clientWidth / 2 - ((minX + maxX) / 2) * scale,
              y: element.clientHeight / 2 - ((minY + maxY) / 2) * scale,
            })
          }
        }
      }
    }

    if ((shouldAddText || (item.kind === 'asset' && addedNodes.length === 0)) && item.content.trim()) {
      setComposerPrompt((current) => (current.trim() ? `${current.trim()}\n${item.content}` : item.content))
      setComposerExpanded(true)
      setComposerFocusSignal((n) => n + 1)
    }

    if (item.kind === 'asset') {
      useStore.getState().showToast(
        addedNodes.length > 0
          ? `已将资产「${item.display_title}」加入画布（${addedNodes.length} 张）`
          : `已填入「${item.display_title}」到画布创作框`,
        'success',
      )
    } else if (addedNodes.length > 0) {
      useStore.getState().showToast(`已填入「${item.display_title}」并添加 ${addedNodes.length} 张参考图到画布`, 'success')
    } else {
      useStore.getState().showToast(`已填入「${item.display_title}」到画布创作框`, 'success')
    }
  }

  const appliedCreative = useRef<CanvasCreativeTransfer | null>(null)
  useEffect(() => {
    if (!creativeTransfer || !loaded || creativeTransfer.signal.aborted || appliedCreative.current === creativeTransfer) return
    appliedCreative.current = creativeTransfer
    void addCreativeItemToCanvas(creativeTransfer.item, {
      ref: creativeTransfer.ref,
      includeText: creativeTransfer.includeText,
      signal: creativeTransfer.signal,
    })
      .catch((error: unknown) => {
        if (!creativeTransfer.signal.aborted) {
          useStore.getState().showToast(error instanceof Error ? error.message : '添加到画布失败', 'error')
        }
      })
      .finally(() => {
        creativeTransfer.finish()
      })
  }, [creativeTransfer, loaded])

  const importFiles = async (files: File[], point?: Point) => {
    const images = files.filter((file) => file.type.startsWith('image/'))
    if (!images.length) {
      useStore.getState().showToast('请选择图片文件', 'error')
      return
    }
    checkpoint()
    const stateBefore = useStore.getState()
    const position = point || centerPoint()
    const imported: CanvasNode[] = []
    const columns = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(images.length))))
    const colStride = 328
    const rowStride = 328
    const gridWidth = Math.min(images.length, columns) * colStride - 28
    const startX = position.x - Math.round(gridWidth / 2)
    const startY = position.y - 150
    for (const [index, file] of images.entries()) {
      try {
        const image = await createInputImageFromFile(file)
        if (!image) continue
        const stored = await getImage(image.id)
        const size = computeAspectFittedNodeSize(stored?.width, stored?.height, 300, 150)
        const desiredPos = images.length === 1
          ? findFreeCanvasRect(
              { x: position.x - Math.round(size.width / 2), y: position.y - Math.round(size.height / 2) },
              size,
              [...stateBefore.canvasNodes, ...imported],
              24,
            )
          : {
              x: startX + (index % columns) * colStride,
              y: startY + Math.floor(index / columns) * rowStride,
            }
        imported.push({
          id: createLocalId('canvas-image'),
          type: 'image',
          imageId: image.id,
          label: file.name,
          position: desiredPos,
          width: size.width,
          height: size.height,
          zIndex: Date.now() + index,
        })
      } catch (error) {
        useStore.getState().showToast(error instanceof Error ? error.message : '图片导入失败', 'error')
      }
    }
    if (!imported.length) return
    useStore.setState((state) => ({
      canvasNodes: [...state.canvasNodes, ...imported],
      canvasSelectedNodeIds: imported.map((node) => node.id),
    }))
  }

  const addHistoryImage = async (taskId: string, imageId: string, outputIndex: number, at?: Point) => {
    checkpoint()
    const stored = await getImage(imageId).catch(() => undefined)
    const size = computeAspectFittedNodeSize(stored?.width, stored?.height, 300, 150)
    const state = useStore.getState()
    const anchor = at ?? centerPoint()
    const position = findFreeCanvasRect(
      { x: anchor.x - Math.round(size.width / 2), y: anchor.y - Math.round(size.height / 2) },
      size,
      state.canvasNodes,
      24,
    )
    const id = createLocalId('canvas-history')
    const taskPrompt = state.tasks.find((t) => t.id === taskId)?.prompt?.trim()
    const lineageIds = resolveCanvasLineageSourceIds({ taskId }, state.canvasNodes, state.tasks)
    state.addCanvasNode({
      id,
      type: 'task',
      taskId,
      imageId,
      outputIndex,
      label: '历史图片',
      ...(taskPrompt ? { prompt: taskPrompt } : {}),
      ...(lineageIds.length ? { sourceNodeIds: lineageIds, parentNodeId: lineageIds[0] } : {}),
      position,
      width: size.width,
      height: size.height,
      zIndex: Date.now(),
    })
    state.setCanvasSelectedNodeIds([id])
  }

  const duplicateCanvasAssetAt = (sourceNodeId: string, at: Point) => {
    const state = useStore.getState()
    const source = state.canvasNodes.find((item) => item.id === sourceNodeId)
    if (!source) return
    const imageId = getCanvasImageId(source, state.tasks)
    if (!imageId && !source.imageUrl) {
      state.showToast('该画布资产尚未生成完成，暂不可拖出副本', 'info')
      return
    }
    checkpoint()
    const size = { width: source.width, height: source.height }
    const position = findFreeCanvasRect(
      { x: Math.round(at.x - size.width / 2), y: Math.round(at.y - size.height / 2) },
      size,
      state.canvasNodes,
      24,
    )
    const id = createLocalId('canvas-copy')
    const resolvedPrompt = resolveNodeGenerationInfo(source, state.canvasNodes, state.tasks)?.prompt
    const lineageIds = resolveCanvasLineageSourceIds(source, state.canvasNodes, state.tasks).filter(
      (existingId) => existingId !== id,
    )
    state.addCanvasNode({
      id,
      type: source.taskId ? 'task' : 'image',
      ...(imageId ? { imageId } : {}),
      ...(source.imageUrl ? { imageUrl: source.imageUrl } : {}),
      ...(source.taskId ? { taskId: source.taskId } : {}),
      ...(source.completedTaskId ? { completedTaskId: source.completedTaskId } : {}),
      ...(source.outputIndex !== undefined ? { outputIndex: source.outputIndex } : {}),
      ...(source.assetRole ? { assetRole: source.assetRole } : {}),
      ...(source.label ? { label: source.label } : {}),
      ...(resolvedPrompt ? { prompt: resolvedPrompt } : {}),
      ...(lineageIds.length ? { sourceNodeIds: lineageIds, parentNodeId: lineageIds[0] } : {}),
      position,
      width: size.width,
      height: size.height,
      zIndex: Math.max(0, ...state.canvasNodes.map((n) => n.zIndex)) + 1,
    })
    state.setCanvasSelectedNodeIds([id])
    state.showToast('已从画布资产拖出副本', 'success')
  }

  // 从画廊 / Agent 点击「发送到画布」导入图片
  useEffect(() => {
    if (!loaded || !pendingCanvasImports.length) return
    const items = useStore.getState().consumePendingCanvasImports()
    if (!items.length) return
    let cancelled = false
    void (async () => {
      checkpoint()
      const anchor = centerPoint()
      const existing = useStore.getState().canvasNodes
      const added: CanvasNode[] = []
      for (const item of items) {
        const stored = await getImage(item.imageId).catch(() => undefined)
        if (cancelled) return
        const size = computeAspectFittedNodeSize(stored?.width, stored?.height, 310, 150)
        const base = {
          x: anchor.x - Math.round(size.width / 2),
          y: anchor.y - Math.round(size.height / 2),
        }
        const position = findFreeCanvasRect(base, size, [...existing, ...added], 24)
        added.push({
          id: createLocalId('canvas-import'),
          type: item.taskId ? 'task' : 'image',
          imageId: item.imageId,
          ...(item.taskId ? { taskId: item.taskId, outputIndex: item.outputIndex ?? 0, completedTaskId: item.taskId } : {}),
          label: item.label || '工作台图片',
          position,
          width: size.width,
          height: size.height,
          zIndex: Math.max(0, ...existing.map((n) => n.zIndex), ...added.map((n) => n.zIndex)) + 1,
        })
      }
      if (!added.length || cancelled) return
      useStore.setState((state) => ({
        canvasNodes: [...state.canvasNodes, ...added],
        canvasSelectedNodeIds: added.map((n) => n.id),
      }))
      const element = viewport.current
      if (element) {
        const minX = Math.min(...added.map((n) => n.position.x))
        const minY = Math.min(...added.map((n) => n.position.y))
        const maxX = Math.max(...added.map((n) => n.position.x + n.width))
        const maxY = Math.max(...added.map((n) => n.position.y + n.height))
        const cur = useStore.getState().canvasTransform
        const scale = Math.min(1.1, Math.max(0.5, cur.scale))
        useStore.getState().setCanvasTransform({
          scale,
          x: element.clientWidth / 2 - ((minX + maxX) / 2) * scale,
          y: element.clientHeight / 2 - ((minY + maxY) / 2) * scale,
        })
      }
      useStore.getState().showToast(added.length > 1 ? `已将 ${added.length} 张图片添加到画布` : '已添加到画布', 'success')
    })()
    return () => { cancelled = true }
  }, [loaded, pendingCanvasImports, centerPoint, checkpoint])

  const submitFromComposer = async () => {
    if (composerSubmitting) return
    const state = useStore.getState()
    const profile = resolveCanvasGenerationProfile(
      state.settings,
      getCanvasGenerationProfiles(state.settings),
      composerProfileId,
    )
    if (!profile) {
      state.showToast('暂无可用的生图配置，请先在设置中配置。', 'error')
      return
    }
    const isInspecting = composerRefNodeIds.length === 0 && Boolean(inspectedGeneratedNode)
    const targetRefIds = composerRefNodeIds.length > 0
      ? composerRefNodeIds
      : isInspecting
        ? inspectedOriginRefs.canvasSourceIds
        : state.canvasSelectedNodeIds.filter((id) => {
            const n = state.canvasNodes.find((item) => item.id === id)
            if (!n) return false
            if (n.type === 'task' && !n.imageId && state.tasks.some((t) => t.id === n.taskId && t.status === 'running')) {
              return false
            }
            return true
          })
    const extraInputImageIds = isInspecting ? inspectedOriginRefs.extraImageIds : []
    setComposerSubmitting(true)
    try {
      const selection = resolveSmartComposerSelection(targetRefIds, state.canvasNodes, state.tasks)
      const input = await buildSmartCanvasInput({
        prompt: composerPrompt,
        selectedIds: targetRefIds,
        extraInputImageIds,
        nodes: state.canvasNodes,
        tasks: state.tasks,
      })
      let poolModel: string | undefined
      if (isPoolBuild && profile.id === POOL_PROFILE_ID) {
        const models = filterHiddenImageModels(await fetchAvailableImageModels())
        poolModel =
          composerPoolModel && models.includes(composerPoolModel)
            ? composerPoolModel
            : models.includes(profile.model)
              ? profile.model
              : models[0]
        if (!poolModel) {
          state.showToast('本站账号池暂无可用的生图模型，请稍后重试。', 'error')
          return
        }
      }
      const taskId = await submitTask({
        input: {
          ...input,
          params: {
            ...DEFAULT_PARAMS,
            size: composerSize,
            quality: composerQuality,
            n: Math.max(1, Math.min(4, composerCount)),
          },
          profileId: profile.id,
        },
        canvas: { poolModel },
      })
      if (!taskId) return

      checkpoint()
      const latest = useStore.getState()
      const placeholderSize = computeSizeFromRatioParam(composerSize, 280)
      const refNodes = [
        ...selection.imageNodes.map((ref) => ref.node),
        ...selection.textNodes,
      ]
      let position: Point
      if (pendingTarget) {
        position = { x: pendingTarget.x, y: pendingTarget.y }
      } else {
        let basePos: Point
        if (isInspecting && inspectedGeneratedNode) {
          basePos = {
            x: inspectedGeneratedNode.position.x + inspectedGeneratedNode.width + 48,
            y: inspectedGeneratedNode.position.y,
          }
        } else if (refNodes.length > 0) {
          const maxRight = Math.max(...refNodes.map((n) => n.position.x + n.width))
          const minTop = Math.min(...refNodes.map((n) => n.position.y))
          basePos = { x: maxRight + 84, y: minTop }
        } else {
          const c = centerPoint()
          basePos = { x: c.x - Math.round(placeholderSize.width / 2), y: c.y - Math.round(placeholderSize.height / 2) }
        }
        position = findFreeCanvasRect(basePos, placeholderSize, latest.canvasNodes, 28)
      }
      const placeholderId = createLocalId('canvas-task')
      const sourceNodeIds = refNodes.map((n) => n.id)
      const placeholder: CanvasNode = {
        id: placeholderId,
        type: 'task',
        taskId,
        outputIndex: 0,
        label: composerPrompt.trim().slice(0, 28) || '生成结果',
        prompt: composerPrompt.trim(),
        ...(sourceNodeIds.length ? { sourceNodeIds } : {}),
        ...(selection.imageNodes[0]?.node.id ? { parentNodeId: selection.imageNodes[0].node.id } : {}),
        position,
        width: placeholderSize.width,
        height: placeholderSize.height,
        zIndex: Math.max(0, ...latest.canvasNodes.map((item) => item.zIndex)) + 1,
      }
      latest.addCanvasNode(placeholder)
      latest.setCanvasSelectedNodeIds([])
      autoPromptRef.current = null
      setComposerOriginRefOverride(null)
      setPendingTarget(null)
      setComposerRefNodeIds([])
      setWiringPickMode(false)
      setComposerPrompt('')
    } catch (error) {
      state.showToast(error instanceof Error ? error.message : '生成失败', 'error')
    } finally {
      setComposerSubmitting(false)
    }
  }

  const regenerateFromNode = useCallback(
    (nodeId: string) => {
      const state = useStore.getState()
      const node = state.canvasNodes.find((item) => item.id === nodeId)
      if (!node) return
      const task = node.taskId ? state.tasks.find((t) => t.id === node.taskId) : undefined
      const validSources = (node.sourceNodeIds ?? []).filter((id) =>
        state.canvasNodes.some((item) => item.id === id && item.type !== 'generation' && !item.groupCollapsed),
      )
      const promptText = resolveNodeGenerationInfo(node, state.canvasNodes, state.tasks)?.prompt || ''
      if (!validSources.length && !promptText) {
        state.showToast('当前图片没有可复用的来源或提示词', 'info')
        return
      }
      const sz = computeSizeFromRatioParam(composerSize, 260)
      if (validSources.length) {
        setComposerRefNodeIds(validSources)
        const basePos = { x: node.position.x, y: node.position.y + node.height + 36 }
        const pos = findFreeCanvasRect(basePos, sz, state.canvasNodes, 24)
        setPendingTarget({ x: pos.x, y: pos.y, width: sz.width, height: sz.height })
      } else {
        setComposerRefNodeIds([])
        state.setCanvasSelectedNodeIds([])
        const pos = findFreeCanvasRect({ x: node.position.x + node.width + 64, y: node.position.y }, sz, state.canvasNodes, 24)
        setPendingTarget({ x: pos.x, y: pos.y, width: sz.width, height: sz.height })
      }
      setComposerPrompt(promptText)
      setComposerExpanded(true)
      setComposerFocusSignal((n) => n + 1)
    },
    [composerSize],
  )

  const retryTaskNode = async (node: CanvasNode) => {
    const state = useStore.getState()
    const failedTask = node.taskId ? state.tasks.find((t) => t.id === node.taskId) : undefined
    const profile = resolveCanvasGenerationProfile(
      state.settings,
      getCanvasGenerationProfiles(state.settings),
      composerProfileId || failedTask?.apiProfileId,
    )
    if (!profile) {
      state.showToast('暂无可用的生图配置，请先在设置中配置。', 'error')
      return
    }
    try {
      const inputImages: InputImage[] = []
      for (const imageId of failedTask?.inputImageIds ?? []) {
        const dataUrl = await ensureImageCached(imageId)
        if (dataUrl) inputImages.push({ id: imageId, dataUrl })
      }
      let maskDataUrl: string | undefined
      if (failedTask?.maskImageId) {
        maskDataUrl = await ensureImageCached(failedTask.maskImageId)
      }
      const promptText = (node.prompt || failedTask?.prompt || '').trim()
      if (!promptText && !(failedTask?.comments?.length) && !maskDataUrl) {
        state.showToast('原任务缺少可重试的提示词', 'error')
        return
      }
      let poolModel: string | undefined
      if (isPoolBuild && profile.id === POOL_PROFILE_ID) {
        const models = filterHiddenImageModels(await fetchAvailableImageModels())
        poolModel =
          composerPoolModel && models.includes(composerPoolModel)
            ? composerPoolModel
            : models.includes(profile.model)
              ? profile.model
              : models[0]
      }
      const newTaskId = await submitTask({
        input: {
          prompt: promptText,
          inputImages,
          params: failedTask?.params ?? { ...DEFAULT_PARAMS, size: composerSize, quality: composerQuality, n: 1 },
          profileId: profile.id,
          ...(failedTask?.comments?.length ? { comments: failedTask.comments } : {}),
          ...(maskDataUrl ? { maskDataUrl, maskTargetImageId: failedTask?.maskTargetImageId || inputImages[0]?.id } : {}),
        },
        canvas: { poolModel },
      })
      if (newTaskId) {
        state.updateCanvasNode(node.id, { taskId: newTaskId, completedTaskId: undefined, imageId: undefined })
      }
    } catch (error) {
      state.showToast(error instanceof Error ? error.message : '重试失败', 'error')
    }
  }

  // 任务完成后：原地填充占位节点并按自然宽高比自动调整尺寸，多张输出自动展开并排节点
  useEffect(() => {
    const fittedImageTargets: Array<{ nodeId: string; imageId: string }> = []
    for (const node of nodes) {
      if (node.type === 'task' && node.taskId && !node.imageId && node.completedTaskId !== node.taskId) {
        const task = tasks.find((t) => t.id === node.taskId)
        if (!task || task.status === 'running' || !task.outputImages.length) continue
        const primaryImageId = task.outputImages[0]
        fittedImageTargets.push({ nodeId: node.id, imageId: primaryImageId })
        const extraOutputs: CanvasNode[] = task.outputImages.slice(1).map((imageId, extraIndex) => {
          const id = `canvas-output-${node.id}-${task.id}-${extraIndex + 1}`
          fittedImageTargets.push({ nodeId: id, imageId })
          return {
            id,
            type: 'task',
            imageId,
            taskId: task.id,
            outputIndex: extraIndex + 1,
            parentNodeId: node.parentNodeId,
            sourceNodeIds: node.sourceNodeIds,
            completedTaskId: task.id,
            label: `${node.label || '生成结果'} ${extraIndex + 2}`,
            ...(node.prompt || task.prompt ? { prompt: (node.prompt || task.prompt).trim() } : {}),
            width: node.width,
            height: node.height,
            position: {
              x: node.position.x + ((extraIndex + 1) % 3) * (node.width + 28),
              y: node.position.y + Math.floor((extraIndex + 1) / 3) * (node.height + 28),
            },
            zIndex: node.zIndex + extraIndex + 1,
          }
        })
        useStore.setState((state) => ({
          canvasNodes: [
            ...state.canvasNodes.map((item) =>
              item.id === node.id
                ? {
                    ...item,
                    imageId: primaryImageId,
                    outputIndex: 0,
                    completedTaskId: task.id,
                    ...(!item.prompt && task.prompt ? { prompt: task.prompt.trim() } : {}),
                  }
                : item,
            ),
            ...extraOutputs.filter((output) => !state.canvasNodes.some((item) => item.id === output.id)),
          ],
        }))
        continue
      }

      // 兼容旧版未完成的 generation 节点
      if (node.type === 'generation' && node.taskId && node.completedTaskId !== node.taskId) {
        const task = tasks.find((t) => t.id === node.taskId)
        if (!task || task.status === 'running' || !task.outputImages.length) continue
        const outputs: CanvasNode[] = task.outputImages.map((imageId, index) => {
          const id = `canvas-output-${node.id}-${task.id}-${index}`
          fittedImageTargets.push({ nodeId: id, imageId })
          return {
            id,
            type: 'task',
            imageId,
            taskId: task.id,
            outputIndex: index,
            parentNodeId: node.id,
            sourceNodeIds: node.sourceNodeIds,
            completedTaskId: task.id,
            label: `输出 ${index + 1}`,
            ...(node.prompt || task.prompt ? { prompt: (node.prompt || task.prompt).trim() } : {}),
            width: 280,
            height: 280,
            position: {
              x: node.position.x + node.width + 84 + (index % 3) * 310,
              y: node.position.y + Math.floor(index / 3) * 310,
            },
            zIndex: Date.now() + index,
          }
        })
        useStore.setState((state) => ({
          canvasNodes: [
            ...state.canvasNodes.map((item) => (item.id === node.id ? { ...item, completedTaskId: task.id } : item)),
            ...outputs.filter((output) => !state.canvasNodes.some((item) => item.id === output.id)),
          ],
        }))
      }
    }

    if (fittedImageTargets.length > 0) {
      for (const target of fittedImageTargets) {
        void getImage(target.imageId).then((stored) => {
          if (!stored?.width || !stored?.height) return
          const size = computeAspectFittedNodeSize(stored.width, stored.height, 320, 150)
          const existing = useStore.getState().canvasNodes.find((item) => item.id === target.nodeId)
          if (!existing) return
          if (existing.width !== size.width || existing.height !== size.height) {
            useStore.getState().updateCanvasNode(target.nodeId, size)
          }
        }).catch(() => {})
      }
    }
  }, [nodes, tasks])

  const download = async (nodeId: string) => {
    const state = useStore.getState()
    const node = state.canvasNodes.find((item) => item.id === nodeId)
    if (!node) return
    const imageId = getCanvasImageId(node, state.tasks)
    if (imageId) {
      const result = await downloadImageIds([imageId], node.label || '画布图片')
      if (result.failCount) state.showToast('图片下载失败', 'error')
    } else if (node.imageUrl) {
      const link = document.createElement('a')
      link.href = node.imageUrl
      link.download = '画布图片.png'
      link.click()
    }
  }

  const preview = useCallback((nodeId: string) => {
    const state = useStore.getState()
    const node = state.canvasNodes.find((item) => item.id === nodeId)
    if (!node || node.type === 'generation' || node.type === 'text') return
    const imageId = getCanvasImageId(node, state.tasks)
    if (imageId) state.setLightboxImageId(imageId)
    else if (node.imageUrl) window.open(node.imageUrl, '_blank', 'noopener,noreferrer')
  }, [])

  const portPointerDown = (event: React.PointerEvent, nodeId: string) => {
    if (!loaded || event.button !== 0) return
    const node = useStore.getState().canvasNodes.find((item) => item.id === nodeId)
    if (!node || node.type === 'generation') return
    event.preventDefault()
    event.stopPropagation()
    setMenu(null)
    setPortMenu(null)
    const originWorld = { x: node.position.x + node.width, y: node.position.y + node.height / 2 }
    gesture.current = {
      kind: 'wire',
      start: { x: event.clientX, y: event.clientY },
      origin: { x: event.clientX, y: event.clientY },
      moved: false,
      wireSourceId: nodeId,
      wireOriginWorld: originWorld,
    }
    viewport.current?.setPointerCapture(event.pointerId)
  }

  const pendingTargetPointerDown = (event: React.PointerEvent) => {
    if (!loaded || event.button !== 0 || !pendingTarget || space.current) return
    if (event.target instanceof Element && event.target.closest('button')) return
    event.preventDefault()
    event.stopPropagation()
    setMenu(null)
    setPortMenu(null)
    setInteracting(true)
    gesture.current = {
      kind: 'pending-drag',
      start: { x: event.clientX, y: event.clientY },
      origin: { x: event.clientX, y: event.clientY },
      pendingOrigin: { x: pendingTarget.x, y: pendingTarget.y },
      moved: false,
    }
    viewport.current?.setPointerCapture(event.pointerId)
  }

  const pointerDown = (event: React.PointerEvent, nodeId?: string) => {
    if (!loaded || (event.target as Element).closest('[data-canvas-ui]')) return
    if (transformActiveRef.current) commitLiveTransform()
    setMenu(null)
    setPortMenu(null)
    const state = useStore.getState()
    const point = { x: event.clientX, y: event.clientY }
    if (event.pointerType === 'touch') pointers.current.set(event.pointerId, point)
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      pinch.current = {
        transform: liveTransformRef.current,
        centroid: screenPoint({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }),
        distance: Math.hypot(a.x - b.x, a.y - b.y),
      }
      gesture.current = null
      setBox(null)
      viewport.current?.setPointerCapture(event.pointerId)
      return
    }
    const pan =
      event.button === 1 ||
      (event.button === 0 && space.current) ||
      (event.button === 0 && !nodeId && tool === 'hand' && !event.shiftKey) ||
      (event.pointerType === 'touch' && !nodeId)
    if (!pan && (event.target as Element).closest('button,input,textarea,select,[contenteditable]')) return
    if (event.button !== 0 && !pan) return
    // 不能在这里 preventDefault，也不能一按下就 setPointerCapture：
    // 前者会吞掉后续 dblclick；后者会让第二次 pointerdown 被重定向到 viewport，
    // dblclick 的目标随之变成 viewport，节点上的双击放大同样收不到事件。
    event.stopPropagation()
    const startCapture = () => viewport.current?.setPointerCapture(event.pointerId)
    if (pan) {
      startCapture()
      setInteracting(true)
      setPanningActive(true)
      gesture.current = {
        kind: 'pan',
        start: point,
        origin: point,
        moved: false,
        clearSelectionOnClick: !nodeId && event.button === 0 && !space.current,
      }
      return
    }
    if (nodeId) {
      if (wiringPickMode) {
        toggleComposerRef(nodeId)
        return
      }
      let ids = state.canvasSelectedNodeIds
      const isToggle = event.shiftKey || event.ctrlKey || event.metaKey
      if (isToggle) {
        ids = ids.includes(nodeId) ? ids.filter((id) => id !== nodeId) : [...ids, nodeId]
      } else if (!ids.includes(nodeId)) {
        ids = [nodeId]
      }
      state.setCanvasSelectedNodeIds(ids)
      const movingNodes = state.canvasNodes.filter((node) => ids.includes(node.id) && !node.locked)
      const movingIdSet = new Set(movingNodes.map((node) => node.id))
      const positions = movingNodes.map((node) => ({ id: node.id, position: { ...node.position } }))
      const movingBounds: SnapRect | undefined = movingNodes.length
        ? (() => {
            const minX = Math.min(...movingNodes.map((n) => n.position.x))
            const minY = Math.min(...movingNodes.map((n) => n.position.y))
            const maxX = Math.max(...movingNodes.map((n) => n.position.x + n.width))
            const maxY = Math.max(...movingNodes.map((n) => n.position.y + n.height))
            return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
          })()
        : undefined
      const snapOtherRects: SnapRect[] = state.canvasNodes
        .filter((n) => !n.groupCollapsed && !movingIdSet.has(n.id))
        .map((n) => ({ x: n.position.x, y: n.position.y, width: n.width, height: n.height }))
      gesture.current = {
        kind: 'drag',
        start: point,
        origin: point,
        moved: false,
        clickNodeId: !isToggle && ids.length > 1 ? nodeId : undefined,
        positions,
        positionMap: new Map(positions.map((item) => [item.id, item.position])),
        movingBounds,
        snapOtherRects,
      }
    } else {
      state.setCanvasSelectedNodeIds([])
      const willKeepPrompt = Boolean(composerPrompt.trim()) && composerPrompt !== autoPromptRef.current?.text
      if (!willKeepPrompt && !composerRefNodeIds.length) setComposerExpanded(false)
      const from = screenPoint(point)
      gesture.current = { kind: 'box', start: from, origin: point, moved: false }
    }
  }

  const pointerMove = (event: React.PointerEvent) => {
    const point = { x: event.clientX, y: event.clientY }
    if (pointers.current.has(event.pointerId)) pointers.current.set(event.pointerId, point)
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()]
      liveTransformRef.current = getPinchTransform({
        startTransform: pinch.current.transform,
        startCentroid: pinch.current.centroid,
        startDistance: pinch.current.distance,
        nextCentroid: screenPoint({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }),
        nextDistance: Math.hypot(a.x - b.x, a.y - b.y),
      })
      transformActiveRef.current = true
      scheduleTransformDom()
      return
    }
    const active = gesture.current
    if (!active) return
    const state = useStore.getState()
    // 超过拖拽阈值才捕获指针，单击 / 双击期间保持事件落在节点上。
    const capture = () => {
      if (viewport.current && !viewport.current.hasPointerCapture(event.pointerId)) {
        viewport.current.setPointerCapture(event.pointerId)
      }
    }
    if (active.kind === 'pan') {
      if (!active.moved && Math.hypot(point.x - active.origin.x, point.y - active.origin.y) >= 4) {
        active.moved = true
      }
      const cur = liveTransformRef.current
      liveTransformRef.current = {
        ...cur,
        x: cur.x + point.x - active.start.x,
        y: cur.y + point.y - active.start.y,
      }
      active.start = point
      transformActiveRef.current = true
      scheduleTransformDom()
    } else if (active.kind === 'wire' && active.wireSourceId) {
      if (!active.moved && Math.hypot(point.x - active.origin.x, point.y - active.origin.y) < 5) return
      if (!active.moved) {
        active.moved = true
        setInteracting(true)
        setPortMenu(null)
      }
      const sourceId = active.wireSourceId
      const wireOrigin = active.wireOriginWorld
      const localScreen = screenPoint(point)
      scheduleDragFrame(() => {
        const latest = useStore.getState()
        const world = screenToWorld(localScreen, liveTransformRef.current)
        const hitNode = [...latest.canvasNodes]
          .filter((node) => node.id !== sourceId && node.type !== 'generation' && !node.groupCollapsed)
          .sort((a, b) => b.zIndex - a.zIndex)
          .find((node) => world.x >= node.position.x && world.x <= node.position.x + node.width && world.y >= node.position.y && world.y <= node.position.y + node.height)
        const hitPending = Boolean(
          pendingTarget &&
          world.x >= pendingTarget.x &&
          world.x <= pendingTarget.x + pendingTarget.width &&
          world.y >= pendingTarget.y &&
          world.y <= pendingTarget.y + pendingTarget.height,
        )
        setWiringDraft({
          sourceId,
          from: wireOrigin || world,
          to: world,
          hoverNodeId: hitNode?.id || null,
          hoverPending: !hitNode && hitPending,
        })
      })
    } else if (active.kind === 'resize') {
      if (!active.moved && Math.hypot(point.x - active.origin.x, point.y - active.origin.y) < 3) return
      if (!active.moved) { capture(); checkpoint(); active.moved = true; setInteracting(true) }
      const node = state.canvasNodes.find((item) => item.id === active.resizeNodeId)
      if (!node) return
      const minWidth = node.type === 'text' ? 200 : 140
      const minHeight = node.type === 'text' ? 150 : 120
      const baseWidth = active.resizeWidth ?? node.width
      const baseHeight = active.resizeHeight ?? node.height
      const scale = liveTransformRef.current.scale
      const shiftHeld = event.shiftKey
      scheduleDragFrame(() => {
        if ((node.type === 'image' || node.type === 'task') && !shiftHeld && baseHeight > 0) {
          const aspect = baseWidth / baseHeight
          let width = Math.max(minWidth, Math.min(1200, Math.round(baseWidth + (point.x - active.start.x) / scale)))
          let height = Math.round(width / aspect)
          if (height < minHeight) {
            height = minHeight
            width = Math.max(minWidth, Math.min(1200, Math.round(height * aspect)))
          } else if (height > 1000) {
            height = 1000
            width = Math.max(minWidth, Math.min(1200, Math.round(height * aspect)))
          }
          useStore.getState().updateCanvasNode(node.id, { width, height })
        } else {
          const width = Math.max(
            minWidth,
            Math.min(1200, Math.round(baseWidth + (point.x - active.start.x) / scale)),
          )
          const height = Math.max(
            minHeight,
            Math.min(1000, Math.round(baseHeight + (point.y - active.start.y) / scale)),
          )
          useStore.getState().updateCanvasNode(node.id, { width, height })
        }
      })
    } else if (active.kind === 'pending-drag' && active.pendingOrigin) {
      if (!active.moved && Math.hypot(point.x - active.origin.x, point.y - active.origin.y) < 3) return
      active.moved = true
      const dx = (point.x - active.start.x) / liveTransformRef.current.scale
      const dy = (point.y - active.start.y) / liveTransformRef.current.scale
      const origin = active.pendingOrigin
      scheduleDragFrame(() => {
        setPendingTarget((cur) => (cur ? { ...cur, x: Math.round(origin.x + dx), y: Math.round(origin.y + dy) } : cur))
      })
    } else if (active.kind === 'drag' || active.kind === 'group-drag') {
      if (!active.moved && Math.hypot(point.x - active.origin.x, point.y - active.origin.y) < 3) return
      if (!active.moved) { capture(); checkpoint(); active.moved = true; setInteracting(true); if (active.kind === 'group-drag') suppressGroupClick.current = true }
      const rawDx = (point.x - active.start.x) / liveTransformRef.current.scale
      const rawDy = (point.y - active.start.y) / liveTransformRef.current.scale
      const snap =
        active.kind === 'drag' && active.movingBounds && active.snapOtherRects?.length
          ? computeSnapGuides(
              {
                x: active.movingBounds.x + rawDx,
                y: active.movingBounds.y + rawDy,
                width: active.movingBounds.width,
                height: active.movingBounds.height,
              },
              active.snapOtherRects,
              6 / liveTransformRef.current.scale,
              event.altKey,
            )
          : { dx: 0, dy: 0, guides: [] }
      const dx = rawDx + snap.dx
      const dy = rawDy + snap.dy
      const posMap = active.positionMap
      if (!posMap?.size) return
      scheduleDragFrame(() => {
        setSnapGuides(snap.guides)
        useStore.setState((latest) => ({
          canvasNodes: latest.canvasNodes.map((node) => {
            const origin = posMap.get(node.id)
            return origin ? { ...node, position: { x: origin.x + dx, y: origin.y + dy } } : node
          }),
        }))
      })
    } else {
      if (!active.moved && Math.hypot(point.x - active.origin.x, point.y - active.origin.y) < 4) return
      if (!active.moved) {
        active.moved = true
        capture()
        setInteracting(true)
      }
      const to = screenPoint(point)
      const boxStart = active.start
      scheduleDragFrame(() => {
        setBox({ from: boxStart, to })
        const curTransform = liveTransformRef.current
        const a = screenToWorld({ x: Math.min(boxStart.x, to.x), y: Math.min(boxStart.y, to.y) }, curTransform)
        const b = screenToWorld({ x: Math.max(boxStart.x, to.x), y: Math.max(boxStart.y, to.y) }, curTransform)
        const latest = useStore.getState()
        latest.setCanvasSelectedNodeIds(
          latest.canvasNodes
            .filter(
              (node) =>
                !node.groupCollapsed &&
                node.position.x < b.x &&
                node.position.x + node.width > a.x &&
                node.position.y < b.y &&
                node.position.y + node.height > a.y,
            )
            .map((node) => node.id),
        )
      })
    }
  }

  const pointerUp = (event: React.PointerEvent) => {
    if (event.type === 'pointercancel') {
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current)
        dragRafRef.current = null
      }
      pendingDragFrameRef.current = null
    } else {
      flushDragFrame()
    }
    if (transformActiveRef.current) {
      commitLiveTransform()
    }
    const active = gesture.current
    if (event.type !== 'pointercancel' && active?.kind === 'drag' && !active.moved && active.clickNodeId) {
      useStore.getState().setCanvasSelectedNodeIds([active.clickNodeId])
    } else if (event.type !== 'pointercancel' && active?.kind === 'pending-drag' && !active.moved) {
      setComposerExpanded(true)
      setComposerFocusSignal((n) => n + 1)
    } else if (event.type !== 'pointercancel' && active?.kind === 'pan' && !active.moved && active.clearSelectionOnClick) {
      useStore.getState().setCanvasSelectedNodeIds([])
      setMenu(null)
      setPortMenu(null)
      const willKeepPrompt = Boolean(composerPrompt.trim()) && composerPrompt !== autoPromptRef.current?.text
      if (!willKeepPrompt && !composerRefNodeIds.length) setComposerExpanded(false)
    } else if (event.type !== 'pointercancel' && active?.kind === 'wire' && active.wireSourceId) {
      const sourceId = active.wireSourceId
      const state = useStore.getState()
      const sourceNode = state.canvasNodes.find((item) => item.id === sourceId)
      if (!active.moved) {
        if (sourceNode) {
          setPortMenu({
            nodeId: sourceId,
            x: Math.min(event.clientX + 10, window.innerWidth - 220),
            y: Math.min(Math.max(16, event.clientY - 24), window.innerHeight - 280),
          })
        }
      } else {
        const world = screenToWorld(screenPoint({ x: event.clientX, y: event.clientY }), state.canvasTransform)
        const hitNode = [...state.canvasNodes]
          .filter((node) => node.id !== sourceId && node.type !== 'generation' && !node.groupCollapsed)
          .sort((a, b) => b.zIndex - a.zIndex)
          .find((node) => world.x >= node.position.x && world.x <= node.position.x + node.width && world.y >= node.position.y && world.y <= node.position.y + node.height)
        const hitPending = Boolean(
          pendingTarget &&
          world.x >= pendingTarget.x &&
          world.x <= pendingTarget.x + pendingTarget.width &&
          world.y >= pendingTarget.y &&
          world.y <= pendingTarget.y + pendingTarget.height,
        )
        const sz = computeSizeFromRatioParam(composerSize, 260)
        clearAutoLoadedPrompt()
        setComposerOriginRefOverride(null)
        if (hitNode) {
          const shareCurrent = composerRefNodeIds.includes(sourceId) || composerRefNodeIds.includes(hitNode.id)
          const nextRefs = mergeCanvasRefIds(
            shareCurrent ? composerRefNodeIds : [],
            [],
            [sourceId, hitNode.id],
            state.canvasNodes,
            state.tasks,
          )
          setComposerRefNodeIds(nextRefs)
          const nextRect = computePendingTargetRect(nextRefs, state.canvasNodes, sz)
          setPendingTarget(nextRect)
          ensureRectVisible(nextRect)
          setComposerExpanded(true)
          setComposerFocusSignal((n) => n + 1)
          state.showToast('已连接参考素材，请在底部创作框输入生成描述', 'success')
        } else if (hitPending && pendingTarget) {
          const nextRefs = mergeCanvasRefIds(composerRefNodeIds, [], [sourceId], state.canvasNodes, state.tasks)
          setComposerRefNodeIds(nextRefs)
          setComposerExpanded(true)
          setComposerFocusSignal((n) => n + 1)
        } else {
          const keepCurrent = composerRefNodeIds.includes(sourceId)
          const nextRefs = mergeCanvasRefIds(
            keepCurrent ? composerRefNodeIds : [],
            [],
            [sourceId],
            state.canvasNodes,
            state.tasks,
          )
          setComposerRefNodeIds(nextRefs)
          const dropRect = findFreeCanvasRect(
            { x: Math.round(world.x), y: Math.round(world.y - sz.height / 2) },
            sz,
            state.canvasNodes,
            24,
          )
          setPendingTarget({ x: dropRect.x, y: dropRect.y, width: sz.width, height: sz.height })
          setComposerExpanded(true)
          setComposerFocusSignal((n) => n + 1)
        }
      }
      setWiringDraft(null)
    } else if (event.type === 'pointercancel') {
      setWiringDraft(null)
    }
    pointers.current.delete(event.pointerId)
    pinch.current = null
    gesture.current = null
    setSnapGuides([])
    setInteracting(false)
    setPanningActive(false)
    setBox(null)
    if (viewport.current?.hasPointerCapture(event.pointerId)) {
      viewport.current.releasePointerCapture(event.pointerId)
    }
  }

  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const wheel = (event: WheelEvent) => {
      const target = event.target as Element | null
      if (target?.closest('[data-canvas-ui],input,select')) return
      if (target instanceof HTMLTextAreaElement && document.activeElement === target && target.scrollHeight > target.clientHeight) {
        return
      }
      event.preventDefault()
      const cur = liveTransformRef.current
      const wheelAction = computeWheelGesture(interactionModeRef.current, event)
      if (wheelAction.kind === 'pan') {
        liveTransformRef.current = {
          ...cur,
          x: cur.x + wheelAction.dx,
          y: cur.y + wheelAction.dy,
        }
      } else {
        liveTransformRef.current = zoomByDelta(cur, screenPoint({ x: event.clientX, y: event.clientY }), event.deltaY)
      }
      transformActiveRef.current = true
      element.classList.add('is-wheel-zooming')
      scheduleTransformDom()
      if (wheelCommitTimerRef.current !== null) window.clearTimeout(wheelCommitTimerRef.current)
      wheelCommitTimerRef.current = window.setTimeout(commitLiveTransform, 120)
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [commitLiveTransform, scheduleTransformDom])

  const removeSelected = useCallback(() => {
    const state = useStore.getState()
    if (!state.canvasSelectedNodeIds.length) return
    const ids = state.canvasSelectedNodeIds.filter((id) => !state.canvasNodes.find((node) => node.id === id)?.locked)
    if (!ids.length) {
      state.showToast('所选节点已锁定，请先解锁后再删除', 'info')
      return
    }
    checkpoint()
    state.removeCanvasNodes(ids)
    setMenu(null)
  }, [checkpoint])

  const removeSingleNode = useCallback(
    (nodeId: string) => {
      const state = useStore.getState()
      const node = state.canvasNodes.find((item) => item.id === nodeId)
      if (!node) return
      if (node.locked) {
        state.showToast('节点已锁定，请先解锁后再删除', 'info')
        return
      }
      checkpoint()
      state.removeCanvasNodes([nodeId])
      setMenu(null)
    },
    [checkpoint],
  )

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && shortcutHelpOpen) {
        event.preventDefault()
        setShortcutHelpOpen(false)
        return
      }
      if (editable(event.target) || !loaded) return
      const state = useStore.getState()
      const modifier = event.ctrlKey || event.metaKey
      if (event.code === 'Space' && event.target instanceof Element && event.target.closest('button, [data-canvas-ui]')) return
      if (event.code === 'Space') {
        event.preventDefault()
        space.current = true
        setSpacePressed(true)
      } else if (modifier && event.key.toLowerCase() === 'c' && state.canvasSelectedNodeIds.length) {
        event.preventDefault()
        clipboard.current = structuredClone(
          state.canvasNodes.filter((node) => state.canvasSelectedNodeIds.includes(node.id)),
        )
        state.showToast(`已复制 ${clipboard.current.length} 个节点`, 'success')
      } else if (modifier && event.key.toLowerCase() === 'v' && clipboard.current.length) {
        event.preventDefault()
        duplicateNodes(clipboard.current)
      } else if (modifier && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        undo(event.shiftKey)
      } else if (modifier && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        undo(true)
      } else if (modifier && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        state.setCanvasSelectedNodeIds(state.canvasNodes.map((node) => node.id))
      } else if (modifier && event.shiftKey && event.key.toLowerCase() === 'g') {
        event.preventDefault()
        toggleSelectedGroups()
      } else if (modifier && event.key.toLowerCase() === 'g') {
        event.preventDefault()
        groupSelected()
      } else if (modifier && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void save()
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        removeSelected()
      } else if (event.key.toLowerCase() === 'f') {
        focusSelected()
      } else if (event.key === '?' || (event.shiftKey && event.key === '/')) {
        event.preventDefault()
        setShortcutHelpOpen((open) => !open)
      } else if (event.key.toLowerCase() === 'v') {
        setTool('select')
      } else if (event.key.toLowerCase() === 'h') {
        setTool('hand')
      } else if (event.key === 'Escape') {
        setShortcutHelpOpen(false)
        setMenu(null)
        setPortMenu(null)
        setWiringPickMode(false)
        setWiringDraft(null)
        gesture.current = null
        state.setCanvasSelectedNodeIds([])
      }
    }
    const release = () => {
      space.current = false
      setSpacePressed(false)
    }
    const keyup = (event: KeyboardEvent) => { if (event.code === 'Space') release() }
    const paste = (event: ClipboardEvent) => {
      if (editable(event.target) || !loaded) return
      const files = Array.from(event.clipboardData?.files || []).filter((file) => file.type.startsWith('image/'))
      if (files.length) {
        event.preventDefault()
        void importFiles(files)
      }
    }
    window.addEventListener('keydown', keydown)
    window.addEventListener('keyup', keyup)
    window.addEventListener('blur', release)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('keyup', keyup)
      window.removeEventListener('blur', release)
      window.removeEventListener('paste', paste)
    }
  }, [loaded, undo, save, removeSelected, libraryOpen, shortcutHelpOpen])

  const collapsedGroupIds = useMemo(
    () => new Set(nodes.filter((node) => node.groupId && node.groupCollapsed).map((node) => node.groupId)),
    [nodes],
  )
  const visibleNodes = useMemo(() => nodes.filter((node) => !node.groupCollapsed), [nodes])
  const visibleNodeIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes])
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const pinnedRefSet = useMemo(() => new Set(composerRefNodeIds), [composerRefNodeIds])
  const rewriteBusySet = useMemo(() => new Set(promptRewriteBusy), [promptRewriteBusy])

  const overviewNodes = useMemo(
    () => [
      ...visibleNodes,
      ...Array.from(collapsedGroupIds)
        .map((groupId) => {
          const members = nodes.filter((node) => node.groupId === groupId)
          const first = members[0]
          if (!first) return null
          const x = Math.min(...members.map((node) => node.position.x)) - 32
          const y = Math.min(...members.map((node) => node.position.y)) - 56
          return { ...first, id: `canvas-overview-${groupId}`, position: { x, y }, width: 210, height: 62 }
        })
        .filter((node): node is CanvasNode => Boolean(node)),
    ],
    [collapsedGroupIds, nodes, visibleNodes],
  )

  const setViewTransformNow = useCallback((next: CanvasTransform) => {
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current)
      wheelCommitTimerRef.current = null
    }
    if (transformRafRef.current !== null) {
      window.cancelAnimationFrame(transformRafRef.current)
      transformRafRef.current = null
    }
    viewport.current?.classList.remove('is-wheel-zooming')
    transformActiveRef.current = false
    liveTransformRef.current = next
    applyTransformDom(next, false)
    useStore.getState().setCanvasTransform(next)
  }, [applyTransformDom])

  const fit = () => {
    const element = viewport.current
    if (!element) return
    if (!overviewNodes.length) {
      setViewTransformNow({ scale: 1, x: 0, y: 0 })
      return
    }
    const x = Math.min(...overviewNodes.map((node) => node.position.x))
    const y = Math.min(...overviewNodes.map((node) => node.position.y))
    const width = Math.max(...overviewNodes.map((node) => node.position.x + node.width)) - x
    const height = Math.max(...overviewNodes.map((node) => node.position.y + node.height)) - y
    const availableWidth = element.clientWidth - (libraryOpen || promptLibraryOpen ? 310 : 0) - 80
    const next = fitToRect(
      { x, y, width, height },
      { width: Math.max(200, availableWidth), height: Math.max(200, element.clientHeight - 200) },
      80,
    )
    setViewTransformNow({ ...next, x: next.x + 60, y: next.y + 40 })
  }

  const focusNodesList = (targets: CanvasNode[]) => {
    const x = Math.min(...targets.map((node) => node.position.x))
    const y = Math.min(...targets.map((node) => node.position.y))
    const right = Math.max(...targets.map((node) => node.position.x + node.width))
    const bottom = Math.max(...targets.map((node) => node.position.y + node.height))
    const element = viewport.current
    if (!element) return
    const scale = Math.min(
      1.35,
      Math.max(0.35, Math.min((element.clientWidth - 200) / Math.max(1, right - x), (element.clientHeight - 240) / Math.max(1, bottom - y))),
    )
    setViewTransformNow({
      scale,
      x: element.clientWidth / 2 - ((x + right) / 2) * scale,
      y: element.clientHeight / 2 - ((y + bottom) / 2) * scale - 24,
    })
  }

  const focusSelected = () => {
    const state = useStore.getState()
    const targets = state.canvasNodes.filter((node) => state.canvasSelectedNodeIds.includes(node.id))
    if (!targets.length) {
      state.showToast('请先选择要聚焦的节点', 'info')
      return
    }
    focusNodesList(targets)
  }

  const focusNodeById = (nodeId: string) => {
    const state = useStore.getState()
    const target = state.canvasNodes.find((node) => node.id === nodeId)
    if (!target) return
    state.setCanvasSelectedNodeIds([nodeId])
    focusNodesList([target])
  }

  const tidyArrangeSelected = () => {
    const state = useStore.getState()
    const targets = state.canvasNodes.filter((node) => state.canvasSelectedNodeIds.includes(node.id) && !node.locked)
    if (targets.length < 2) return
    checkpoint()
    const nextPositions = computeTidyGridLayout(targets, 24)
    useStore.setState({
      canvasNodes: state.canvasNodes.map((node) => {
        const pos = nextPositions.get(node.id)
        return pos ? { ...node, position: pos } : node
      }),
    })
    state.showToast('已整齐排列选中节点', 'success')
  }

  const downloadSelectedNodes = async () => {
    const state = useStore.getState()
    const imageIds = state.canvasNodes
      .filter((node) => state.canvasSelectedNodeIds.includes(node.id))
      .map((node) => getCanvasImageId(node, state.tasks))
      .filter((id): id is string => Boolean(id))
    if (!imageIds.length) {
      state.showToast('所选节点中没有可下载的图片', 'info')
      return
    }
    const result = await downloadImageIds(imageIds, 'canvas-selection')
    if (result.failCount) state.showToast(`有 ${result.failCount} 张图片下载失败`, 'error')
  }

  const arrange = () => {
    const state = useStore.getState()
    const ids = state.canvasSelectedNodeIds.length ? state.canvasSelectedNodeIds : state.canvasNodes.map((node) => node.id)
    if (!ids.length) return
    checkpoint()
    const targetNodes = state.canvasNodes.filter((node) => ids.includes(node.id))
    const selectedIds = new Set(ids)
    const layers = new Map<string, number>()
    const visiting = new Set<string>()
    const layerFor = (node: CanvasNode): number => {
      if (layers.has(node.id)) return layers.get(node.id)!
      if (visiting.has(node.id)) return 0
      visiting.add(node.id)
      const parents = [...(node.sourceNodeIds ?? []), ...(node.parentNodeId ? [node.parentNodeId] : [])]
        .map((id) => state.canvasNodes.find((item) => item.id === id))
        .filter((item): item is CanvasNode => Boolean(item && selectedIds.has(item.id)))
      const layer = parents.length ? Math.max(...parents.map(layerFor)) + 1 : 0
      visiting.delete(node.id)
      layers.set(node.id, layer)
      return layer
    }
    targetNodes.forEach(layerFor)
    const columns = new Map<number, CanvasNode[]>()
    targetNodes.forEach((node) => {
      const list = columns.get(layers.get(node.id) ?? 0) ?? []
      list.push(node)
      columns.set(layers.get(node.id) ?? 0, list)
    })
    const origin = centerPoint()
    const columnOffsets = new Map<number, Map<string, number>>()
    columns.forEach((column, layer) => {
      const gap = 28
      const totalHeight = column.reduce((sum, node) => sum + node.height, 0) + Math.max(0, column.length - 1) * gap
      let top = origin.y - totalHeight / 2
      const offsets = new Map<string, number>()
      column.forEach((node) => {
        offsets.set(node.id, top)
        top += node.height + gap
      })
      columnOffsets.set(layer, offsets)
    })
    useStore.setState({
      canvasNodes: state.canvasNodes.map((node) => {
        if (!selectedIds.has(node.id) || node.locked) return node
        const layer = layers.get(node.id) ?? 0
        return {
          ...node,
          position: { x: origin.x - 360 + layer * 390, y: columnOffsets.get(layer)?.get(node.id) ?? origin.y },
        }
      }),
    })
    fit()
  }

  const openImageEditor = async (nodeId: string, mode?: ImageAnnotatorMode, brushUsage?: ImageAnnotatorBrushUsage) => {
    const state = useStore.getState()
    const node = state.canvasNodes.find((item) => item.id === nodeId)
    if (!node) return
    const imageId = getCanvasImageId(node, state.tasks)
    if (!imageId) {
      state.showToast('当前节点没有可编辑的图片', 'info')
      return
    }
    setImageEditor({ nodeId, imageId, mode, brushUsage, comments: node.comments })
  }

  const applyImageEdit = async (nodeId: string, result: CanvasImageEditResult) => {
    const imageIds = result.imageIds
    if (!imageIds.length) return
    checkpoint()
    const state = useStore.getState()
    const source = state.canvasNodes.find((node) => node.id === nodeId)
    if (!source) return
    const maskImageId = result.maskDataUrl ? await storeImage(result.maskDataUrl, 'mask') : undefined
    const comments = result.comments !== undefined ? result.comments : source.comments

    const primaryStored = await getImage(imageIds[0]).catch(() => undefined)
    const isMetaOnly = Boolean(result.comments !== undefined || result.maskDataUrl)
    const primarySize = !isMetaOnly && primaryStored?.width && primaryStored?.height
      ? computeAspectFittedNodeSize(primaryStored.width, primaryStored.height, 320, 150)
      : { width: source.width, height: source.height }
    const sourcePrompt = (source.prompt || (source.taskId ? state.tasks.find((t) => t.id === source.taskId)?.prompt : '') || '').trim()

    state.updateCanvasNode(nodeId, {
      type: 'image',
      imageId: imageIds[0],
      imageUrl: undefined,
      taskId: undefined,
      outputIndex: undefined,
      completedTaskId: undefined,
      ...(sourcePrompt ? { prompt: sourcePrompt } : {}),
      width: primarySize.width,
      height: primarySize.height,
      label:
        imageIds.length > 1
          ? '宫格图片 1'
          : result.comments?.length
            ? '评论锚点图片'
            : result.maskDataUrl
              ? '遮罩图片'
              : source.label || '编辑图片',
      ...(maskImageId ? { maskImageId, maskTargetImageId: imageIds[0] } : {}),
      comments,
    })

    if (imageIds.length > 1) {
      const maxZ = Math.max(0, ...state.canvasNodes.map((node) => node.zIndex))
      const extraNodes: CanvasNode[] = []
      for (const [index, imageId] of imageIds.slice(1).entries()) {
        const stored = await getImage(imageId).catch(() => undefined)
        const size = computeAspectFittedNodeSize(stored?.width, stored?.height, 300, 150)
        extraNodes.push({
          id: createLocalId('canvas-grid'),
          type: 'image',
          imageId,
          label: `宫格图片 ${index + 2}`,
          ...(sourcePrompt ? { prompt: sourcePrompt } : {}),
          sourceNodeIds: [nodeId],
          position: { x: source.position.x + (index + 1) * (primarySize.width + 28), y: source.position.y },
          width: size.width,
          height: size.height,
          zIndex: maxZ + index + 1,
        })
      }
      useStore.setState((current) => ({
        canvasNodes: [...current.canvasNodes, ...extraNodes],
        canvasSelectedNodeIds: [nodeId, ...extraNodes.map((node) => node.id)],
      }))
    } else if (result.maskDataUrl || (result.comments?.length ?? 0) > 0) {
      clearAutoLoadedPrompt()
      setComposerOriginRefOverride(null)
      const nextRefs = mergeCanvasRefIds(composerRefNodeIds, state.canvasSelectedNodeIds, [nodeId], state.canvasNodes, state.tasks)
      setComposerRefNodeIds(nextRefs)
      const sz = computeSizeFromRatioParam(composerSize, 260)
      const nextRect = computePendingTargetRect(nextRefs, state.canvasNodes, sz)
      setPendingTarget(nextRect)
      ensureRectVisible(nextRect)
      setComposerExpanded(true)
      setComposerFocusSignal((n) => n + 1)
    }
    setImageEditor(null)
    state.showToast(
      imageIds.length > 1
        ? `已切分为 ${imageIds.length} 张图片`
        : result.maskDataUrl
          ? '遮罩已保存到图片，可直接输入修改要求生成'
          : result.comments?.length
            ? '评论锚点已保存到图片，可直接输入修改要求生成'
            : '图片编辑结果已更新到画布',
      'success',
    )
  }

  const exportProject = async () => {
    try {
      const state = useStore.getState()
      const portable = await Promise.all(
        state.canvasNodes.map(async (node) => {
          const imageId = getCanvasImageId(node, state.tasks)
          const imageUrl = imageId ? await ensureImageCached(imageId) : node.imageUrl
          if (imageId && !imageUrl) throw new Error('有图片无法读取，请重新导入后导出。')
          return node.type === 'generation'
            ? { ...node, taskId: undefined, completedTaskId: undefined }
            : imageUrl
              ? { ...node, type: 'image' as const, imageUrl, imageId: undefined, taskId: undefined }
              : node
        }),
      )
      const project: CanvasProject = {
        id: 'default',
        name: state.canvasProjectName,
        nodes: portable,
        viewTransform: state.canvasTransform,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      const url = URL.createObjectURL(new Blob([JSON.stringify(project)], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = `${state.canvasProjectName.replace(/[\\/:*?"<>|]/g, '_')}.json`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      useStore.getState().showToast(error instanceof Error ? error.message : '导出失败', 'error')
    }
  }

  const importProject = async (file?: File) => {
    if (!file) return
    try {
      const project = normalizeCanvasProject(JSON.parse(await file.text()))
      if (!project) throw new Error('不是有效的画布工程')
      checkpoint()
      const remap = new Map(project.nodes.map((node) => [node.id, createLocalId('canvas-import')]))
      const incoming = project.nodes.map((node) => ({
        ...node,
        id: remap.get(node.id)!,
        sourceNodeIds: node.sourceNodeIds?.map((id) => remap.get(id)!).filter(Boolean),
        parentNodeId: node.parentNodeId ? remap.get(node.parentNodeId) : undefined,
      }))
      useStore.setState((state) => ({
        canvasNodes: [...state.canvasNodes, ...incoming],
        canvasSelectedNodeIds: incoming.map((node) => node.id),
      }))
      fit()
      useStore.getState().showToast('工程已加入当前画布', 'success')
    } catch (error) {
      useStore.getState().showToast(error instanceof Error ? error.message : '工程导入失败', 'error')
    }
  }

  const openMenu = (event: React.MouseEvent, nodeId?: string) => {
    event.preventDefault()
    event.stopPropagation()
    setPortMenu(null)
    if (nodeId) {
      const selectedIds = useStore.getState().canvasSelectedNodeIds
      if (!selectedIds.includes(nodeId)) useStore.getState().setCanvasSelectedNodeIds([nodeId])
    }
    setMenu({
      nodeId,
      x: Math.min(event.clientX, window.innerWidth - 210),
      y: Math.min(event.clientY, window.innerHeight - 330),
      point: screenToWorld(screenPoint({ x: event.clientX, y: event.clientY }), useStore.getState().canvasTransform),
    })
  }

  const activeRefIds = useMemo(
    () =>
      composerRefNodeIds.length > 0
        ? composerRefNodeIds
        : inspectedGeneratedNode
          ? inspectedOriginRefs.canvasSourceIds
          : selected.filter((id) => {
              const n = nodes.find((item) => item.id === id)
              if (!n) return false
              if (n.type === 'task' && !n.imageId && tasks.some((t) => t.id === n.taskId && t.status === 'running')) {
                return false
              }
              return true
            }),
    [composerRefNodeIds, inspectedGeneratedNode, inspectedOriginRefs.canvasSourceIds, nodes, selected, tasks],
  )

  const composerSelection = useMemo(
    () => resolveSmartComposerSelection(activeRefIds, nodes, tasks),
    [activeRefIds, nodes, tasks],
  )

  const composerRefIndexByNodeId = useMemo(() => {
    const map = new Map<string, number>()
    composerSelection.imageNodes.forEach((item) => map.set(item.node.id, item.index))
    return map
  }, [composerSelection.imageNodes])

  const pinnedTextNodeIds = useMemo(
    () => new Set(composerRefNodeIds),
    [composerRefNodeIds],
  )

  const activeWorkflowNodes = useMemo(
    () => [
      ...composerSelection.imageNodes.map((ref) => ref.node),
      ...composerSelection.textNodes,
    ],
    [composerSelection.imageNodes, composerSelection.textNodes],
  )

  const canSubmitComposer = Boolean(
    composerPrompt.trim() ||
    composerSelection.textNodes.some((item) => Boolean(item.prompt?.trim())) ||
    composerSelection.imageNodes.some((ref) => Boolean(ref.node.maskImageId || ref.node.comments?.length)),
  )

  const selectedVisibleNodes = useMemo(
    () => nodes.filter((node) => selected.includes(node.id) && !node.groupCollapsed),
    [nodes, selected],
  )

  const selectedHasGroup = selected.some((id) => Boolean(nodes.find((node) => node.id === id)?.groupId))
  const selectedAllLocked = selected.length > 0 && selected.every((id) => Boolean(nodes.find((node) => node.id === id)?.locked))

  const selectionScreenRect: ScreenRect | null = useMemo(() => {
    if (!selectedVisibleNodes.length) return null
    const minX = Math.min(...selectedVisibleNodes.map((n) => n.position.x))
    const minY = Math.min(...selectedVisibleNodes.map((n) => n.position.y))
    const maxX = Math.max(...selectedVisibleNodes.map((n) => n.position.x + n.width))
    const maxY = Math.max(...selectedVisibleNodes.map((n) => n.position.y + n.height))
    const left = minX * transform.scale + transform.x
    const top = minY * transform.scale + transform.y
    const right = maxX * transform.scale + transform.x
    const bottom = maxY * transform.scale + transform.y
    return { left, top, right, bottom, width: right - left, height: bottom - top }
  }, [selectedVisibleNodes, transform.scale, transform.x, transform.y])

  const singleSelectedMedia = useMemo(() => {
    if (selectedVisibleNodes.length !== 1) return null
    const node = selectedVisibleNodes[0]
    if (node.type !== 'image' && node.type !== 'task') return null
    const task = node.taskId ? tasks.find((t) => t.id === node.taskId) : undefined
    const imageId = getCanvasImageId(node, tasks)
    if (!imageId && task?.status === 'running') return null
    const compareSources = getSmartCompareSources(node, nodes, tasks)
    const refIndex = composerRefIndexByNodeId.get(node.id)
    const canRegenerate = Boolean(
      (node.sourceNodeIds?.length && node.sourceNodeIds.some((id) => nodes.some((item) => item.id === id))) ||
      node.prompt?.trim() ||
      task?.prompt?.trim(),
    )
    return {
      node,
      imageId,
      canEdit: Boolean(imageId),
      compareSources,
      isPinnedRef: refIndex !== undefined,
      refLabel: refIndex !== undefined ? `@图${refIndex + 1}` : undefined,
      canRegenerate,
    }
  }, [composerRefIndexByNodeId, nodes, selectedVisibleNodes, tasks])

  const compareTarget = useMemo(() => {
    if (!compareNodeId) return null
    const node = nodes.find((item) => item.id === compareNodeId)
    if (!node) return null
    const afterImageId = getCanvasImageId(node, tasks)
    if (!afterImageId) return null
    const sources = getSmartCompareSources(node, nodes, tasks)
    if (!sources.length) return null
    return { node, afterImageId, sources }
  }, [compareNodeId, nodes, tasks])

  const path = (from: Point, to: Point) => {
    const curve = Math.max(52, Math.abs(to.x - from.x) * 0.45)
    return `M ${from.x} ${from.y} C ${from.x + curve} ${from.y}, ${to.x - curve} ${to.y}, ${to.x} ${to.y}`
  }

  const menuNode = nodes.find((node) => node.id === menu?.nodeId)
  const menuNodeCompare = menuNode ? getSmartCompareSources(menuNode, nodes, tasks) : []
  const groupFrames = useMemo(
    () =>
      Array.from(new Set(nodes.map((node) => node.groupId).filter((id): id is string => Boolean(id)))).map(
        (groupId) => {
          const members = nodes.filter((node) => node.groupId === groupId)
          const x = Math.min(...members.map((node) => node.position.x)) - 32
          const y = Math.min(...members.map((node) => node.position.y)) - 56
          const right = Math.max(...members.map((node) => node.position.x + node.width)) + 32
          const bottom = Math.max(...members.map((node) => node.position.y + node.height)) + 32
          return {
            groupId,
            name: members.find((node) => node.groupName)?.groupName || '未命名分组',
            collapsed: members.every((node) => node.groupCollapsed),
            count: members.length,
            x,
            y,
            width: right - x,
            height: bottom - y,
          }
        },
      ),
    [nodes],
  )

  const portMenuNode = nodes.find((node) => node.id === portMenu?.nodeId)

  // 通过 Ref 稳定传给 CanvasNodeCard 的回调引用，恢复 React.memo 生效
  const pointerDownRef = useRef(pointerDown)
  pointerDownRef.current = pointerDown
  const resizePointerDownRef = useRef(resizePointerDown)
  resizePointerDownRef.current = resizePointerDown
  const openMenuRef = useRef(openMenu)
  openMenuRef.current = openMenu
  const portPointerDownRef = useRef(portPointerDown)
  portPointerDownRef.current = portPointerDown
  const retryTaskNodeRef = useRef(retryTaskNode)
  retryTaskNodeRef.current = retryTaskNode

  const onCardPointerDown = useCallback((event: React.PointerEvent, nodeId: string) => pointerDownRef.current(event, nodeId), [])
  const onCardResizeStart = useCallback((event: React.PointerEvent, nodeId: string) => resizePointerDownRef.current(event, nodeId), [])
  const onCardMenu = useCallback((event: React.MouseEvent, nodeId: string) => openMenuRef.current(event, nodeId), [])
  const onCardPortPointerDown = useCallback((event: React.PointerEvent, nodeId: string) => portPointerDownRef.current(event, nodeId), [])
  const onCardRetry = useCallback((target: CanvasNode) => { void retryTaskNodeRef.current(target) }, [])
  const onCardPromptLibrary = useCallback((id: string) => {
    setPromptLibraryTarget(id)
    setLibraryOpen(false)
    setPromptLibraryOpen(true)
  }, [])
  const onCardPromptRewrite = useCallback((id: string, profileId: string) => {
    const state = useStore.getState()
    const current = state.canvasNodes.find((item) => item.id === id)?.prompt?.trim()
    if (!current) return
    setPromptRewriteBusy((items) => {
      if (items.includes(id)) return items
      const profile = state.settings.profiles.find((item) => item.id === profileId) || getAgentTextApiProfile(state.settings)
      if (!profile || !isAgentTextApiProfile(profile)) {
        state.showToast('请先在设置中配置 Agent 文本模型', 'error')
        return items
      }
      state.showToast('正在使用 AI 润色提示词…', 'info')
      void rewriteCanvasPrompt({ settings: state.settings, profile, prompt: current })
        .then((rewritten) => {
          useStore.getState().updateCanvasNode(id, { prompt: rewritten })
          useStore.getState().showToast('提示词已润色', 'success')
        })
        .catch((error: unknown) => {
          useStore.getState().showToast(error instanceof Error ? error.message : 'AI 润色失败', 'error')
        })
        .finally(() => setPromptRewriteBusy((prev) => prev.filter((item) => item !== id)))
      return [...items, id]
    })
  }, [])
  const onCardAdoptLegacyGeneration = useCallback((legacyNode: CanvasNode) => {
    const state = useStore.getState()
    const legacySources = (legacyNode.sourceNodeIds ?? []).filter((id) =>
      state.canvasNodes.some((item) => item.id === id && item.type !== 'generation' && !item.groupCollapsed),
    )
    const remainingNodes = state.canvasNodes.filter((item) => item.id !== legacyNode.id)
    checkpoint()
    state.removeCanvasNodes([legacyNode.id])
    setComposerRefNodeIds(legacySources)
    state.setCanvasSelectedNodeIds(legacySources)
    if (legacySources.length > 0) {
      const sz = computeSizeFromRatioParam(composerSize, 260)
      setPendingTarget(computePendingTargetRect(legacySources, remainingNodes, sz))
    }
    if (legacyNode.prompt) setComposerPrompt(legacyNode.prompt)
    setComposerExpanded(true)
    setComposerFocusSignal((n) => n + 1)
    state.showToast('已将旧节点提示词与参考图移入创作框，并清理旧卡片', 'success')
  }, [checkpoint, composerSize, computePendingTargetRect])
  const onCardConvertLegacyToText = useCallback((legacyNode: CanvasNode) => {
    checkpoint()
    const state = useStore.getState()
    state.updateCanvasNode(legacyNode.id, {
      type: 'text',
      label: legacyNode.label && legacyNode.label !== 'API 生成' ? legacyNode.label : '提示词便签',
      width: 280,
      height: 220,
    })
    state.showToast('已转为提示词便签', 'success')
  }, [checkpoint])

  const sideDrawerClass = libraryOpen
    ? 'has-side-drawer has-library'
    : promptLibraryOpen
      ? 'has-side-drawer has-prompt-library'
      : ''

  const workspaceClasses = [
    'canvas-workspace',
    tool === 'hand' ? 'hand-tool' : '',
    spacePressed ? 'is-space-pan' : '',
    panningActive ? 'is-panning' : '',
    interacting ? 'is-interacting' : '',
    wiringDraft || wiringPickMode ? 'is-wiring' : '',
    sideDrawerClass,
  ]
    .filter(Boolean)
    .join(' ')

  const gridStep = Math.max(12, 24 * transform.scale)
  const gridOx = (((transform.x + 140) % gridStep) + gridStep) % gridStep
  const gridOy = (((transform.y + 140) % gridStep) + gridStep) % gridStep
  const viewLeft = -transform.x / transform.scale - 120
  const viewTop = -transform.y / transform.scale - 120
  const viewRight = (viewportSize.width - transform.x) / transform.scale + 120
  const viewBottom = (viewportSize.height - transform.y) / transform.scale + 120

  const canvasAssetCount = useMemo(
    () => nodes.filter((node) => node.type !== 'text' && node.type !== 'generation').length,
    [nodes],
  )
  const selectedHasDownloadable = useMemo(
    () => selected.some((id) => {
      const node = nodeById.get(id)
      return Boolean(node && getCanvasImageId(node, tasks))
    }),
    [nodeById, selected, tasks],
  )

  return (
    <div
      ref={viewport}
      className={workspaceClasses}
      data-standalone={!isPoolBuild || undefined}
      onPointerDown={(event) => pointerDown(event)}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerUp}
      onDoubleClick={(event) => {
        if (!loaded) return
        if ((event.target as Element).closest('[data-canvas-ui], [data-canvas-node], .canvas-group-frame, .canvas-pending-target, button, input, textarea, select')) {
          return
        }
        const worldPoint = screenToWorld(screenPoint({ x: event.clientX, y: event.clientY }), liveTransformRef.current)
        const sz = computeSizeFromRatioParam(composerSize, 260)
        const dropRect = findFreeCanvasRect(
          { x: Math.round(worldPoint.x - sz.width / 2), y: Math.round(worldPoint.y - sz.height / 2) },
          sz,
          useStore.getState().canvasNodes,
          24,
        )
        setPendingTarget({ x: dropRect.x, y: dropRect.y, width: sz.width, height: sz.height })
        setComposerExpanded(true)
        setComposerFocusSignal((n) => n + 1)
      }}
      onContextMenu={(event) => {
        if (!(event.target as Element).closest('[data-canvas-ui],input,textarea,select')) openMenu(event)
      }}
      onDragOver={(event) => {
        if (!loaded) return
        if (event.dataTransfer.types.includes(CANVAS_LIBRARY_DRAG_MIME)) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          return
        }
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
          setDropActive(true)
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropActive(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        setDropActive(false)
        if (!loaded) return
        const dropWorld = screenToWorld(screenPoint({ x: event.clientX, y: event.clientY }), liveTransformRef.current)
        const libRaw = event.dataTransfer.getData(CANVAS_LIBRARY_DRAG_MIME)
        if (libRaw) {
          const payload = parseCanvasLibraryDragPayload(libRaw)
          if (payload?.kind === 'history') {
            void addHistoryImage(payload.taskId, payload.imageId, payload.outputIndex, dropWorld)
          } else if (payload?.kind === 'creative-asset') {
            void addCreativeItemToCanvas(payload.item, { ref: 'all', includeText: false, at: dropWorld }).catch((err) => {
              useStore.getState().showToast(err instanceof Error ? err.message : '加载视觉资产失败', 'error')
            })
          } else if (payload?.kind === 'canvas-node') {
            duplicateCanvasAssetAt(payload.nodeId, dropWorld)
          }
          return
        }
        if (event.dataTransfer.files.length) {
          void importFiles(Array.from(event.dataTransfer.files), dropWorld)
        }
      }}
    >
      {showGrid && (
        <div
          ref={gridRef}
          className="canvas-dot-grid"
          style={{
            backgroundSize: `${gridStep}px ${gridStep}px`,
            transform: `translate3d(${gridOx}px, ${gridOy}px, 0)`,
          }}
        />
      )}

      <div
        ref={worldRef}
        className="canvas-world"
        style={{ transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})` }}
      >
        <svg className="canvas-edges">
          {showEdges && visibleNodes.flatMap((target) => {
            const parentIds = target.sourceNodeIds?.length
              ? target.sourceNodeIds
              : target.parentNodeId
                ? [target.parentNodeId]
                : []
            return parentIds.map((sourceId) => {
              const source = nodeById.get(sourceId)
              if (!source || !visibleNodeIds.has(sourceId) || collapsedGroupIds.has(source.groupId)) return null
              const d = path(
                { x: source.position.x + source.width, y: source.position.y + source.height / 2 },
                { x: target.position.x, y: target.position.y + target.height / 2 },
              )
              const highlighted = selectedSet.has(source.id) || selectedSet.has(target.id)
              return (
                <path
                  key={`${sourceId}-${target.id}`}
                  d={d}
                  className={`canvas-edge ${highlighted ? 'is-highlighted' : ''}`}
                />
              )
            })
          })}

          {showEdges && pendingTarget && activeWorkflowNodes.map((source) => (
            <path
              key={`pending-${source.id}`}
              d={path(
                { x: source.position.x + source.width, y: source.position.y + source.height / 2 },
                { x: pendingTarget.x, y: pendingTarget.y + pendingTarget.height / 2 },
              )}
              className="canvas-edge is-pending"
            />
          ))}

          {wiringDraft && (
            <path
              d={path(wiringDraft.from, wiringDraft.to)}
              className="canvas-edge is-wiring"
            />
          )}

          {snapGuides.map((guide, index) => (
            <line
              key={`snap-${guide.axis}-${index}`}
              x1={guide.axis === 'x' ? guide.pos : guide.from}
              y1={guide.axis === 'x' ? guide.from : guide.pos}
              x2={guide.axis === 'x' ? guide.pos : guide.to}
              y2={guide.axis === 'x' ? guide.to : guide.pos}
              className="canvas-snap-guide"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>

        {groupFrames.map((group) => (
          <div
            key={group.groupId}
            role="group"
            aria-label={group.name}
            className={`canvas-group-frame ${group.collapsed ? 'is-collapsed' : ''}`}
            style={{ left: group.x, top: group.y, width: group.width, height: group.height }}
            onPointerDown={(event) => groupPointerDown(event, group.groupId)}
            onClick={(event) => {
              event.stopPropagation()
              if (group.collapsed && !suppressGroupClick.current) {
                toggleGroup(group.groupId)
              }
              suppressGroupClick.current = false
            }}
          >
            <div className="canvas-group-header">
              <div className="canvas-group-meta-wrap">
                <span className="canvas-group-title">{group.name}</span>
                <small className="canvas-group-meta">{group.count} 项</small>
              </div>
              <div
                className="canvas-group-actions"
                data-canvas-ui
                onPointerDown={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  title={group.collapsed ? '展开分组' : '收起分组'}
                  onClick={(event) => {
                    event.stopPropagation()
                    toggleGroup(group.groupId)
                  }}
                >
                  {group.collapsed ? '展开' : '收起'}
                </button>
                <button
                  type="button"
                  title="解散分组（保留节点）"
                  onClick={(event) => {
                    event.stopPropagation()
                    ungroupById(group.groupId)
                  }}
                >
                  解散
                </button>
              </div>
            </div>
          </div>
        ))}

        {visibleNodes.map((node) => (
          <CanvasNodeCard
            key={node.id}
            node={node}
            isSelected={selectedSet.has(node.id)}
            isPinnedRef={pinnedRefSet.has(node.id)}
            isWireTarget={Boolean(
              (wiringDraft && wiringDraft.hoverNodeId === node.id) ||
              (wiringPickMode && node.type !== 'generation'),
            )}
            wiringPickMode={wiringPickMode}
            preferFullRes={
              Math.max(node.width, node.height) * transform.scale >= 520 &&
              node.position.x + node.width >= viewLeft &&
              node.position.x <= viewRight &&
              node.position.y + node.height >= viewTop &&
              node.position.y <= viewBottom
            }
            composerRefIndex={composerRefIndexByNodeId.get(node.id)}
            promptRewriteBusy={rewriteBusySet.has(node.id)}
            onPointerDown={onCardPointerDown}
            onResizeStart={onCardResizeStart}
            onDoubleClick={preview}
            onMenu={onCardMenu}
            onToggleRef={toggleComposerRef}
            onPortPointerDown={onCardPortPointerDown}
            onRemove={removeSingleNode}
            onRetry={onCardRetry}
            onPromptLibrary={onCardPromptLibrary}
            onPromptRewrite={onCardPromptRewrite}
            onAdoptLegacyGeneration={onCardAdoptLegacyGeneration}
            onConvertLegacyToText={onCardConvertLegacyToText}
          />
        ))}

        {pendingTarget && (
          <div
            className={`canvas-pending-target ${wiringDraft?.hoverPending ? 'is-wire-hover' : ''}`}
            style={{
              left: pendingTarget.x,
              top: pendingTarget.y,
              width: pendingTarget.width,
              height: pendingTarget.height,
            }}
            onPointerDown={pendingTargetPointerDown}
          >
            <button
              type="button"
              className="canvas-pending-close"
              data-canvas-ui
              aria-label="取消待生成连接"
              title="取消待生成位置"
              onClick={() => setPendingTarget(null)}
            >
              ×
            </button>
            <span className="canvas-pending-badge">
              <CanvasIcon name="sparkles" size={12} />
              <span>
                {composerSelection.imageNodes.length > 1
                  ? `融合 ${composerSelection.imageNodes.length} 图生成`
                  : composerSelection.imageNodes.length === 1
                    ? '基于 @图1 衍生'
                    : '待生成结果'}
              </span>
            </span>
            <p>拖动调整位置 · 点击在底部创作框输入生成</p>
            <button
              type="button"
              className="canvas-pending-clear"
              data-canvas-ui
              onClick={clearComposerRefs}
            >
              清空
            </button>
          </div>
        )}
      </div>

      {/* 单选图片时，节点上方或下方浮出轻量快捷操作条 */}
      {loaded && !interacting && !menu && !portMenu && !wiringPickMode && singleSelectedMedia && selectionScreenRect && (
        <CanvasNodeFloatingBar
          rect={selectionScreenRect}
          viewportWidth={viewportSize.width}
          viewportHeight={viewportSize.height}
          hasCompare={singleSelectedMedia.compareSources.length > 0}
          canEdit={singleSelectedMedia.canEdit}
          locked={singleSelectedMedia.node.locked}
          isPinnedRef={singleSelectedMedia.isPinnedRef}
          refLabel={singleSelectedMedia.refLabel}
          canRegenerate={singleSelectedMedia.canRegenerate}
          onToggleRef={() => toggleComposerRef(singleSelectedMedia.node.id)}
          onRegenerate={() => regenerateFromNode(singleSelectedMedia.node.id)}
          onCompare={() => setCompareNodeId(singleSelectedMedia.node.id)}
          onPreview={() => preview(singleSelectedMedia.node.id)}
          onOpenEditor={(mode, brushUsage) => void openImageEditor(singleSelectedMedia.node.id, mode, brushUsage)}
          onDownload={() => void download(singleSelectedMedia.node.id)}
          onRemove={() => removeSingleNode(singleSelectedMedia.node.id)}
        />
      )}

      {/* 固定底部居中工作流创作框 */}
      {loaded && (
        <CanvasComposer
          prompt={composerPrompt}
          onPromptChange={setComposerPrompt}
          expanded={composerExpanded}
          onExpandedChange={setComposerExpanded}
          selectedImages={composerSelection.imageNodes}
          selectedTextNodes={composerSelection.textNodes}
          hasPinnedRefs={composerRefNodeIds.length > 0 || Boolean(pendingTarget)}
          isInspectingGenerated={Boolean(inspectedGeneratedNode)}
          extraOriginRefImageIds={inspectedGeneratedNode ? inspectedOriginRefs.extraImageIds : []}
          onRemoveExtraRefImageId={(imageId) => {
            if (!inspectedGeneratedNode) return
            setComposerOriginRefOverride({
              forNodeId: inspectedGeneratedNode.id,
              canvasIds: inspectedOriginRefs.canvasSourceIds,
              extraImageIds: inspectedOriginRefs.extraImageIds.filter((id) => id !== imageId),
            })
          }}
          onDeselectNode={(nodeId) => {
            if (inspectedGeneratedNode && composerRefNodeIds.length === 0) {
              setComposerOriginRefOverride({
                forNodeId: inspectedGeneratedNode.id,
                canvasIds: inspectedOriginRefs.canvasSourceIds.filter((id) => id !== nodeId),
                extraImageIds: inspectedOriginRefs.extraImageIds,
              })
              return
            }
            setComposerRefNodeIds((prev) => {
              const next = prev.filter((id) => id !== nodeId)
              if (next.length === 0) setPendingTarget(null)
              return next
            })
            const cur = useStore.getState().canvasSelectedNodeIds
            if (cur.includes(nodeId)) {
              useStore.getState().setCanvasSelectedNodeIds(cur.filter((id) => id !== nodeId))
            }
          }}
          onClearRefs={clearComposerRefs}
          onStartPickRef={() => {
            const state = useStore.getState()
            if (!composerRefNodeIds.length) {
              const seedIds = inspectedGeneratedNode
                ? inspectedOriginRefs.canvasSourceIds
                : state.canvasSelectedNodeIds.length === 1
                  ? state.canvasSelectedNodeIds
                  : []
              if (seedIds.length) {
                const seeded = mergeCanvasRefIds([], seedIds, [], state.canvasNodes, state.tasks)
                if (seeded.length) {
                  setComposerRefNodeIds(seeded)
                  const sz = computeSizeFromRatioParam(composerSize, 260)
                  setPendingTarget((cur) => cur ?? computePendingTargetRect(seeded, state.canvasNodes, sz))
                }
              }
            }
            setWiringPickMode((open) => !open)
          }}
          onRoleChange={(nodeId, role: CanvasAssetRole) => {
            useStore.getState().updateCanvasNode(nodeId, { assetRole: role })
          }}
          profileId={composerProfileId}
          onProfileChange={setComposerProfileId}
          poolModel={composerPoolModel}
          onPoolModelChange={setComposerPoolModel}
          size={composerSize}
          onSizeChange={setComposerSize}
          quality={composerQuality}
          onQualityChange={setComposerQuality}
          count={composerCount}
          onCountChange={setComposerCount}
          canSubmit={canSubmitComposer}
          submitting={composerSubmitting}
          rewriting={composerRewriting}
          onSubmit={() => void submitFromComposer()}
          onOpenPromptLibrary={() => {
            setPromptLibraryTarget('composer')
            setLibraryOpen(false)
            setPromptLibraryOpen(true)
          }}
          onRewritePrompt={(textProfileId) => {
            const current = composerPrompt.trim()
            if (!current || composerRewriting) return
            const profile = settings.profiles.find((item) => item.id === textProfileId) || getAgentTextApiProfile(settings)
            if (!profile || !isAgentTextApiProfile(profile)) {
              useStore.getState().showToast('请先在设置中配置 Agent 文本模型', 'error')
              return
            }
            setComposerRewriting(true)
            useStore.getState().showToast('正在使用 AI 润色提示词…', 'info')
            void rewriteCanvasPrompt({ settings, profile, prompt: current })
              .then((rewritten) => {
                setComposerPrompt(rewritten)
                useStore.getState().showToast('提示词已润色', 'success')
              })
              .catch((error: unknown) => {
                useStore.getState().showToast(error instanceof Error ? error.message : 'AI 润色失败', 'error')
              })
              .finally(() => setComposerRewriting(false))
          }}
          hasNodes={nodes.length > 0}
          focusSignal={composerFocusSignal}
          inspectedGeneration={inspectedGeneration}
          onCopyInspectedPrompt={(text) => {
            void copyTextToClipboard(text).then((ok) => {
              useStore.getState().showToast(ok ? '已复制生成提示词' : '复制失败，请手动选中复制', ok ? 'success' : 'error')
            })
          }}
          onUseInspectedPrompt={(text) => {
            if (inspectedGeneratedNode) {
              setComposerPrompt(text)
              autoPromptRef.current = { nodeId: inspectedGeneratedNode.id, text }
            } else {
              setComposerPrompt((current) => {
                const trimmed = current.trim()
                if (!trimmed) return text
                return trimmed.includes(text) ? current : `${trimmed}\n${text}`
              })
            }
            setComposerExpanded(true)
            setComposerFocusSignal((n) => n + 1)
          }}
          onDropCanvasNodeRef={(nodeId) => {
            const state = useStore.getState()
            const target = state.canvasNodes.find((n) => n.id === nodeId)
            if (!target) return
            const base = composerRefNodeIds.length > 0
              ? composerRefNodeIds
              : inspectedGeneratedNode
                ? inspectedOriginRefs.canvasSourceIds
                : state.canvasSelectedNodeIds
            if (base.includes(nodeId)) {
              state.showToast('该图片已在当前参考列表中', 'info')
              return
            }
            const nextRefs = mergeCanvasRefIds(base, [], [nodeId], state.canvasNodes, state.tasks)
            setComposerRefNodeIds(nextRefs)
            setComposerExpanded(true)
            setComposerFocusSignal((n) => n + 1)
            state.showToast('已将该画布资产加入参考图', 'success')
          }}
        />
      )}

      {/* 左上角画布工程面板与资产管理入口（即梦风格同行胶囊） */}
      <div className="canvas-project" data-canvas-ui>
        <div className="canvas-project-row">
          <button className="canvas-project-trigger" type="button" popoverTarget="canvas-project-panel" disabled={!loaded}>
            <span className="truncate">{projectName || '未命名画布'}</span>
            <span aria-hidden="true" className="canvas-project-chevron" />
          </button>
          <button
            type="button"
            className={`canvas-asset-manager-btn ${libraryOpen ? 'active' : ''}`.trim()}
            aria-label="资产管理"
            aria-pressed={libraryOpen}
            title="打开画布资产与共享素材库"
            disabled={!loaded}
            onClick={() => {
              setLibraryOpen((open) => !open)
              setPromptLibraryOpen(false)
            }}
          >
            <CanvasIcon name="grid" size={14} />
            <span>资产管理</span>
            {canvasAssetCount > 0 && <span className="canvas-asset-count">{canvasAssetCount}</span>}
          </button>
          <span className="canvas-project-meta">节点 {nodes.length}</span>
          {status && <span className="canvas-project-status" role="status">{status}</span>}
        </div>
        <div id="canvas-project-panel" className="canvas-project-panel" popover="auto" aria-label="画布工程">
          <label>
            画布名称
            <input
              value={projectName}
              onChange={(event) => useStore.setState({ canvasProjectName: event.target.value })}
              onBlur={() => { void renameProject(useStore.getState().canvasProjectName) }}
            />
          </label>
          <label>
            切换画布工程
            <select
              value={activeProjectId}
              disabled={!loaded}
              onChange={(event) => { void switchProject(event.target.value) }}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </select>
          </label>
          <div className="canvas-project-actions">
            <button type="button" disabled={!loaded} onClick={() => void save()}>保存</button>
            <button
              type="button"
              disabled={!loaded}
              onClick={() => {
                const next = window.prompt('工程名称', '未命名画布')
                if (next !== null) void createProject(next)
              }}
            >
              新建
            </button>
            <button type="button" disabled={!loaded} onClick={() => projectInput.current?.click()}>导入工程</button>
            <button type="button" disabled={!loaded} onClick={() => void exportProject()}>导出工程</button>
            <button type="button" disabled={!loaded} onClick={arrange}>自动排列</button>
            <button
              type="button"
              className="canvas-project-delete"
              disabled={!loaded}
              onClick={() => {
                if (window.confirm('删除当前画布工程？')) void removeProject()
              }}
            >
              删除工程
            </button>
          </div>
        </div>
      </div>

      {/* 空画布引导 */}
      {!nodes.length && loaded && (
        <div className="canvas-welcome">
          <h2 className="studio-empty-title">无限创作画布</h2>
          <p className="studio-empty-description">拖入图片或双击画布空白处直接生成；滚轮滑动、Ctrl+滚轮缩放，中键或 Space 拖动画布，左键框选多图。</p>
          <div className="canvas-welcome-actions" data-canvas-ui>
            <button type="button" onClick={() => uploadInput.current?.click()}>
              <CanvasIcon name="image" size={16} />
              <span>上传参考图</span>
            </button>
            <button type="button" className="is-secondary" onClick={() => { setLibraryOpen(true); setPromptLibraryOpen(false) }}>
              <CanvasIcon name="grid" size={16} />
              <span>打开资产管理</span>
            </button>
          </div>
        </div>
      )}

      {!loaded && (
        <div className="canvas-load-state" data-canvas-ui>
          <p>{status}</p>
          <button onClick={() => void load()}>重新恢复</button>
        </div>
      )}

      {/* 顶部居中：连线挑选提示 或 多选节点操作条 */}
      {wiringPickMode ? (
        <div className="canvas-wiring-banner" data-canvas-ui role="status">
          <span>连线模式：点击画布中的图片或便签加入本次融合（已关联 {activeWorkflowNodes.length} 项）</span>
          <button type="button" onClick={() => setWiringPickMode(false)}>完成</button>
        </div>
      ) : selected.length >= 2 && (
        <div className="canvas-selection-actions" data-canvas-ui role="toolbar" aria-label="多选节点操作">
          <strong>已选 {selected.length} 项</strong>
          <i />
          <button className="is-primary" title="将选中节点固定为多图融合参考" onClick={pinSelectedAsWorkflow}>
            <CanvasIcon name="link" size={14} />
            <span>合图参考</span>
          </button>
          <button title="将选中节点整理为整齐网格" onClick={tidyArrangeSelected}>
            <CanvasIcon name="align" size={14} />
            <span>整齐排列</span>
          </button>
          {selectedHasDownloadable && (
            <button title="批量下载选中图片" onClick={() => void downloadSelectedNodes()}>
              <CanvasIcon name="download" size={14} />
              <span>批量下载</span>
            </button>
          )}
          <button title="聚焦选中节点" onClick={focusSelected}>
            <CanvasIcon name="focus" size={14} />
            <span>聚焦</span>
          </button>
          <button title="复制选中节点" onClick={duplicateSelected}>
            <span>复制</span>
          </button>
          <button title="给选中节点分组" onClick={groupSelected}>
            <span>分组</span>
          </button>
          {selectedHasGroup && (
            <>
              <button title="折叠或展开选中节点所属分组" onClick={toggleSelectedGroups}>
                <span>收起组</span>
              </button>
              <button title="解散选中节点所属分组" onClick={ungroupSelected}>
                解散组
              </button>
            </>
          )}
          <button title="锁定或解锁选中节点" onClick={toggleSelectedLocked}>
            <span>{selectedAllLocked ? '解锁' : '锁定'}</span>
          </button>
          <button className="is-danger" title="删除选中节点" onClick={removeSelected}>
            <span>删除</span>
          </button>
        </div>
      )}

      {/* 左侧竖向极简工具条（默认 V 选择，H 平移，与即梦画布对齐） */}
      <nav className="canvas-left-rail" data-canvas-ui aria-label="画布工具">
        <button
          type="button"
          title="选择与框选多节点 (V)"
          aria-label="选择工具"
          aria-pressed={tool === 'select'}
          className={tool === 'select' ? 'active' : ''}
          onClick={() => setTool('select')}
        >
          <CanvasIcon name="select" size={16} />
        </button>
        <button
          type="button"
          title="拖动画布平移 (H / 中键拖动 / 按住 Space)"
          aria-label="平移工具"
          aria-pressed={tool === 'hand'}
          className={tool === 'hand' ? 'active' : ''}
          onClick={() => setTool('hand')}
        >
          <CanvasIcon name="hand" size={16} />
        </button>
        <i />
        <button type="button" disabled={!loaded} title="上传参考图片（支持拖入 / Ctrl+V 粘贴）" aria-label="上传图片" onClick={() => uploadInput.current?.click()}>
          <CanvasIcon name="image" size={16} />
        </button>
        <button
          type="button"
          disabled={!loaded}
          title="打开资产管理（画布资产 / 视觉资产 / 画廊历史）"
          aria-label="资产管理面板"
          aria-pressed={libraryOpen}
          className={libraryOpen ? 'active' : ''}
          onClick={() => {
            setLibraryOpen((open) => !open)
            setPromptLibraryOpen(false)
          }}
        >
          <CanvasIcon name="library" size={16} />
        </button>
        <button type="button" disabled={!loaded} title="添加可复用提示词便签" aria-label="添加提示词便签" onClick={() => addTextNode()}>
          <CanvasIcon name="text" size={16} />
        </button>
        <i />
        <button type="button" title="撤销 (Ctrl+Z)" aria-label="撤销" disabled={!history.current.undo.length} onClick={() => undo()}>
          <CanvasIcon name="undo" size={16} />
        </button>
        <button type="button" title="重做 (Ctrl+Shift+Z)" aria-label="重做" disabled={!history.current.redo.length} onClick={() => undo(true)}>
          <CanvasIcon name="redo" size={16} />
        </button>
      </nav>

      {/* 右下角精简缩放控制胶囊 */}
      <div className="canvas-zoom-capsule" data-canvas-ui role="group" aria-label="画布视图控制">
        <button
          type="button"
          aria-label="缩小"
          title="缩小"
          onClick={() => {
            const element = viewport.current!
            const cur = liveTransformRef.current
            setViewTransformNow(
              zoomAtScreenPoint(cur, { x: element.clientWidth / 2, y: element.clientHeight / 2 }, cur.scale / 1.2),
            )
          }}
        >
          −
        </button>
        <button
          ref={zoomReadoutRef}
          type="button"
          className="canvas-zoom-readout"
          title="点击复位为 100%"
          onClick={() => {
            const element = viewport.current!
            const cur = liveTransformRef.current
            setViewTransformNow(
              zoomAtScreenPoint(cur, { x: element.clientWidth / 2, y: element.clientHeight / 2 }, 1),
            )
          }}
        >
          {Math.round(transform.scale * 100)}%
        </button>
        <button
          type="button"
          aria-label="放大"
          title="放大"
          onClick={() => {
            const element = viewport.current!
            const cur = liveTransformRef.current
            setViewTransformNow(
              zoomAtScreenPoint(cur, { x: element.clientWidth / 2, y: element.clientHeight / 2 }, cur.scale * 1.2),
            )
          }}
        >
          +
        </button>
        <i />
        <button type="button" aria-label="适应画面" title="适应画面" onClick={fit}>
          <CanvasIcon name="fit" size={15} />
        </button>
        <button
          type="button"
          aria-label="网格"
          title="显示 / 隐藏点阵网格"
          aria-pressed={showGrid}
          className={showGrid ? 'active' : ''}
          onClick={() => useStore.getState().setCanvasShowGrid(!showGrid)}
        >
          <CanvasIcon name="grid" size={15} />
        </button>
        <button
          type="button"
          aria-label="连接线"
          title={showEdges ? '隐藏节点连接线' : '显示节点连接线'}
          aria-pressed={showEdges}
          className={showEdges ? 'active' : ''}
          onClick={() => {
            const next = !showEdges
            setShowEdges(next)
            saveCanvasShowEdges(next)
            useStore.getState().showToast(next ? '已显示节点连接线' : '已隐藏节点连接线', 'info')
          }}
        >
          <CanvasIcon name="link" size={15} />
        </button>
        <button
          type="button"
          aria-label="画布导航"
          title="展开 / 收起小地图导航"
          aria-pressed={minimapOpen}
          className={`canvas-minimap-toggle ${minimapOpen ? 'active' : ''}`.trim()}
          onClick={() => setMinimapOpen((open) => !open)}
        >
          <CanvasIcon name="map" size={15} />
        </button>
        <button
          type="button"
          className={`canvas-zoom-mode-btn ${interactionMode === 'zoom' ? 'active' : ''}`.trim()}
          aria-label="切换滚轮滑动或缩放模式"
          aria-pressed={interactionMode === 'zoom'}
          title={
            interactionMode === 'scroll'
              ? '当前：滚轮上下滑动画布（Shift+滚轮左右，Ctrl/Cmd+滚轮缩放），点击切换为直接滚轮缩放'
              : '当前：滚轮直接缩放画布，点击切回滚轮上下滑动（Ctrl/Cmd+滚轮缩放）'
          }
          onClick={() => {
            const next: CanvasInteractionMode = interactionMode === 'scroll' ? 'zoom' : 'scroll'
            setInteractionMode(next)
            saveCanvasInteractionMode(next)
            useStore.getState().showToast(
              next === 'zoom' ? '已切换为滚轮直接缩放模式' : '已切换为滚轮滑动模式（滚轮上下滑，按住 Ctrl+滚轮缩放）',
              'info',
            )
          }}
        >
          {interactionMode === 'scroll' ? '滚轮滑动' : '滚轮缩放'}
        </button>
        <i />
        <button type="button" aria-label="快捷键帮助" title="快捷键帮助 (?)" onClick={() => setShortcutHelpOpen(true)}>
          <CanvasIcon name="help" size={15} />
        </button>
      </div>

      {libraryOpen && (
        <CanvasLibrary
          onAdd={(taskId, imageId, outputIndex) => void addHistoryImage(taskId, imageId, outputIndex)}
          onAddCreativeAsset={(item) => void addCreativeItemToCanvas(item, { ref: 'all', includeText: false }).catch((err) => {
            useStore.getState().showToast(err instanceof Error ? err.message : '加载视觉资产失败', 'error')
          })}
          canvasNodes={nodes}
          selectedNodeIds={selected}
          activeRefNodeIds={activeRefIds}
          onFocusNode={focusNodeById}
          onToggleNodeRef={toggleComposerRef}
          onDownloadNode={(nodeId) => void download(nodeId)}
          onRemoveNode={removeSingleNode}
          onClose={() => setLibraryOpen(false)}
        />
      )}
      {promptLibraryOpen && <CanvasPromptLibrary onUse={usePromptFromLibrary} onClose={() => setPromptLibraryOpen(false)} showCreativeLink={isPoolBuild} />}

      {box && (
        <div
          className="canvas-selection"
          style={{
            left: Math.min(box.from.x, box.to.x),
            top: Math.min(box.from.y, box.to.y),
            width: Math.abs(box.from.x - box.to.x),
            height: Math.abs(box.from.y - box.to.y),
          }}
        />
      )}

      {dropActive && (
        <div className="canvas-drop-overlay">
          <CanvasIcon name="image" size={28} />
          <strong>松开，将图片放入画布</strong>
        </div>
      )}

      {portMenu && portMenuNode && (
        <div className="canvas-node-menu" data-canvas-ui style={{ left: portMenu.x, top: portMenu.y }} role="menu" aria-label="衍生工作流">
          <div className="canvas-menu-title">从「{portMenuNode.label || '素材'}」衍生</div>
          <button
            type="button"
            onClick={() => deriveFromNode(portMenuNode.id)}
          >
            {portMenuNode.type === 'text' ? '基于此便签直接生图' : '基于此图衍生新图'}
          </button>
          <button
            type="button"
            onClick={() => {
              const state = useStore.getState()
              clearAutoLoadedPrompt()
              setComposerOriginRefOverride(null)
              const nextRefs = mergeCanvasRefIds(
                composerRefNodeIds.includes(portMenuNode.id) ? composerRefNodeIds : [],
                [],
                [portMenuNode.id],
                state.canvasNodes,
                state.tasks,
              )
              const sz = computeSizeFromRatioParam(composerSize, 260)
              setComposerRefNodeIds(nextRefs)
              const nextRect = computePendingTargetRect(nextRefs, state.canvasNodes, sz)
              setPendingTarget(nextRect)
              ensureRectVisible(nextRect)
              setWiringPickMode(true)
              setComposerExpanded(true)
              setPortMenu(null)
            }}
          >
            连线融合其他素材
          </button>
          {portMenuNode.type !== 'text' && (
            <>
              <button type="button" onClick={() => { void openImageEditor(portMenuNode.id, 'brush', 'mask'); setPortMenu(null) }}>
                涂抹遮罩重绘
              </button>
              <button type="button" onClick={() => { void openImageEditor(portMenuNode.id, 'comment'); setPortMenu(null) }}>
                点位标注改图
              </button>
              <button type="button" onClick={() => { void openImageEditor(portMenuNode.id, 'grid'); setPortMenu(null) }}>
                宫格切分
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              const state = useStore.getState()
              const base = { x: portMenuNode.position.x + portMenuNode.width + 64, y: portMenuNode.position.y }
              const pos = findFreeCanvasRect(base, { width: 260, height: 210 }, state.canvasNodes, 24)
              const textId = addTextNode({ x: pos.x + 130, y: pos.y + 105 }, '')
              const latest = useStore.getState()
              const nextRefs = mergeCanvasRefIds(composerRefNodeIds, [], [portMenuNode.id, textId], latest.canvasNodes, latest.tasks)
              setComposerRefNodeIds(nextRefs)
              setPendingTarget(computePendingTargetRect(nextRefs, latest.canvasNodes, computeSizeFromRatioParam(composerSize, 260)))
              setComposerExpanded(true)
              setPortMenu(null)
            }}
          >
            新建关联提示词便签
          </button>
        </div>
      )}

      {menu && (
        <div className="canvas-node-menu" data-canvas-ui style={{ left: menu.x, top: menu.y }}>
          {menuNode ? (
            <>
              <div className="canvas-menu-title">{menuNode.label || '画布元素'}</div>
              {menuNode.type !== 'generation' && (
                <button onClick={() => { toggleComposerRef(menuNode.id); setMenu(null) }}>
                  {composerRefIndexByNodeId.has(menuNode.id) || pinnedTextNodeIds.has(menuNode.id) ? '移出本次参考' : '加入生成参考'}
                </button>
              )}
              {menuNode.type !== 'text' && menuNode.type !== 'generation' && (
                <>
                  {menuNodeCompare.length > 0 && (
                    <button onClick={() => { setCompareNodeId(menuNode.id); setMenu(null) }}>对比原图</button>
                  )}
                  <button onClick={() => { preview(menuNode.id); setMenu(null) }}>放大预览</button>
                  <button onClick={() => { void openImageEditor(menuNode.id, 'crop'); setMenu(null) }}>裁剪 / 缩放</button>
                  <button onClick={() => { void openImageEditor(menuNode.id, 'brush', 'mask'); setMenu(null) }}>涂抹遮罩</button>
                  <button onClick={() => { void openImageEditor(menuNode.id, 'comment'); setMenu(null) }}>添加标注锚点</button>
                  <button onClick={() => { void download(menuNode.id); setMenu(null) }}>下载图片</button>
                </>
              )}
              <button onClick={() => { checkpoint(); useStore.getState().bringCanvasNodeToFront(menuNode.id); setMenu(null) }}>置于顶层</button>
              <button onClick={() => { checkpoint(); useStore.getState().updateCanvasNode(menuNode.id, { locked: !menuNode.locked }); setMenu(null) }}>
                {menuNode.locked ? '解锁位置' : '锁定位置'}
              </button>
              <button onClick={() => { duplicateNodes([menuNode]); setMenu(null) }}>复制节点</button>
              {selected.length >= 2 && selected.includes(menuNode.id) && (
                <button onClick={() => { groupSelected(); setMenu(null) }}>
                  添加分组 <span className="canvas-menu-shortcut">Ctrl/Cmd + G</span>
                </button>
              )}
              {menuNode.groupId && (
                <>
                  <button onClick={() => { renameSelectedGroup(); setMenu(null) }}>重命名分组</button>
                  <button onClick={() => { toggleGroup(menuNode.groupId!); setMenu(null) }}>
                    {menuNode.groupCollapsed ? '展开分组' : '折叠分组'}
                  </button>
                  <button onClick={() => { ungroupSelected(); setMenu(null) }}>解散分组</button>
                </>
              )}
              <button className="danger" disabled={menuNode.locked} onClick={removeSelected}>从画布移除</button>
            </>
          ) : (
            <>
              {selected.length >= 2 && (
                <button onClick={() => { groupSelected(); setMenu(null) }}>
                  添加分组 <span className="canvas-menu-shortcut">Ctrl/Cmd + G</span>
                </button>
              )}
              <button onClick={() => { uploadInput.current?.click(); setMenu(null) }}>上传图片</button>
              <button onClick={() => addTextNode(menu.point)}>添加提示词便签</button>
              <button onClick={() => { setPromptLibraryOpen(false); setLibraryOpen(true); setMenu(null) }}>打开素材库</button>
              <button onClick={() => { setLibraryOpen(false); setPromptLibraryTarget('composer'); setPromptLibraryOpen(true); setMenu(null) }}>打开词库</button>
              <button onClick={() => { fit(); setMenu(null) }}>适应画面</button>
            </>
          )}
        </div>
      )}

      <input
        ref={uploadInput}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(event) => {
          void importFiles(Array.from(event.target.files || []))
          event.target.value = ''
        }}
      />
      <input
        ref={projectInput}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          void importProject(event.target.files?.[0])
          event.target.value = ''
        }}
      />

      {minimapOpen && !libraryOpen && !promptLibraryOpen && (
        <CanvasMiniMap
          nodes={overviewNodes}
          transform={transform}
          onNavigate={(world) => {
            const element = viewport.current
            if (!element) return
            const cur = liveTransformRef.current
            setViewTransformNow({
              ...cur,
              x: element.clientWidth / 2 - world.x * cur.scale,
              y: element.clientHeight / 2 - world.y * cur.scale,
            })
          }}
        />
      )}

      {imageEditor && (
        <CanvasImageEditorModal
          imageId={imageEditor.imageId}
          initialMode={imageEditor.mode}
          initialBrushUsage={imageEditor.brushUsage}
          initialComments={imageEditor.comments}
          onClose={() => setImageEditor(null)}
          onApply={(result) => applyImageEdit(imageEditor.nodeId, result)}
        />
      )}

      {compareTarget && (
        <CanvasCompareModal
          afterImageId={compareTarget.afterImageId}
          afterLabel={compareTarget.node.label || '生成结果'}
          sources={compareTarget.sources}
          onClose={() => setCompareNodeId(null)}
        />
      )}

      {shortcutHelpOpen && (
        <div className="canvas-shortcut-backdrop" data-canvas-ui onClick={() => setShortcutHelpOpen(false)}>
          <section
            className="canvas-shortcut-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="canvas-shortcuts-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header>
              <strong id="canvas-shortcuts-title">画布快捷操作</strong>
              <button aria-label="关闭快捷键帮助" onClick={() => setShortcutHelpOpen(false)}>×</button>
            </header>
            <div className="canvas-shortcut-grid">
              <span>滚轮 / Shift+滚轮</span><p>上下 / 左右滑动浏览画布（右下角可切滚轮缩放）</p>
              <span>Ctrl / Cmd + 滚轮</span><p>以光标为中心放大 / 缩小画布</p>
              <span>左键拖空白 / V</span><p>拉框多选节点（点击图片展示生成提示词）</p>
              <span>中键拖 / Space + 左键</span><p>拖动画布平移（单击右键呼出节点与画布菜单）</p>
              <span>双击空白处</span><p>在当前位置放置生成框并呼出底部创作栏</p>
              <span>拖动对齐 / Alt</span><p>自动显示智能对齐参考线（按住 Alt 临时禁用）</p>
              <span>资产面板拖拽</span><p>画布资产/视觉资产/历史图均可直接拖到画布指定位置</p>
              <span>拖节点右侧 +</span><p>连线融合多图 / 放置下一步生成位</p>
              <span>H / V</span><p>切换平移 / 框选默认工具</p>
              <span>F</span><p>聚焦选中节点</p>
              <span>Ctrl / Cmd + G</span><p>给选中节点分组</p>
              <span>Ctrl / Cmd + Z / Shift+Z</span><p>撤销 / 重做操作</p>
              <span>Delete / Esc</span><p>移除节点 / 取消选中与连线</p>
              <span>?</span><p>打开本面板</p>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
