import type { ReactNode } from 'react'

import type { TaskRecord } from '../../types'
import { useTooltip } from '../../hooks/useTooltip'
import ViewportTooltip from '../ViewportTooltip'

function BatchActionButton({
  tooltip,
  className,
  disabled = false,
  onClick,
  children,
}: {
  tooltip: string
  className: string
  disabled?: boolean
  onClick: () => void | Promise<void>
  children: ReactNode
}) {
  const tooltipState = useTooltip()

  return (
    <span className="relative inline-flex" {...tooltipState.handlers}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          tooltipState.dismiss()
          if (disabled) return
          void onClick()
        }}
        className={className}
        aria-label={tooltip}
      >
        {children}
      </button>
      <ViewportTooltip visible={tooltipState.visible} className="whitespace-nowrap">
        {tooltip}
      </ViewportTooltip>
    </span>
  )
}

export default function InputBatchBars({
  showFavoriteCollectionBatchBar,
  showTaskBatchBar,
  selectedTaskIds,
  tasks,
  clearFavoriteCollectionSelection,
  onSelectAllVisibleFavoriteCollections,
  onInvertVisibleFavoriteCollections,
  onDownloadSelectedFavoriteCollections,
  onDeleteSelectedFavoriteCollections,
  clearSelection,
  onSelectAllVisibleTasks,
  onInvertVisibleTasks,
  onToggleFavorite,
  onDownloadSelected,
  onDeleteSelected,
}: {
  showFavoriteCollectionBatchBar: boolean
  showTaskBatchBar: boolean
  selectedTaskIds: string[]
  tasks: TaskRecord[]
  clearFavoriteCollectionSelection: () => void
  onSelectAllVisibleFavoriteCollections: () => void
  onInvertVisibleFavoriteCollections: () => void
  onDownloadSelectedFavoriteCollections: () => void | Promise<void>
  onDeleteSelectedFavoriteCollections: () => void
  clearSelection: () => void
  onSelectAllVisibleTasks: () => void
  onInvertVisibleTasks: () => void
  onToggleFavorite: () => void
  onDownloadSelected: () => void | Promise<void>
  onDeleteSelected: () => void
}) {
  if (showFavoriteCollectionBatchBar) {
    return (
      <div className="flex justify-center mb-3" data-no-drag-select="true">
        <div className="bg-white dark:bg-[#1f2024] shadow-[0_12px_32px_rgba(15,23,42,0.22)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.48)] rounded-full flex items-center gap-0.5 px-2 py-1 border border-slate-200 dark:border-white/15 ring-1 ring-slate-900/[0.06] dark:ring-white/10 pointer-events-auto">
          <BatchActionButton
            onClick={clearFavoriteCollectionSelection}
            className="p-2 rounded-full text-slate-600 dark:text-gray-300 hover:bg-slate-100 dark:hover:bg-white/10 hover:text-slate-900 dark:hover:text-white transition-colors"
            tooltip="取消选择"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </BatchActionButton>
          <div className="w-px h-5 bg-slate-200 dark:bg-white/15 mx-0.5"></div>
          <BatchActionButton
            onClick={onSelectAllVisibleFavoriteCollections}
            className="p-2 rounded-full text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:text-blue-700 dark:hover:text-blue-300 transition-colors"
            tooltip="全选收藏夹"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <path d="M9 12l2 2 4-4" />
            </svg>
          </BatchActionButton>
          <BatchActionButton
            onClick={onInvertVisibleFavoriteCollections}
            className="p-2 rounded-full text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-500/15 hover:text-purple-700 dark:hover:text-purple-300 transition-colors"
            tooltip="反选收藏夹"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
              <path strokeDasharray="4 4" d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z" />
              <path d="M8 12h8M13 9l3 3-3 3" />
            </svg>
          </BatchActionButton>
          <div className="w-px h-5 bg-slate-200 dark:bg-white/15 mx-0.5"></div>
          <BatchActionButton
            onClick={onDownloadSelectedFavoriteCollections}
            className="p-2 rounded-full text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors"
            tooltip="下载选中"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
          </BatchActionButton>
          <div className="w-px h-5 bg-slate-200 dark:bg-white/15 mx-0.5"></div>
          <BatchActionButton
            onClick={onDeleteSelectedFavoriteCollections}
            className="p-2 rounded-full text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/15 hover:text-red-700 dark:hover:text-red-300 transition-colors"
            tooltip="删除选中"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </BatchActionButton>
        </div>
      </div>
    )
  }

  if (!showTaskBatchBar) return null

  const hasSelected = selectedTaskIds.length > 0

  return (
    <div className="flex justify-center mb-3" data-no-drag-select="true">
      <div className="bg-white dark:bg-[#1f2024] shadow-[0_12px_32px_rgba(15,23,42,0.22)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.48)] rounded-full flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 dark:border-white/15 ring-1 ring-slate-900/[0.06] dark:ring-white/10 pointer-events-auto">
        <BatchActionButton
          onClick={clearSelection}
          className="p-1.5 rounded-full text-slate-600 dark:text-gray-300 hover:bg-slate-100 dark:hover:bg-white/10 hover:text-slate-900 dark:hover:text-white transition-colors"
          tooltip="退出选择"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </BatchActionButton>
        <span
          className={
            hasSelected
              ? 'px-2.5 py-0.5 rounded-full text-xs font-semibold tabular-nums whitespace-nowrap select-none bg-blue-50 text-blue-700 border border-blue-200/80 dark:bg-blue-500/20 dark:text-blue-200 dark:border-blue-400/30'
              : 'px-2.5 py-0.5 rounded-full text-xs font-medium whitespace-nowrap select-none bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-gray-300'
          }
        >
          {hasSelected ? `已选 ${selectedTaskIds.length} 张` : '点击图片勾选'}
        </span>
        <div className="w-px h-4 bg-slate-200 dark:bg-white/15 mx-0.5"></div>
        <button
          type="button"
          onClick={onSelectAllVisibleTasks}
          className="px-2.5 py-1 rounded-full text-xs font-medium text-slate-700 dark:text-gray-200 hover:bg-slate-100 dark:hover:bg-white/10 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap"
        >
          全选
        </button>
        <button
          type="button"
          onClick={onInvertVisibleTasks}
          className="px-2.5 py-1 rounded-full text-xs font-medium text-slate-700 dark:text-gray-200 hover:bg-slate-100 dark:hover:bg-white/10 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap"
        >
          反选
        </button>
        <div className="w-px h-4 bg-slate-200 dark:bg-white/15 mx-0.5"></div>
        <BatchActionButton
          onClick={onToggleFavorite}
          disabled={!hasSelected}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-500/15 transition-colors disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
          tooltip="编辑收藏夹"
        >
          {hasSelected && selectedTaskIds.every((id) => tasks.find((t) => t.id === id)?.isFavorite) ? (
            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
              <path d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z" />
            </svg>
          ) : (
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
            </svg>
          )}
          <span className="hidden sm:inline">收藏</span>
        </BatchActionButton>
        <BatchActionButton
          onClick={onDownloadSelected}
          disabled={!hasSelected}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 transition-colors disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
          tooltip="下载选中"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          <span className="hidden sm:inline">下载</span>
        </BatchActionButton>
        <div className="w-px h-4 bg-slate-200 dark:bg-white/15 mx-0.5"></div>
        <button
          type="button"
          disabled={!hasSelected}
          onClick={onDeleteSelected}
          className="inline-flex items-center gap-1 rounded-full bg-red-500 hover:bg-red-600 disabled:bg-slate-200 dark:disabled:bg-white/10 disabled:text-slate-400 dark:disabled:text-gray-500 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors whitespace-nowrap disabled:cursor-not-allowed"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          </svg>
          <span>删除{hasSelected ? ` (${selectedTaskIds.length})` : ''}</span>
        </button>
      </div>
    </div>
  )
}
