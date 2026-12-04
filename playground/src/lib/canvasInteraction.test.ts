// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, type CanvasNode, type TaskRecord } from '../types'
import {
  CANVAS_INTERACTION_MODE_KEY,
  CANVAS_SHOW_EDGES_KEY,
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
  serializeCanvasLibraryDragPayload,
} from './canvasInteraction'
import type { CreativeItem } from './creativeLibrary'

describe('canvasInteraction helpers', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('defaults wheel interaction mode to scroll and persists zoom toggle', () => {
    expect(loadCanvasInteractionMode()).toBe('scroll')
    saveCanvasInteractionMode('zoom')
    expect(window.localStorage.getItem(CANVAS_INTERACTION_MODE_KEY)).toBe('zoom')
    expect(loadCanvasInteractionMode()).toBe('zoom')
    window.localStorage.setItem(CANVAS_INTERACTION_MODE_KEY, 'unknown')
    expect(loadCanvasInteractionMode()).toBe('scroll')
  })

  it('defaults edge visibility to true and persists toggle cleanly', () => {
    expect(loadCanvasShowEdges()).toBe(true)
    saveCanvasShowEdges(false)
    expect(window.localStorage.getItem(CANVAS_SHOW_EDGES_KEY)).toBe('false')
    expect(loadCanvasShowEdges()).toBe(false)
    saveCanvasShowEdges(true)
    expect(loadCanvasShowEdges()).toBe(true)
  })

  it('routes wheel events to scroll pan by default and zoom when Ctrl/Cmd held or zoom mode enabled', () => {
    expect(computeWheelGesture('scroll', { deltaX: 0, deltaY: 120 })).toEqual({
      kind: 'pan',
      dx: -0,
      dy: -120,
    })
    expect(computeWheelGesture('scroll', { deltaX: 0, deltaY: 100, shiftKey: true })).toEqual({
      kind: 'pan',
      dx: -100,
      dy: 0,
    })
    expect(computeWheelGesture('scroll', { deltaX: 0, deltaY: -120, ctrlKey: true })).toEqual({
      kind: 'zoom',
    })
    expect(computeWheelGesture('scroll', { deltaX: 0, deltaY: -120, metaKey: true })).toEqual({
      kind: 'zoom',
    })
    expect(computeWheelGesture('zoom', { deltaX: 0, deltaY: -120 })).toEqual({
      kind: 'zoom',
    })
  })

  it('resolves direct, task-linked, and inherited parent generation prompts safely', () => {
    const task: TaskRecord = {
      id: 't1',
      prompt: '银色头戴耳机极简摄影，柔和漫反射光影',
      params: { ...DEFAULT_PARAMS, size: '1024x1536', quality: 'high' },
      apiModel: 'gpt-image-2',
      inputImageIds: [],
      outputImages: ['img1'],
      status: 'done',
      error: null,
      createdAt: 1,
      finishedAt: 1,
      elapsed: 1200,
    }
    const parentNode: CanvasNode = {
      id: 'n-parent',
      type: 'task',
      taskId: 't1',
      imageId: 'img1',
      position: { x: 0, y: 0 },
      width: 240,
      height: 360,
      zIndex: 1,
    }
    const splitChild: CanvasNode = {
      id: 'n-child',
      type: 'image',
      imageId: 'img-crop',
      sourceNodeIds: ['n-parent'],
      label: '宫格图片 2',
      position: { x: 300, y: 0 },
      width: 240,
      height: 240,
      zIndex: 2,
    }
    const uploadNode: CanvasNode = {
      id: 'n-upload',
      type: 'image',
      imageId: 'img-up',
      label: '参考.png',
      position: { x: 600, y: 0 },
      width: 240,
      height: 240,
      zIndex: 3,
    }
    const cycleA: CanvasNode = {
      id: 'cycle-a',
      type: 'image',
      sourceNodeIds: ['cycle-b'],
      position: { x: 0, y: 0 },
      width: 100,
      height: 100,
      zIndex: 4,
    }
    const cycleB: CanvasNode = {
      id: 'cycle-b',
      type: 'image',
      sourceNodeIds: ['cycle-a'],
      position: { x: 0, y: 0 },
      width: 100,
      height: 100,
      zIndex: 5,
    }

    const allNodes = [parentNode, splitChild, uploadNode, cycleA, cycleB]
    const assetNode: CanvasNode = {
      id: 'n-asset',
      type: 'image',
      imageId: 'img-asset',
      assetRole: 'model',
      label: '蓝眸布偶猫',
      prompt: '一只奶油白蓝眼布偶猫，毛发蓬松',
      position: { x: 900, y: 0 },
      width: 240,
      height: 240,
      zIndex: 6,
    }
    expect(resolveNodeGenerationInfo(parentNode, allNodes, [task])).toEqual({
      prompt: '银色头戴耳机极简摄影，柔和漫反射光影',
      inherited: false,
      kind: 'generated',
      model: 'gpt-image-2',
      size: '1024x1536',
      quality: 'high',
    })
    expect(resolveNodeGenerationInfo(splitChild, allNodes, [task])).toEqual({
      prompt: '银色头戴耳机极简摄影，柔和漫反射光影',
      inherited: true,
      kind: 'inherited',
      model: 'gpt-image-2',
      size: '1024x1536',
      quality: 'high',
    })
    expect(resolveNodeGenerationInfo(assetNode, [...allNodes, assetNode], [task])).toEqual({
      prompt: '一只奶油白蓝眼布偶猫，毛发蓬松',
      inherited: false,
      kind: 'asset',
    })
    expect(resolveNodeGenerationInfo(uploadNode, allNodes, [task])).toBeNull()
    expect(resolveNodeGenerationInfo(cycleA, allNodes, [task])).toBeNull()
  })

  it('preserves valid sourceNodeIds and matches task inputImageIds already on the canvas', () => {
    const refNode: CanvasNode = {
      id: 'n-ref',
      type: 'image',
      imageId: 'img-ref-1',
      position: { x: 0, y: 0 },
      width: 200,
      height: 200,
      zIndex: 1,
    }
    const genNode: CanvasNode = {
      id: 'n-gen',
      type: 'task',
      taskId: 't-ref',
      imageId: 'img-out-1',
      sourceNodeIds: ['n-ref', 'missing-node'],
      position: { x: 300, y: 0 },
      width: 200,
      height: 200,
      zIndex: 2,
    }
    const task: TaskRecord = {
      id: 't-ref',
      prompt: '佩戴银色耳机',
      params: { ...DEFAULT_PARAMS },
      inputImageIds: ['img-ref-1', 'img-missing'],
      outputImages: ['img-out-1'],
      status: 'done',
      error: null,
      createdAt: 1,
      finishedAt: 1,
      elapsed: 1000,
    }

    // Existing canvas node keeps valid sourceNodeIds and drops nonexistent IDs
    expect(resolveCanvasLineageSourceIds(genNode, [refNode, genNode], [task])).toEqual(['n-ref'])
    // History entry with taskId matches inputImageIds present on canvas
    expect(resolveCanvasLineageSourceIds({ taskId: 't-ref' }, [refNode, genNode], [task])).toEqual(['n-ref'])
    // Pure upload with no sources/taskId has empty lineage
    expect(resolveCanvasLineageSourceIds(refNode, [refNode], [task])).toEqual([])
  })

  it('distinguishes generated nodes from raw uploads/assets and resolves origin refs cleanly', () => {
    const uploadA: CanvasNode = {
      id: 'up-a',
      type: 'image',
      imageId: 'img-a',
      position: { x: 0, y: 0 },
      width: 200,
      height: 200,
      zIndex: 1,
    }
    const assetNode: CanvasNode = {
      id: 'asset-1',
      type: 'image',
      imageId: 'img-asset',
      assetRole: 'model',
      prompt: '蓝眼布偶猫',
      position: { x: 240, y: 0 },
      width: 200,
      height: 200,
      zIndex: 2,
    }
    const maskedGenerated: CanvasNode = {
      id: 'gen-masked',
      type: 'task',
      taskId: 't-gen',
      imageId: 'img-out',
      maskImageId: 'mask-1',
      sourceNodeIds: ['up-a'],
      position: { x: 500, y: 0 },
      width: 200,
      height: 200,
      zIndex: 3,
    }
    const runningTask: TaskRecord = {
      id: 't-run',
      prompt: 'running',
      params: { ...DEFAULT_PARAMS },
      inputImageIds: [],
      outputImages: [],
      status: 'running',
      error: null,
      createdAt: 1,
      finishedAt: null,
      elapsed: null,
    }
    const runningNode: CanvasNode = {
      id: 'gen-run',
      type: 'task',
      taskId: 't-run',
      position: { x: 760, y: 0 },
      width: 200,
      height: 200,
      zIndex: 4,
    }
    const doneTask: TaskRecord = {
      id: 't-gen',
      prompt: '一只猫穿着背带',
      params: { ...DEFAULT_PARAMS },
      inputImageIds: ['img-a', 'img-offcanvas-1', 'img-offcanvas-1', 'img-out'],
      outputImages: ['img-out'],
      status: 'done',
      error: null,
      createdAt: 1,
      finishedAt: 2,
      elapsed: 1000,
    }
    const doneGenNode: CanvasNode = {
      id: 'gen-done',
      type: 'task',
      taskId: 't-gen',
      imageId: 'img-out',
      sourceNodeIds: ['up-a'],
      position: { x: 500, y: 260 },
      width: 200,
      height: 200,
      zIndex: 5,
    }
    const textToImageNode: CanvasNode = {
      id: 'gen-t2i',
      type: 'task',
      taskId: 't-t2i',
      imageId: 'img-t2i',
      position: { x: 760, y: 260 },
      width: 200,
      height: 200,
      zIndex: 6,
    }
    const t2iTask: TaskRecord = {
      id: 't-t2i',
      prompt: '极简摄影工作室背景',
      params: { ...DEFAULT_PARAMS },
      inputImageIds: [],
      outputImages: ['img-t2i'],
      status: 'done',
      error: null,
      createdAt: 1,
      finishedAt: 2,
      elapsed: 900,
    }

    const allNodes = [uploadA, assetNode, maskedGenerated, runningNode, doneGenNode, textToImageNode]
    const allTasks = [runningTask, doneTask, t2iTask]

    expect(isGeneratedCanvasNode(uploadA, allTasks)).toBe(false)
    expect(isGeneratedCanvasNode(assetNode, allTasks)).toBe(false)
    expect(isGeneratedCanvasNode(maskedGenerated, allTasks)).toBe(false)
    expect(isGeneratedCanvasNode(runningNode, allTasks)).toBe(false)
    expect(isGeneratedCanvasNode(doneGenNode, allTasks)).toBe(true)
    expect(isGeneratedCanvasNode(textToImageNode, allTasks)).toBe(true)

    expect(resolveNodeOriginRefs(doneGenNode, allNodes, allTasks)).toEqual({
      canvasSourceIds: ['up-a'],
      extraImageIds: ['img-offcanvas-1'],
    })
    expect(resolveNodeOriginRefs(textToImageNode, allNodes, allTasks)).toEqual({
      canvasSourceIds: [],
      extraImageIds: [],
    })
  })

  it('computes snap guides across edges and centers within threshold and honors disabled flag', () => {
    const others = [
      { x: 100, y: 200, width: 200, height: 150 },
    ]

    const snapped = computeSnapGuides({ x: 104, y: 355, width: 120, height: 100 }, others, 6)
    expect(snapped.dx).toBe(-4)
    expect(snapped.dy).toBe(-5)
    expect(snapped.guides).toHaveLength(2)

    const centerSnap = computeSnapGuides({ x: 143, y: 500, width: 120, height: 100 }, others, 6)
    expect(centerSnap.dx).toBe(-3)
    expect(centerSnap.dy).toBe(0)

    const disabled = computeSnapGuides({ x: 104, y: 355, width: 120, height: 100 }, others, 6, true)
    expect(disabled).toEqual({ dx: 0, dy: 0, guides: [] })
  })

  it('computes tidy grid layouts preserving top-left anchor for 2 and 5 nodes', () => {
    const two = computeTidyGridLayout([
      { id: 'b', position: { x: 420, y: 110 }, width: 100, height: 80 },
      { id: 'a', position: { x: 100, y: 120 }, width: 120, height: 100 },
    ], 24)
    expect(two.get('a')).toEqual({ x: 100, y: 110 })
    expect(two.get('b')).toEqual({ x: 244, y: 110 })

    const five = computeTidyGridLayout([
      { id: 'n1', position: { x: 50, y: 60 }, width: 100, height: 80 },
      { id: 'n2', position: { x: 200, y: 65 }, width: 100, height: 120 },
      { id: 'n3', position: { x: 400, y: 70 }, width: 100, height: 90 },
      { id: 'n4', position: { x: 80, y: 260 }, width: 100, height: 100 },
      { id: 'n5', position: { x: 250, y: 270 }, width: 100, height: 100 },
    ], 20)
    expect(five.get('n1')).toEqual({ x: 50, y: 60 })
    expect(five.get('n2')).toEqual({ x: 170, y: 60 })
    expect(five.get('n3')).toEqual({ x: 290, y: 60 })
    expect(five.get('n4')).toEqual({ x: 50, y: 200 })
    expect(five.get('n5')).toEqual({ x: 170, y: 200 })
  })

  it('serializes and parses library drag payloads safely', () => {
    const histRaw = serializeCanvasLibraryDragPayload({
      kind: 'history',
      taskId: 't1',
      imageId: 'img1',
      outputIndex: 0,
    })
    expect(parseCanvasLibraryDragPayload(histRaw)).toEqual({
      kind: 'history',
      taskId: 't1',
      imageId: 'img1',
      outputIndex: 0,
    })

    const item: CreativeItem = {
      id: 'asset-1',
      kind: 'asset',
      asset_category: 'model',
      title: '模特小夏',
      display_title: '模特小夏',
      content: '白衬衫女模特',
      tags: ['人像'],
      has_cover: true,
      example_ids: ['ex-1'],
      is_favorite: false,
    }
    const assetRaw = serializeCanvasLibraryDragPayload({ kind: 'creative-asset', item })
    expect(parseCanvasLibraryDragPayload(assetRaw)).toEqual({ kind: 'creative-asset', item })

    const nodeRaw = serializeCanvasLibraryDragPayload({ kind: 'canvas-node', nodeId: 'node-123' })
    expect(parseCanvasLibraryDragPayload(nodeRaw)).toEqual({ kind: 'canvas-node', nodeId: 'node-123' })
    expect(parseCanvasLibraryDragPayload('{"kind":"canvas-node","nodeId":""}')).toBeNull()
    expect(parseCanvasLibraryDragPayload('')).toBeNull()
    expect(parseCanvasLibraryDragPayload('not-json')).toBeNull()
  })
})
