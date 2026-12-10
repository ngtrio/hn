import { useEffect, useRef } from 'react'
import { getCategoryShortLabel } from '~/lib/categories'
import { formatDateGroupLabel, formatTimeHM } from '~/lib/time'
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
  items,
  selectedId,
  scrollSignal,
  sort,
  wireDensity,
  readIds,
  bookmarkIds,
  onSelect,
  onToggleBookmark,
  onResetFilters,
}: WireListProps) {
  const listRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!scrollSignal || !listRef.current) return
    const el = listRef.current.querySelector<HTMLElement>(
      `[data-row-id="${CSS.escape(scrollSignal.id)}"]`,
    )
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [scrollSignal])

  if (items.length === 0) {
    return (
      <div className="wire-wrap">
        <aside className="wire-col no-scroll" ref={listRef}>
          <div className="empty-state">
            <div>暂无匹配的电讯条目</div>
            <button
              type="button"
              className="act-btn"
              style={{ marginTop: '12px' }}
              onClick={onResetFilters}
            >
              重置筛选
            </button>
          </div>
        </aside>
      </div>
    )
  }

  const groups: Array<{ label: string; rows: FeedItem[] }> = []
  if (sort === 'latest') {
    const byDate = new Map<string, FeedItem[]>()
    for (const item of items) {
      const key = item.ingested_date
      const arr = byDate.get(key)
      if (arr) arr.push(item)
      else byDate.set(key, [item])
    }
    for (const [dateStr, rows] of byDate.entries()) {
      groups.push({ label: formatDateGroupLabel(dateStr), rows })
    }
  } else {
    groups.push({
      label: sort === 'score' ? '按高赞排序' : '按热议排序',
      rows: items,
    })
  }

  return (
    <div className="wire-wrap">
      <aside className="wire-col no-scroll" ref={listRef}>
        {groups.map((group) => (
          <div key={group.label}>
            <div className="wire-date-sep">
              <span>{group.label}</span>
              <span>{group.rows.length}</span>
            </div>
            {group.rows.map((item) => {
              const isSelected = selectedId === item.id
              const isRead = readIds.has(item.id)
              const isBookmarked = bookmarkIds.has(item.id)
              return (
                <div
                  key={item.id}
                  data-row-id={item.id}
                  className={`wire-row ${isSelected ? 'selected' : ''} ${isRead ? 'read' : ''}`}
                  onClick={() => onSelect(item)}
                >
                  <div className="wr-head">
                    <div className="wr-score">
                      <span className={`wr-pts ${item.score >= 350 ? 'hot' : ''}`}>
                        {item.score}
                      </span>
                      <span className="wr-cmts">{item.num_comments}c</span>
                    </div>
                    <div>
                      <div className="wr-title">{item.title_zh}</div>
                      <div className="wr-meta">
                        <span className="wr-cat">{getCategoryShortLabel(item.category)}</span>
                        {item.hn_type === 'show_hn' && <span className="wr-badge">SHOW</span>}
                        {item.hn_type === 'ask_hn' && <span className="wr-badge">ASK</span>}
                        {item.extraction_status === 'restricted' && (
                          <span className="wr-warn">仅评论</span>
                        )}
                        <span>{item.domain || 'HN'}</span>
                        <span style={{ marginLeft: 'auto' }}>
                          {formatTimeHM(item.ingested_at)}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`wr-star ${isBookmarked ? 'on' : ''}`}
                      title="收藏 (b)"
                      aria-label={isBookmarked ? '取消收藏' : '收藏'}
                      onClick={(e) => {
                        e.stopPropagation()
                        onToggleBookmark(item)
                      }}
                    >
                      <BookmarkIcon filled={isBookmarked} />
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
