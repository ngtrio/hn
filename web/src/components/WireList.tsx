import { useCallback, useEffect, useRef, useState } from 'react'
import { CATEGORIES, getCategoryShortLabel, type CategoryId } from '~/lib/categories'
import { useDismiss, type ReaderPrefs } from '~/lib/local-state'
import { formatDateGroupLabel } from '~/lib/time'
import type { FeedItem, SortMode } from '~/lib/types'
import { ChevronDownIcon, CloseIcon, DensityCompactIcon, DensityRichIcon } from './icons'
import { Time } from './Time'

const SORT_CYCLE: SortMode[] = ['latest', 'score', 'comments']
const SORT_LABELS: Record<SortMode, string> = { latest: '最新', score: '高赞', comments: '热议' }

interface WireListProps {
  items: FeedItem[]
  selectedId: string | null
  scrollSignal: { id: string; seq: number } | null
  filter: { cat?: string; tag?: string; sort?: SortMode }
  prefs: Pick<ReaderPrefs, 'hideRead' | 'wireDensity'>
  categoryCounts: Array<{ category: CategoryId; count: number }>
  totalCount: number
  readIds: Set<string>
  onSelect: (item: FeedItem) => void
  onFilter: (patch: { cat?: string; tag?: string; sort?: SortMode; post?: string }) => void
  onUpdatePrefs: (patch: Partial<ReaderPrefs>) => void
  onResetFilters: () => void
}

export function WireList({
  items, selectedId, scrollSignal, filter, prefs, categoryCounts, totalCount, readIds,
  onSelect, onFilter, onUpdatePrefs, onResetFilters,
}: WireListProps) {
  const listRef = useRef<HTMLElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const [catOpen, setCatOpen] = useState(false)
  const closeCat = useCallback(() => setCatOpen(false), [])

  useEffect(() => {
    if (!scrollSignal || !listRef.current) return
    listRef.current
      .querySelector<HTMLElement>(`[data-row-id="${CSS.escape(scrollSignal.id)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [scrollSignal])

  useDismiss(catOpen, barRef, closeCat)

  const category = filter.cat ?? 'all'
  const sort = filter.sort ?? 'latest'
  const countMap = new Map(categoryCounts.map((c) => [c.category, c.count]))
  const sortedCats = [...CATEGORIES].sort((a, b) => (countMap.get(b.id) ?? 0) - (countMap.get(a.id) ?? 0))

  const nextSort = SORT_CYCLE[(SORT_CYCLE.indexOf(sort) + 1) % SORT_CYCLE.length]
  const sortTip = `切换为按${SORT_LABELS[nextSort]}`
  const densityTip = prefs.wireDensity === 'rich' ? '切换为紧凑标题' : '切换为含摘要'
  const activeIdx = selectedId ? items.findIndex((i) => i.id === selectedId) + 1 : 0
  const posBadge = `${String(activeIdx).padStart(2, '0')} / ${String(items.length).padStart(2, '0')}`

  const groups: Array<{ label: string; rows: FeedItem[] }> = []
  if (items.length) {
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
  }

  const pickCat = (cat: string) => {
    onFilter({ cat: cat === 'all' ? undefined : cat, post: undefined })
    setCatOpen(false)
  }

  return (
    <div className="wire-wrap">
      <div ref={barRef} className="wire-bar">
        <div className="wire-bar-left">
          <button type="button" className={`wire-cat-btn ${catOpen ? 'open' : ''} ${category !== 'all' ? 'filtered' : ''}`} onClick={() => setCatOpen((v) => !v)} aria-expanded={catOpen}>
            <span>{category === 'all' ? '全部领域' : getCategoryShortLabel(category)}</span>
            <ChevronDownIcon open={catOpen} />
          </button>
          {category !== 'all' && (
            <button type="button" className="clear-x" title="清除领域筛选" aria-label="清除领域筛选" onClick={() => pickCat('all')}>
              <CloseIcon />
            </button>
          )}
          <button type="button" className={`wire-unread ${prefs.hideRead ? 'active' : ''}`} aria-pressed={prefs.hideRead} onClick={() => onUpdatePrefs({ hideRead: !prefs.hideRead })}>
            {prefs.hideRead && <span className="dot-ind" />}<span>未读</span>
          </button>
          {filter.tag && (
            <button type="button" className="nav-btn active xs ellipsis" onClick={() => onFilter({ tag: undefined, post: undefined })}>
              #{filter.tag} ×
            </button>
          )}
        </div>

        <div className="wire-bar-right">
          <button
            type="button"
            className={`sort-cycle tip ${sort !== 'latest' ? 'active' : ''}`}
            data-tip={sortTip}
            aria-label={`当前按${SORT_LABELS[sort]}排序，${sortTip}`}
            onClick={() => onFilter({ sort: nextSort === 'latest' ? undefined : nextSort })}
          >
            <span>{SORT_LABELS[sort]}</span>
            <span className="sort-pips" aria-hidden="true">
              {SORT_CYCLE.map((m) => <span key={m} className={`sort-pip ${sort === m ? 'on' : ''}`} />)}
            </span>
          </button>
          <span className="mast-sep-sm" />
          <button
            type="button"
            className="icon-btn sm tip"
            data-tip={densityTip}
            aria-label={densityTip}
            onClick={() => onUpdatePrefs({ wireDensity: prefs.wireDensity === 'rich' ? 'compact' : 'rich' })}
          >
            {prefs.wireDensity === 'rich' ? <DensityRichIcon /> : <DensityCompactIcon />}
          </button>
          <span className="tnum muted wire-pos">{posBadge}</span>
        </div>

        {catOpen && (
          <div className="cat-sheet">
            <div className="cat-sheet-grid">
              <button type="button" className={`pop-item ${category === 'all' ? 'active' : ''}`} onClick={() => pickCat('all')}>
                <span>全部领域</span><span className="pop-count">{totalCount}</span>
              </button>
              {sortedCats.map((c) => (
                <button key={c.id} type="button" className={`pop-item ${category === c.id ? 'active' : ''}`} onClick={() => pickCat(category === c.id ? 'all' : c.id)}>
                  <span>{c.shortLabel}</span><span className="pop-count">{countMap.get(c.id) ?? 0}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <aside className="wire-col no-scroll" ref={listRef}>
        {!items.length ? (
          <div className="empty-state">
            <div>暂无匹配的电讯条目</div>
            <button type="button" className="act-btn" style={{ marginTop: '12px' }} onClick={onResetFilters}>重置筛选</button>
          </div>
        ) : (
          groups.map((g) => (
            <div key={g.label}>
              <div className="wire-date-sep"><span>{g.label}</span><span>{g.rows.length}</span></div>
              {g.rows.map((item) => (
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
                        <Time iso={item.published_at} tipAlign="right" style={{ marginLeft: 'auto' }} />
                      </div>
                    </div>
                  </div>
                  {prefs.wireDensity === 'rich' && <div className="wr-brief">{item.tldr_zh}</div>}
                </div>
              ))}
            </div>
          ))
        )}
      </aside>
    </div>
  )
}
