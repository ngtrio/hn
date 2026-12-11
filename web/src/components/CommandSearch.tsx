import { useEffect, useRef, useState } from 'react'
import { getCategoryShortLabel } from '~/lib/categories'
import { fetchSearchItems } from '~/lib/server-fns'
import type { FeedItem } from '~/lib/types'
import { SearchIcon } from './icons'

export function CommandSearch({
  open, initialItems, onClose, onPick,
}: {
  open: boolean
  initialItems: FeedItem[]
  onClose: () => void
  onPick: (item: FeedItem) => void
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<FeedItem[]>(initialItems.slice(0, 8))
  const [loading, setLoading] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setResults(initialItems.slice(0, 8))
    setActiveIdx(0)
    const t = window.setTimeout(() => inputRef.current?.focus(), 10)
    return () => window.clearTimeout(t)
  }, [open, initialItems])

  useEffect(() => {
    if (!open) return
    const q = query.trim()
    if (!q) {
      setResults(initialItems.slice(0, 8))
      setActiveIdx(0)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    const t = window.setTimeout(async () => {
      try {
        const hits = await fetchSearchItems({ data: { q, limit: 12 } })
        if (!cancelled) { setResults(hits); setActiveIdx(0) }
      } catch {
        if (!cancelled) setResults([])
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 150)
    return () => { cancelled = true; window.clearTimeout(t) }
  }, [open, query, initialItems])

  if (!open) return null

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
    else if (e.key === 'ArrowDown' && results.length) { e.preventDefault(); setActiveIdx((i) => (i + 1) % results.length) }
    else if (e.key === 'ArrowUp' && results.length) { e.preventDefault(); setActiveIdx((i) => (i - 1 + results.length) % results.length) }
    else if (e.key === 'Enter' && results[activeIdx]) { e.preventDefault(); onPick(results[activeIdx]) }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cmd-box" role="dialog" aria-modal="true" aria-label="站内全文搜索">
        <div className="cmd-input-row">
          <span style={{ color: 'var(--accent)' }}><SearchIcon /></span>
          <input ref={inputRef} className="cmd-input" placeholder="搜索中文/英文标题、要点、评论、标签或域名…" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKeyDown} autoComplete="off" />
          <span className="kbd">ESC</span>
        </div>
        <div className="cmd-results no-scroll">
          {loading ? (
            <div className="muted" style={{ padding: '24px', textAlign: 'center' }}>检索中…</div>
          ) : !results.length ? (
            <div className="muted" style={{ padding: '26px', textAlign: 'center' }}>无匹配条目</div>
          ) : (
            results.map((item, i) => (
              <button key={item.id} type="button" className={`cmd-row ${i === activeIdx ? 'active' : ''}`} onMouseEnter={() => setActiveIdx(i)} onClick={() => onPick(item)}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 650, fontSize: '13px' }}>{item.title_zh}</div>
                  <div className="muted ellipsis" style={{ fontSize: '11.5px' }}>
                    {getCategoryShortLabel(item.category)} · {item.domain || 'HN'} · {item.tldr_zh}
                  </div>
                </div>
                <span className="tnum" style={{ color: 'var(--accent)', fontWeight: 800, flexShrink: 0 }}>{item.score}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
