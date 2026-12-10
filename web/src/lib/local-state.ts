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

const READ_KEY = 'hnfeed:v1:read'
const BOOKMARKS_KEY = 'hnfeed:v1:bookmarks'
const PREFS_KEY = 'hnfeed:v1:prefs'
const MAX_READ_IDS = 2000

const DEFAULT_PREFS: ReaderPrefs = {
  theme: 'light',
  wireDensity: 'rich',
  hideRead: false,
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
}

export function loadReadIds(): Set<string> {
  if (!isBrowser()) return new Set()
  try {
    const raw = window.localStorage.getItem(READ_KEY)
    const parsed = raw ? (JSON.parse(raw) as string[]) : []
    return new Set(Array.isArray(parsed) ? parsed : [])
  } catch {
    return new Set()
  }
}

export function saveReadIds(ids: Set<string>): void {
  if (!isBrowser()) return
  try {
    const arr = Array.from(ids)
    const trimmed = arr.length > MAX_READ_IDS ? arr.slice(arr.length - MAX_READ_IDS) : arr
    window.localStorage.setItem(READ_KEY, JSON.stringify(trimmed))
  } catch {
    // ignore quota errors
  }
}

export function loadBookmarks(): Map<string, BookmarkSnapshot> {
  if (!isBrowser()) return new Map()
  try {
    const raw = window.localStorage.getItem(BOOKMARKS_KEY)
    const parsed = raw ? (JSON.parse(raw) as BookmarkSnapshot[]) : []
    if (!Array.isArray(parsed)) return new Map()
    return new Map(parsed.map((b) => [b.id, b]))
  } catch {
    return new Map()
  }
}

export function saveBookmarks(map: Map<string, BookmarkSnapshot>): void {
  if (!isBrowser()) return
  try {
    window.localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(Array.from(map.values())))
  } catch {
    // ignore quota errors
  }
}

export function loadPrefs(): ReaderPrefs {
  if (!isBrowser()) return DEFAULT_PREFS
  try {
    const raw = window.localStorage.getItem(PREFS_KEY)
    if (!raw) {
      const prefersDark =
        window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
      return { ...DEFAULT_PREFS, theme: prefersDark ? 'dark' : 'light' }
    }
    const parsed = JSON.parse(raw) as Partial<ReaderPrefs>
    return {
      theme: parsed.theme === 'dark' ? 'dark' : 'light',
      wireDensity: parsed.wireDensity === 'compact' ? 'compact' : 'rich',
      hideRead: Boolean(parsed.hideRead),
    }
  } catch {
    return DEFAULT_PREFS
  }
}

export function savePrefs(prefs: ReaderPrefs): void {
  if (!isBrowser()) return
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    document.documentElement.setAttribute('data-theme', prefs.theme)
  } catch {
    // ignore storage errors
  }
}
