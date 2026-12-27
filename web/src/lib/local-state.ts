import { useCallback, useEffect, useState, type RefObject } from 'react'
import type { FeedItem } from './types'

export interface ReaderPrefs {
  theme: 'light' | 'dark'
  wireDensity: 'rich' | 'compact'
  hideRead: boolean
  showEn: boolean
}

const KEYS = { read: 'hnfeed:v1:read', prefs: 'hnfeed:v1:prefs', adminToken: 'hnfeed:v1:admin_token' }
const ADMIN_AUTH_EVENT = 'hnfeed:admin-auth'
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
  try { localStorage.setItem(key, JSON.stringify(value)) } catch {}
}

export async function adminFetch<T extends object>(
  token: string,
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; data: Partial<T> & { error?: string } }> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const data = (await res.json().catch(() => ({}))) as Partial<T> & { error?: string }
  return { ok: res.ok, status: res.status, data }
}

function readAdminToken(): string | null {
  if (typeof window === 'undefined') return null
  try { return localStorage.getItem(KEYS.adminToken)?.trim() || null } catch { return null }
}

function writeAdminToken(token: string | null): void {
  if (typeof window === 'undefined') return
  try {
    const clean = token?.trim() || null
    if (clean) localStorage.setItem(KEYS.adminToken, clean)
    else localStorage.removeItem(KEYS.adminToken)
    window.dispatchEvent(new CustomEvent(ADMIN_AUTH_EVENT))
  } catch {}
}

let adminHydrated = false

export function useAdminToken(): [string | null, (token: string | null) => void, boolean] {
  const [token, setTokenState] = useState<string | null>(() => (adminHydrated ? readAdminToken() : null))
  const [ready, setReady] = useState<boolean>(() => adminHydrated)

  useEffect(() => {
    adminHydrated = true
    const sync = () => { setTokenState(readAdminToken()); setReady(true) }
    sync()
    window.addEventListener(ADMIN_AUTH_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(ADMIN_AUTH_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  const setToken = useCallback((next: string | null) => {
    const clean = next?.trim() || null
    writeAdminToken(clean)
    setTokenState(clean)
    setReady(true)
  }, [])

  return [token, setToken, ready]
}

function persistReadIds(set: Set<string>): void {
  const arr = Array.from(set)
  writeJson(KEYS.read, arr.length > 2000 ? arr.slice(-2000) : arr)
}

export function scrollToTop(target: HTMLElement | Window | null): void {
  if (!target) return
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  target.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
}

export function useDismiss(open: boolean, ref: RefObject<HTMLElement | null>, onClose: () => void): void {
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, ref, onClose])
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
      persistReadIds(reads)
    }
    setReadIds(reads)
  }, [autoMarkReadId])

  const updatePrefs = useCallback((patch: Partial<ReaderPrefs> | ((prev: ReaderPrefs) => Partial<ReaderPrefs>)) => {
    setPrefs((prev) => {
      const next = { ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) }
      writeJson(KEYS.prefs, next)
      document.documentElement.setAttribute('data-theme', next.theme)
      return next
    })
  }, [])

  const toggleTheme = useCallback(
    () => updatePrefs((p) => ({ theme: p.theme === 'dark' ? 'light' : 'dark' })),
    [updatePrefs],
  )

  const mutateRead = useCallback((id: string, toggle: boolean) => {
    setReadIds((prev) => {
      if (!toggle && prev.has(id)) return prev
      const next = new Set(prev)
      if (toggle && next.has(id)) next.delete(id)
      else next.add(id)
      persistReadIds(next)
      return next
    })
  }, [])

  const markRead = useCallback((id: string) => mutateRead(id, false), [mutateRead])
  const toggleRead = useCallback((item: FeedItem) => mutateRead(item.id, true), [mutateRead])

  return { prefs, updatePrefs, toggleTheme, readIds, markRead, toggleRead }
}
