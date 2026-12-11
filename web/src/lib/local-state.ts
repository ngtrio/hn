import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FeedItem } from './types'

export interface BookmarkSnapshot {
  id: string
  title_zh: string
  url: string | null
  saved_at: string
}

export interface ReaderPrefs {
  theme: 'light' | 'dark'
  wireDensity: 'rich' | 'compact'
  hideRead: boolean
}

const KEYS = { read: 'hnfeed:v1:read', bookmarks: 'hnfeed:v1:bookmarks', prefs: 'hnfeed:v1:prefs' }
const DEFAULT_PREFS: ReaderPrefs = { theme: 'light', wireDensity: 'rich', hideRead: false }

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {}
}

export function useReaderState(autoMarkReadId?: string | null) {
  const [prefs, setPrefs] = useState<ReaderPrefs>(DEFAULT_PREFS)
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set())
  const [bookmarks, setBookmarks] = useState<Map<string, BookmarkSnapshot>>(() => new Map())

  useEffect(() => {
    const saved = readJson<Partial<ReaderPrefs> | null>(KEYS.prefs, null)
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches
    const nextPrefs: ReaderPrefs = {
      theme: saved?.theme ? (saved.theme === 'dark' ? 'dark' : 'light') : prefersDark ? 'dark' : 'light',
      wireDensity: saved?.wireDensity === 'compact' ? 'compact' : 'rich',
      hideRead: Boolean(saved?.hideRead),
    }
    setPrefs(nextPrefs)
    document.documentElement.setAttribute('data-theme', nextPrefs.theme)

    const reads = new Set(readJson<string[]>(KEYS.read, []))
    if (autoMarkReadId && !reads.has(autoMarkReadId)) {
      reads.add(autoMarkReadId)
      const arr = Array.from(reads)
      writeJson(KEYS.read, arr.length > 2000 ? arr.slice(-2000) : arr)
    }
    setReadIds(reads)

    const bms = readJson<BookmarkSnapshot[]>(KEYS.bookmarks, [])
    setBookmarks(new Map(Array.isArray(bms) ? bms.map((b) => [b.id, b]) : []))
  }, [autoMarkReadId])

  const updatePrefs = useCallback((patch: Partial<ReaderPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch }
      writeJson(KEYS.prefs, next)
      document.documentElement.setAttribute('data-theme', next.theme)
      return next
    })
  }, [])

  const markRead = useCallback((id: string) => {
    setReadIds((prev) => {
      if (prev.has(id)) return prev
      const next = new Set(prev).add(id)
      const arr = Array.from(next)
      writeJson(KEYS.read, arr.length > 2000 ? arr.slice(-2000) : arr)
      return next
    })
  }, [])

  const toggleRead = useCallback((item: FeedItem) => {
    setReadIds((prev) => {
      const next = new Set(prev)
      if (next.has(item.id)) next.delete(item.id)
      else next.add(item.id)
      const arr = Array.from(next)
      writeJson(KEYS.read, arr.length > 2000 ? arr.slice(-2000) : arr)
      return next
    })
  }, [])

  const toggleBookmark = useCallback((item: FeedItem) => {
    setBookmarks((prev) => {
      const next = new Map(prev)
      if (next.has(item.id)) next.delete(item.id)
      else next.set(item.id, { id: item.id, title_zh: item.title_zh, url: item.url, saved_at: new Date().toISOString() })
      writeJson(KEYS.bookmarks, Array.from(next.values()))
      return next
    })
  }, [])

  const bookmarkIds = useMemo(() => new Set(bookmarks.keys()), [bookmarks])

  return { prefs, updatePrefs, readIds, markRead, toggleRead, bookmarks, bookmarkIds, toggleBookmark }
}
