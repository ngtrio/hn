import { Link } from '@tanstack/react-router'
import { useEffect, useRef, type ReactNode } from 'react'
import { CATEGORIES, getCategoryShortLabel, type CategoryId } from '~/lib/categories'
import type { SortMode } from '~/lib/types'
import { ChevronDownIcon, SearchIcon } from './icons'

const SORT_OPTIONS: Array<{ val: SortMode; label: string; cls: string }> = [
  { val: 'latest', label: '最新', cls: 'hide-sm' },
  { val: 'score', label: '高赞', cls: 'hide-sm' },
  { val: 'comments', label: '热议', cls: 'hide-md' },
]

export function SubpageMasthead({
  backLabel,
  theme,
  onToggleTheme,
  rightExtra,
}: {
  backLabel: string
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  rightExtra?: ReactNode
}) {
  return (
    <header className="mast-bar">
      <div className="mast-inner">
        <div className="mast-left">
          <Link to="/" className="brand-lockup">
            <span className="brand-dot" />
            <span>HN 深度电讯</span>
          </Link>
          <Link to="/" className="nav-btn">{backLabel}</Link>
        </div>
        <div className="mast-right">
          {rightExtra}
          <button type="button" className="nav-btn" onClick={onToggleTheme}>
            {theme === 'dark' ? '日间' : '深色'}
          </button>
        </div>
      </div>
    </header>
  )
}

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

export function Masthead(p: MastheadProps) {
  const popRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!p.popoverOpen) return
    const onDown = (e: MouseEvent) => {
      if (!popRef.current?.contains(e.target as Node) && !triggerRef.current?.contains(e.target as Node)) {
        p.setPopoverOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [p.popoverOpen, p.setPopoverOpen])

  const countMap = new Map(p.categoryCounts.map((c) => [c.category, c.count]))
  const sortedCats = [...CATEGORIES].sort((a, b) => (countMap.get(b.id) ?? 0) - (countMap.get(a.id) ?? 0))
  const curLabel = p.onlyBookmarks
    ? '收藏'
    : p.category !== 'all'
      ? getCategoryShortLabel(p.category)
      : p.hnType === 'show_hn'
        ? 'Show HN'
        : p.hnType === 'ask_hn'
          ? 'Ask HN'
          : '全部精选'

  const channels: Array<{ val: 'all' | 'show_hn' | 'ask_hn'; label: string }> = [
    { val: 'all', label: `全部 (${p.typeCounts.all})` },
    { val: 'show_hn', label: `Show HN (${p.typeCounts.show_hn})` },
    { val: 'ask_hn', label: `Ask HN (${p.typeCounts.ask_hn})` },
  ]

  return (
    <header className="mast-bar">
      <div className="mast-inner">
        <div className="mast-left">
          <button type="button" className="brand-lockup" onClick={p.onResetAll} title="回到全部精选">
            <span className="brand-dot" />
            <span>HN 深度电讯</span>
          </button>
          <button ref={triggerRef} type="button" className={`cat-trigger ${p.popoverOpen ? 'open' : ''}`} onClick={() => p.setPopoverOpen(!p.popoverOpen)} aria-expanded={p.popoverOpen}>
            <span>索引：{curLabel}</span>
            <ChevronDownIcon />
          </button>
          {p.tag && (
            <button type="button" className="nav-btn active" onClick={p.onClearTag}>
              #{p.tag} ×
            </button>
          )}
          <span className="tnum muted hide-sm" style={{ fontSize: '11px' }}>{p.posBadge}</span>
        </div>

        <div className="mast-right">
          <button type="button" className={`nav-btn hide-md ${p.hideRead ? 'active' : ''}`} onClick={p.onToggleHideRead}>仅未读</button>
          {SORT_OPTIONS.map((s) => (
            <button key={s.val} type="button" className={`nav-btn ${s.cls} ${p.sort === s.val ? 'active' : ''}`} onClick={() => p.onSelectSort(s.val)}>
              {s.label}
            </button>
          ))}
          <span className="hide-sm" style={{ color: 'var(--line)' }}>|</span>
          <button type="button" className="act-btn" style={{ padding: '3px 9px' }} onClick={p.onOpenSearch} title="搜索 (⌘K 或 /)">
            <SearchIcon />
            <span className="kbd hide-sm" style={{ marginLeft: '4px' }}>⌘K</span>
          </button>
          <button type="button" className="nav-btn hide-sm" onClick={p.onToggleDensity}>
            {p.wireDensity === 'rich' ? '摘要' : '标题'}
          </button>
          <Link to="/stats" className="nav-btn hide-md">状态</Link>
          <button type="button" className="nav-btn" onClick={p.onToggleTheme}>
            {p.theme === 'dark' ? '日间' : '深色'}
          </button>
        </div>

        {p.popoverOpen && (
          <div ref={popRef} className="cat-popover">
            <div className="pop-label">频道</div>
            <div className="row-wrap" style={{ marginBottom: '12px' }}>
              {channels.map((ch) => (
                <button key={ch.val} type="button" className={`act-btn ${p.hnType === ch.val && !p.onlyBookmarks ? 'active' : ''}`} onClick={() => { p.onSelectType(ch.val); p.setPopoverOpen(false) }}>
                  {ch.label}
                </button>
              ))}
              <button type="button" className={`act-btn ${p.onlyBookmarks ? 'active' : ''}`} onClick={() => { p.onToggleBookmarks(); p.setPopoverOpen(false) }}>
                收藏 ({p.bookmarkCount})
              </button>
            </div>

            <div className="pop-label">按领域筛选</div>
            <div className="pop-grid">
              <button type="button" className={`pop-item ${p.category === 'all' ? 'active' : ''}`} onClick={() => { p.onSelectCategory('all'); p.setPopoverOpen(false) }}>
                <span>全部领域</span>
                <span className="pop-count">{p.typeCounts.all}</span>
              </button>
              {sortedCats.map((c) => (
                <button key={c.id} type="button" className={`pop-item ${p.category === c.id ? 'active' : ''}`} onClick={() => { p.onSelectCategory(p.category === c.id ? 'all' : c.id); p.setPopoverOpen(false) }}>
                  <span>{c.shortLabel}</span>
                  <span className="pop-count">{countMap.get(c.id) ?? 0}</span>
                </button>
              ))}
            </div>

            <div className="pop-foot tnum muted">
              <span>订阅源</span>
              <div className="row-wrap" style={{ gap: '10px' }}>
                <a href="/feed.xml" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)' }}>Atom XML</a>
                <a href="/feed.json" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)' }}>JSON Feed</a>
                <Link to="/stats" style={{ color: 'var(--ink-2)' }} onClick={() => p.setPopoverOpen(false)}>/stats</Link>
              </div>
            </div>
          </div>
        )}
      </div>
    </header>
  )
}
