import { useEffect, useRef } from 'react'
import { getCategoryShortLabel } from '~/lib/categories'
import { formatDateGroupLabel, formatDateTime, formatRelativeAge } from '~/lib/time'
import type { FeedItem, SortMode } from '~/lib/types'
import { BookmarkIcon } from './icons'

interface WireListProps {
  items: FeedItem[]
  selectedId: string | null
  scrollSignal: { id: string; seq: number } | null
  sort: SortMode
  wireDensity: 'rich' | 'compact'
  readIds: Set<string>
  bookmarkIds: Set<string>
  onSelect: (item: FeedItem) => void
  onToggleBookmark: (item: FeedItem) => void
  onResetFilters: () => void
}

export function WireList({
  items, selectedId, scrollSignal, sort, wireDensity, readIds, bookmarkIds, onSelect, onToggleBookmark, onResetFilters,
}: WireListProps) {
  const listRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!scrollSignal || !listRef.current) return
    listRef.current
      .querySelector<HTMLElement>(`[data-row-id="${CSS.escape(scrollSignal.id)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [scrollSignal])

  if (!items.length) {
    return (
      <div className="wire-wrap">
        <aside className="wire-col no-scroll" ref={listRef}>
          <div className="empty-state">
            <div>暂无匹配的电讯条目</div>
            <button type="button" className="act-btn" style={{ marginTop: '12px' }} onClick={onResetFilters}>重置筛选</button>
          </div>
        </aside>
      </div>
    )
  }

  const groups: Array<{ label: string; rows: FeedItem[] }> = []
  if (sort === 'latest') {
    const byDate = new Map<string, FeedItem[]>()
    for (const item of items) {
      const arr = byDate.get(item.ingested_date) ?? []
      arr.push(item)
      byDate.set(item.ingested_date, arr)
    }
    for (const [d, rows] of byDate) groups.push({ label: formatDateGroupLabel(d), rows })
  } else {
    groups.push({ label: sort === 'score' ? '按高赞排序' : '按热议排序', rows: items })
  }

  return (
    <div className="wire-wrap">
      <aside className="wire-col no-scroll" ref={listRef}>
        {groups.map((g) => (
          <div key={g.label}>
            <div className="wire-date-sep"><span>{g.label}</span><span>{g.rows.length}</span></div>
            {g.rows.map((item) => {
              const isBm = bookmarkIds.has(item.id)
              return (
                <div
                  key={item.id}
                  data-row-id={item.id}
                  className={`wire-row ${selectedId === item.id ? 'selected' : ''} ${readIds.has(item.id) ? 'read' : ''}`}
                  onClick={() => onSelect(item)}
                >
                  <div className="wr-head">
                    <div className="wr-score">
                      <span className={`wr-pts ${item.score >= 350 ? 'hot' : ''}`}>{item.score}</span>
                      <span className="wr-cmts">{item.num_comments}c</span>
                    </div>
                    <div>
                      <div className="wr-title">{item.title_zh}</div>
                      <div className="wr-meta">
                        <span className="wr-cat">{getCategoryShortLabel(item.category)}</span>
                        {item.hn_type === 'show_hn' && <span className="wr-badge">SHOW</span>}
                        {item.hn_type === 'ask_hn' && <span className="wr-badge">ASK</span>}
                        {item.extraction_status === 'restricted' && <span className="wr-warn">仅评论</span>}
                        <span>{item.domain || 'HN'}</span>
                        <span style={{ marginLeft: 'auto' }} title={formatDateTime(item.published_at)} suppressHydrationWarning>{formatRelativeAge(item.published_at)}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`wr-star ${isBm ? 'on' : ''}`}
                      title="收藏 (b)"
                      onClick={(e) => { e.stopPropagation(); onToggleBookmark(item) }}
                    >
                      <BookmarkIcon filled={isBm} />
                    </button>
                  </div>
                  {wireDensity === 'rich' && <div className="wr-brief">{item.tldr_zh}</div>}
                </div>
              )
            })}
          </div>
        ))}
      </aside>
    </div>
  )
}
