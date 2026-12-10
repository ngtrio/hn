import { Link } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { CATEGORIES, getCategoryShortLabel, type CategoryId } from '~/lib/categories'
import type { SortMode } from '~/lib/types'
import { ChevronDownIcon, SearchIcon } from './icons'

interface MastheadProps {
  hnType: 'all' | 'show_hn' | 'ask_hn'
  category: string
  tag: string | null
  sort: SortMode
  onlyBookmarks: boolean
  hideRead: boolean
  wireDensity: 'rich' | 'compact'
  theme: 'light' | 'dark'
  popoverOpen: boolean
  setPopoverOpen: (open: boolean) => void
  categoryCounts: Array<{ category: CategoryId; count: number }>
  typeCounts: { all: number; show_hn: number; ask_hn: number }
  bookmarkCount: number
  posBadge: string
  onSelectType: (type: 'all' | 'show_hn' | 'ask_hn') => void
  onSelectCategory: (cat: string) => void
  onClearTag: () => void
  onToggleBookmarks: () => void
  onToggleHideRead: () => void
  onSelectSort: (sort: SortMode) => void
  onOpenSearch: () => void
  onToggleDensity: () => void
  onToggleTheme: () => void
  onResetAll: () => void
}

export function Masthead(props: MastheadProps) {
  const {
    hnType,
    category,
    tag,
    sort,
    onlyBookmarks,
    hideRead,
    wireDensity,
    theme,
    popoverOpen,
    setPopoverOpen,
    categoryCounts,
    typeCounts,
    bookmarkCount,
    posBadge,
    onSelectType,
    onSelectCategory,
    onClearTag,
    onToggleBookmarks,
    onToggleHideRead,
    onSelectSort,
    onOpenSearch,
    onToggleDensity,
    onToggleTheme,
    onResetAll,
  } = props

  const popRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!popoverOpen) return
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        popRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return
      }
      setPopoverOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [popoverOpen, setPopoverOpen])

  const countMap = new Map(categoryCounts.map((c) => [c.category, c.count]))
  const sortedCategories = [...CATEGORIES].sort(
    (a, b) => (countMap.get(b.id) ?? 0) - (countMap.get(a.id) ?? 0),
  )

  const curViewLabel = onlyBookmarks
    ? '收藏'
    : category !== 'all'
      ? getCategoryShortLabel(category)
      : hnType === 'show_hn'
        ? 'Show HN'
        : hnType === 'ask_hn'
          ? 'Ask HN'
          : '全部精选'

  return (
    <header className="mast-bar">
      <div className="mast-inner">
        <div className="mast-left">
          <button
            type="button"
            className="brand-lockup"
            onClick={onResetAll}
            title="回到全部精选"
          >
            <span className="brand-dot" />
            <span>HN 深度电讯</span>
          </button>

          <button
            ref={triggerRef}
            type="button"
            className={`cat-trigger ${popoverOpen ? 'open' : ''}`}
            onClick={() => setPopoverOpen(!popoverOpen)}
            aria-expanded={popoverOpen}
          >
            <span>索引：{curViewLabel}</span>
            <ChevronDownIcon />
          </button>

          {tag && (
            <button
              type="button"
              className="nav-btn active"
              onClick={onClearTag}
              title="清除标签筛选"
            >
              #{tag} ×
            </button>
          )}

          <span className="tnum muted hide-sm" style={{ fontSize: '11px' }}>
            {posBadge}
          </span>
        </div>

        <div className="mast-right">
          <button
            type="button"
            className={`nav-btn hide-md ${hideRead ? 'active' : ''}`}
            onClick={onToggleHideRead}
          >
            仅未读
          </button>
          <button
            type="button"
            className={`nav-btn hide-sm ${sort === 'latest' ? 'active' : ''}`}
            onClick={() => onSelectSort('latest')}
          >
            最新
          </button>
          <button
            type="button"
            className={`nav-btn hide-sm ${sort === 'score' ? 'active' : ''}`}
            onClick={() => onSelectSort('score')}
          >
            高赞
          </button>
          <button
            type="button"
            className={`nav-btn hide-md ${sort === 'comments' ? 'active' : ''}`}
            onClick={() => onSelectSort('comments')}
          >
            热议
          </button>

          <span className="hide-sm" style={{ color: 'var(--line)' }}>
            |
          </span>

          <button
            type="button"
            className="act-btn"
            style={{ padding: '3px 9px' }}
            onClick={onOpenSearch}
            title="搜索 (⌘K 或 /)"
          >
            <SearchIcon />
            <span className="kbd hide-sm" style={{ marginLeft: '4px' }}>
              ⌘K
            </span>
          </button>

          <button
            type="button"
            className="nav-btn hide-sm"
            onClick={onToggleDensity}
            title="切换左栏密度"
          >
            {wireDensity === 'rich' ? '摘要' : '标题'}
          </button>

          <Link to="/stats" className="nav-btn hide-md" title="同步与成本状态">
            状态
          </Link>

          <button type="button" className="nav-btn" onClick={onToggleTheme}>
            {theme === 'dark' ? '日间' : '深色'}
          </button>
        </div>

        {popoverOpen && (
          <div ref={popRef} className="cat-popover">
            <div className="pop-label">频道</div>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' }}>
              <button
                type="button"
                className={`act-btn ${hnType === 'all' && !onlyBookmarks ? 'active' : ''}`}
                onClick={() => {
                  onSelectType('all')
                  setPopoverOpen(false)
                }}
              >
                全部 ({typeCounts.all})
              </button>
              <button
                type="button"
                className={`act-btn ${hnType === 'show_hn' && !onlyBookmarks ? 'active' : ''}`}
                onClick={() => {
                  onSelectType('show_hn')
                  setPopoverOpen(false)
                }}
              >
                Show HN ({typeCounts.show_hn})
              </button>
              <button
                type="button"
                className={`act-btn ${hnType === 'ask_hn' && !onlyBookmarks ? 'active' : ''}`}
                onClick={() => {
                  onSelectType('ask_hn')
                  setPopoverOpen(false)
                }}
              >
                Ask HN ({typeCounts.ask_hn})
              </button>
              <button
                type="button"
                className={`act-btn ${onlyBookmarks ? 'active' : ''}`}
                onClick={() => {
                  onToggleBookmarks()
                  setPopoverOpen(false)
                }}
              >
                收藏 ({bookmarkCount})
              </button>
            </div>

            <div className="pop-label">按领域筛选</div>
            <div className="pop-grid">
              <button
                type="button"
                className={`pop-item ${category === 'all' ? 'active' : ''}`}
                onClick={() => {
                  onSelectCategory('all')
                  setPopoverOpen(false)
                }}
              >
                <span>全部领域</span>
                <span className="pop-count">{typeCounts.all}</span>
              </button>
              {sortedCategories.map((c) => {
                const count = countMap.get(c.id) ?? 0
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`pop-item ${category === c.id ? 'active' : ''}`}
                    onClick={() => {
                      onSelectCategory(category === c.id ? 'all' : c.id)
                      setPopoverOpen(false)
                    }}
                  >
                    <span>{c.shortLabel}</span>
                    <span className="pop-count">{count}</span>
                  </button>
                )
              })}
            </div>

            <div
              style={{
                marginTop: '12px',
                paddingTop: '10px',
                borderTop: '1px solid var(--line-soft)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '11px',
              }}
              className="tnum muted"
            >
              <span>订阅源</span>
              <div style={{ display: 'flex', gap: '10px' }}>
                <a href="/feed.xml" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)' }}>
                  Atom XML
                </a>
                <a href="/feed.json" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)' }}>
                  JSON Feed
                </a>
                <Link to="/stats" style={{ color: 'var(--ink-2)' }} onClick={() => setPopoverOpen(false)}>
                  /stats
                </Link>
              </div>
            </div>
          </div>
        )}
      </div>
    </header>
  )
}
