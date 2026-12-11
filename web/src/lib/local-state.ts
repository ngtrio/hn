import { useCallback, useEffect, useState } from 'react'
import type { FeedItem } from './types'

export interface ReaderPrefs {
  theme: 'light' | 'dark'
  wireDensity: 'rich' | 'compact'
  hideRead: boolean
  showEn: boolean
}

const KEYS = { read: 'hnfeed:v1:read', prefs: 'hnfeed:v1:prefs' }
const DEFAULT_PREFS: ReaderPrefs = { theme: 'light', wireDensity: 'rich', hideRead: false, showEn: true }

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

  useEffect(() => {
    const saved = readJson<Partial<ReaderPrefs> | null>(KEYS.prefs, null)
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches
    const nextPrefs: ReaderPrefs = {
      theme: saved?.theme ? (saved.theme === 'dark' ? 'dark' : 'light') : prefersDark ? 'dark' : 'light',
      wireDensity: saved?.wireDensity === 'compact' ? 'compact' : 'rich',
      hideRead: Boolean(saved?.hideRead),
      showEn: saved?.showEn !== false,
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

  return { prefs, updatePrefs, readIds, markRead, toggleRead }
}
