import { useEffect, useId, useRef, useState } from 'react'
import {
  KNOWLEDGE_PAGE_SIZE,
  searchAgentKnowledge,
  type KnowledgeSearchPage,
  type KnowledgeSelection,
} from '../../lib/agentKnowledge'
import { CloseIcon } from '../icons'

export default function AgentKnowledgeControl({
  owner,
  conversationId,
  selection,
  canReference,
  protectedConversation,
  submitting,
  onChange,
}: {
  owner: string
  conversationId: string
  selection: KnowledgeSelection | null
  canReference: boolean
  protectedConversation: boolean
  submitting: boolean
  onChange: (selection: KnowledgeSelection | null) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
      <button
        type="button"
        className="studio-agent-control"
        aria-haspopup="dialog"
        disabled={submitting}
        onClick={() => setOpen(true)}
      >
        知识库
      </button>
      {selection && (
        <button
          type="button"
          className="studio-agent-control max-w-full"
          aria-label="移除知识库引用"
          title={`移除引用：${selection.title}`}
          disabled={submitting}
          onClick={() => onChange(null)}
        >
          <span className="max-w-40 truncate">{selection.title}</span>
          <CloseIcon aria-hidden="true" className="size-3.5 shrink-0" />
        </button>
      )}
      {protectedConversation && (
        <span className="text-xs text-gray-500 dark:text-gray-400" title="引用知识库的对话只用本站文本模型">
          本站文本
        </span>
      )}
      {open && (
        <KnowledgeSearchDialog
          owner={owner}
          conversationId={conversationId}
          canReference={canReference}
          onChange={onChange}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}

function KnowledgeSearchDialog({
  owner,
  conversationId,
  canReference,
  onChange,
  onClose,
}: {
  owner: string
  conversationId: string
  canReference: boolean
  onChange: (selection: KnowledgeSelection) => void
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const requestRef = useRef<AbortController>(null)
  const dialogTitle = useId()
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [page, setPage] = useState<KnowledgeSearchPage | null>(null)

  useEffect(() => {
    dialogRef.current?.showModal()
    return () => requestRef.current?.abort()
  }, [])

  async function search(q: string, nextOffset: number) {
    const normalized = q.trim()
    if (!normalized || loading) return
    setLoading(true)
    setError('')
    setPage(null)
    setQuery(normalized)
    setOffset(nextOffset)
    const controller = new AbortController()
    requestRef.current = controller
    try {
      const result = await searchAgentKnowledge(normalized, owner, nextOffset, controller.signal)
      if (!controller.signal.aborted) setPage(result)
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '知识库搜索失败。')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="studio-agent-skill-editor"
      aria-labelledby={dialogTitle}
      onClose={onClose}
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id={dialogTitle} className="text-base font-semibold">引用知识库</h2>
          <button type="button" className="studio-agent-control" onClick={() => dialogRef.current?.close()}>
            关闭
          </button>
        </div>
        <p className="text-sm text-gray-600 dark:text-gray-300">
          搜索有权限的 TXT、Markdown 文档。选中的片段仅发送给本站账号池 (Agent) 文本模型，此对话之后也仅使用本站文本模型。
        </p>
        {!canReference && <p className="text-sm text-gray-600 dark:text-gray-300">请先切换到本站账号池 (Agent) 对话模型，再添加引用。</p>}
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void search(input, 0) }}>
          <input
            value={input}
            maxLength={120}
            autoFocus
            aria-label="搜索知识库关键词"
            placeholder="输入关键词"
            className="studio-agent-skill-field min-w-0"
            onChange={(event) => setInput(event.target.value)}
          />
          <button className="studio-agent-control shrink-0" type="submit" disabled={!input.trim() || loading}>搜索</button>
        </form>
        {loading && <p role="status" className="text-sm">正在搜索…</p>}
        {error && (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>
            <button type="button" className="studio-agent-control" onClick={() => void search(query, offset)}>重试</button>
          </div>
        )}
        {page && (
          <div className="space-y-3">
            {page.items.length === 0 && <p className="text-sm text-gray-500 dark:text-gray-400">没有找到匹配的片段。</p>}
            <ul className="space-y-2">
              {page.items.map((item) => (
                <li key={item.id} className="min-w-0 space-y-2 rounded-xl border border-gray-200 p-3 dark:border-white/10">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium">{item.title}</p>
                      <p className="break-words text-xs text-gray-500 dark:text-gray-400">{item.filename}</p>
                    </div>
                    <button
                      type="button"
                      className="studio-agent-control"
                      disabled={!canReference}
                      aria-label={`引用片段：${item.title}`}
                      onClick={() => {
                        onChange({ owner, conversationId, query, offset, documentId: item.id, title: item.title })
                        dialogRef.current?.close()
                      }}
                    >
                      引用片段
                    </button>
                  </div>
                  <blockquote className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-sm text-gray-600 dark:text-gray-300">
                    {item.snippet}
                  </blockquote>
                </li>
              ))}
            </ul>
            {(offset > 0 || page.has_more) && (
              <div className="flex justify-end gap-2">
                <button type="button" className="studio-agent-control" disabled={offset === 0} onClick={() => void search(query, offset - KNOWLEDGE_PAGE_SIZE)}>
                  上一页
                </button>
                <button type="button" className="studio-agent-control" disabled={!page.has_more} onClick={() => void search(query, offset + KNOWLEDGE_PAGE_SIZE)}>
                  下一页
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </dialog>
  )
}
