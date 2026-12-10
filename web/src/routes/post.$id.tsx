import { Link, createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { DeepSheet } from '~/components/DeepSheet'
import {
  loadBookmarks,
  loadPrefs,
  loadReadIds,
  saveBookmarks,
  savePrefs,
  saveReadIds,
  type BookmarkSnapshot,
  type ReaderPrefs,
} from '~/lib/local-state'
import { fetchItemById } from '~/lib/server-fns'
import type { FeedItem } from '~/lib/types'

export const Route = createFileRoute('/post/$id')({
  loader: async ({ params }) => {
    const id = decodeURIComponent(params.id)
    return fetchItemById({ data: { id } })
  },
  head: ({ loaderData }) => {
    if (!loaderData) {
      return {
        meta: [{ title: '条目未找到 — HN 深度电讯' }],
      }
    }
    return {
      meta: [
        { title: `${loaderData.title_zh} — HN 深度电讯` },
        { name: 'description', content: loaderData.tldr_zh },
        { property: 'og:title', content: loaderData.title_zh },
        { property: 'og:description', content: loaderData.tldr_zh },
        { property: 'og:type', content: 'article' },
      ],
    }
  },
  component: PostDetailPage,
})

function PostDetailPage() {
  const item = Route.useLoaderData()
  const [prefs, setPrefs] = useState<ReaderPrefs>({
    theme: 'light',
    wireDensity: 'rich',
    hideRead: false,
  })
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set())
  const [bookmarks, setBookmarks] = useState<Map<string, BookmarkSnapshot>>(() => new Map())

  useEffect(() => {
    const p = loadPrefs()
    setPrefs(p)
    document.documentElement.setAttribute('data-theme', p.theme)
    const reads = loadReadIds()
    if (item && !reads.has(item.id)) {
      reads.add(item.id)
      saveReadIds(reads)
    }
    setReadIds(reads)
    setBookmarks(loadBookmarks())
  }, [item])

  const handleToggleTheme = () => {
    const next: ReaderPrefs = {
      ...prefs,
      theme: prefs.theme === 'dark' ? 'light' : 'dark',
    }
    setPrefs(next)
    savePrefs(next)
  }

  const handleToggleBookmark = (target: FeedItem) => {
    setBookmarks((prev) => {
      const next = new Map(prev)
      if (next.has(target.id)) next.delete(target.id)
      else {
        next.set(target.id, {
          id: target.id,
          title_zh: target.title_zh,
          url: target.url,
          saved_at: new Date().toISOString(),
        })
      }
      saveBookmarks(next)
      return next
    })
  }

  const handleToggleRead = (target: FeedItem) => {
    setReadIds((prev) => {
      const next = new Set(prev)
      if (next.has(target.id)) next.delete(target.id)
      else next.add(target.id)
      saveReadIds(next)
      return next
    })
  }

  return (
    <div className="shell-page">
      <header className="mast-bar">
        <div className="mast-inner">
          <div className="mast-left">
            <Link to="/" className="brand-lockup">
              <span className="brand-dot" />
              <span>HN 深度电讯</span>
            </Link>
            <Link to="/" className="nav-btn">
              ← 返回双栏电讯流
            </Link>
          </div>
          <div className="mast-right">
            <Link to="/stats" className="nav-btn">
              状态
            </Link>
            <button type="button" className="nav-btn" onClick={handleToggleTheme}>
              {prefs.theme === 'dark' ? '日间' : '深色'}
            </button>
          </div>
        </div>
      </header>

      <div className="c2c-single">
        <div className="c2c-single-inner">
          {item ? (
            <DeepSheet
              item={item}
              standalone
              isBookmarked={bookmarks.has(item.id)}
              isRead={readIds.has(item.id)}
              onToggleBookmark={handleToggleBookmark}
              onToggleRead={handleToggleRead}
            />
          ) : (
            <div className="empty-state">
              <div>未找到对应的 HN 条目。</div>
              <Link to="/" className="act-btn" style={{ marginTop: '12px' }}>
                返回首页
              </Link>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
