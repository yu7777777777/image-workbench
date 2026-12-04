import type { CreativeItem } from '../lib/creativeLibrary'

const KIND_LABELS: Record<CreativeItem['kind'], string> = {
  prompt: '生图提示词',
  asset: '视觉资产',
  skill: 'Agent 预设',
}

export default function CreativeLibraryLink({ kind, className, onNavigate }: {
  kind: CreativeItem['kind']
  className?: string
  onNavigate: () => void
}) {
  return <a className={className} href={`/creative/?kind=${kind}`} target="_parent" onClick={(event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || window.parent === window) return
    event.preventDefault()
    onNavigate()
    window.parent.postMessage({ type: 'open-creative-library', kind }, window.location.origin)
  }}>{KIND_LABELS[kind]}</a>
}
