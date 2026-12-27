import { Link } from '@tanstack/react-router'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useDismiss } from '~/lib/local-state'
import type { ChannelFilter } from '~/lib/types'
import { MoonIcon, MoreIcon, RssIcon, SunIcon } from './icons'

const CHANNELS: Array<{ val: ChannelFilter; label: string; suffix?: string }> = [
  { val: 'all', label: '全部' },
  { val: 'deep', label: '深读' },
  { val: 'show_hn', label: 'Show', suffix: ' HN' },
  { val: 'ask_hn', label: 'Ask', suffix: ' HN' },
]

function MastheadShell({
  left, stretch = false, theme, onToggleTheme, showStatsLink = false, showAdminLink = true,
}: {
  left: ReactNode; stretch?: boolean; theme: 'light' | 'dark'; onToggleTheme: () => void
  showStatsLink?: boolean; showAdminLink?: boolean
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const closeMenu = useCallback(() => setMenuOpen(false), [])
  useDismiss(menuOpen, menuRef, closeMenu)
  const themeLabel = theme === 'dark' ? '切换日间模式' : '切换深色模式'

  return (
    <header className="mast-bar">
      <div className="mast-inner">
        <div className={`mast-left ${stretch ? 'mast-stretch' : ''}`}>{left}</div>
        <div className="mast-right">
          <div ref={menuRef} className="menu-anchor">
            <button type="button" className={`icon-btn tip hide-sm ${menuOpen ? 'active' : ''}`} data-tip="订阅源 RSS" aria-label="订阅源 RSS" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
              <RssIcon />
            </button>
            <button type="button" className={`icon-btn show-sm-flex ${menuOpen ? 'active' : ''}`} aria-label="更多菜单" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
              <MoreIcon />
            </button>
            {menuOpen && (
              <div className="nav-menu">
                {(showStatsLink || showAdminLink) && (
                  <div className="show-sm">
                    <div className="nav-menu-head">导航</div>
                    {showStatsLink && <Link to="/stats" className="nav-menu-item" onClick={closeMenu}><span>数据统计</span><span className="nav-menu-meta">/stats</span></Link>}
                    {showAdminLink && <Link to="/admin" className="nav-menu-item" onClick={closeMenu}><span>管理后台</span><span className="nav-menu-meta">/admin</span></Link>}
                    <div className="nav-menu-div" />
                  </div>
                )}
                <div className="nav-menu-head">订阅源</div>
                <a href="/feed.xml" target="_blank" rel="noopener noreferrer" className="nav-menu-item" onClick={closeMenu}><span>Atom XML</span><span className="nav-menu-meta">↗</span></a>
                <a href="/feed.json" target="_blank" rel="noopener noreferrer" className="nav-menu-item" onClick={closeMenu}><span>JSON Feed</span><span className="nav-menu-meta">↗</span></a>
              </div>
            )}
          </div>
          {showStatsLink && <Link to="/stats" className="nav-btn hide-sm">统计</Link>}
          {showAdminLink && <Link to="/admin" className="nav-btn hide-sm">管理</Link>}
          <button type="button" className="icon-btn tip" data-tip={themeLabel} aria-label={themeLabel} onClick={onToggleTheme}>
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </div>
    </header>
  )
}

export function SubpageMasthead({
  backLabel, theme, onToggleTheme, showStatsLink = false, showAdminLink = true,
}: {
  backLabel: string; theme: 'light' | 'dark'; onToggleTheme: () => void; showStatsLink?: boolean; showAdminLink?: boolean
}) {
  return (
    <MastheadShell
      theme={theme} onToggleTheme={onToggleTheme} showStatsLink={showStatsLink} showAdminLink={showAdminLink}
      left={
        <>
          <Link to="/" className="brand-lockup"><span className="brand-dot" /><span>HN 深度电讯</span></Link>
          <span className="mast-sep" />
          <Link to="/" className="nav-btn">{backLabel}</Link>
        </>
      }
    />
  )
}

export function Masthead({
  hnType, theme, onSelectType, onToggleTheme, onResetAll,
}: {
  hnType: ChannelFilter; theme: 'light' | 'dark'; onSelectType: (type: ChannelFilter) => void; onToggleTheme: () => void; onResetAll: () => void
}) {
  return (
    <MastheadShell
      stretch theme={theme} onToggleTheme={onToggleTheme} showStatsLink showAdminLink
      left={
        <>
          <button type="button" className="brand-lockup" onClick={onResetAll} title="重置筛选"><span className="brand-dot" /><span>HN 深度电讯</span></button>
          <span className="mast-sep" />
          <nav className="mast-tabs" aria-label="频道">
            {CHANNELS.map((ch) => (
              <button key={ch.val} type="button" className={`mast-tab ${hnType === ch.val ? 'active' : ''}`} onClick={() => onSelectType(ch.val)}>
                <span>{ch.label}{ch.suffix && <span className="hide-xs">{ch.suffix}</span>}</span>
              </button>
            ))}
          </nav>
        </>
      }
    />
  )
}
