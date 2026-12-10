import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { CommandSearch } from '~/components/CommandSearch'
import { DeepSheet } from '~/components/DeepSheet'
import { Masthead } from '~/components/Masthead'
import { WireList } from '~/components/WireList'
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
import { fetchFeedList } from '~/lib/server-fns'
import type { FeedItem, SortMode } from '~/lib/types'

interface HomeSearchParams {
  type?: 'all' | 'show_hn' | 'ask_hn'
  cat?: string
  tag?: string
  sort?: SortMode
  date?: string
  q?: string
  post?: string
}

export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>): HomeSearchParams => {
    const type =
      search.type === 'show_hn' || search.type === 'ask_hn' ? search.type : undefined
    const sort: SortMode | undefined =
      search.sort === 'score' || search.sort === 'comments' || search.sort === 'latest'
        ? search.sort
        : undefined
    return {
      type,
      cat: typeof search.cat === 'string' && search.cat !== 'all' ? search.cat : undefined,
      tag: typeof search.tag === 'string' && search.tag.trim() ? search.tag.trim() : undefined,
      sort,
      date:
        typeof search.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(search.date)
          ? search.date
          : undefined,
      q: typeof search.q === 'string' && search.q.trim() ? search.q.trim() : undefined,
      post: typeof search.post === 'string' && search.post.trim() ? search.post.trim() : undefined,
    }
  },
  loaderDeps: ({ search }) => ({
    type: search.type,
    cat: search.cat,
    tag: search.tag,
    sort: search.sort,
    date: search.date,
    q: search.q,
  }),
  loader: async ({ deps }) => {
    return fetchFeedList({
      data: {
        type: deps.type ?? 'all',
        cat: deps.cat,
        tag: deps.tag,
        sort: deps.sort ?? 'latest',
        date: deps.date,
        q: deps.q,
        limit: 120,
      },
    })
  },
  component: HomeReader,
})

function HomeReader() {
  const data = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: '/' })

  const [prefs, setPrefs] = useState<ReaderPrefs>({
    theme: 'light',
    wireDensity: 'rich',
    hideRead: false,
  })
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set())
  const [bookmarks, setBookmarks] = useState<Map<string, BookmarkSnapshot>>(() => new Map())
  const [onlyBookmarks, setOnlyBookmarks] = useState(false)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [cmdOpen, setCmdOpen] = useState(false)
  const [mobileReading, setMobileReading] = useState(Boolean(search.post))
  const [scrollSignal, setScrollSignal] = useState<{ id: string; seq: number } | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(
    search.post ?? data.items[0]?.id ?? null,
  )

  useEffect(() => {
    const loadedPrefs = loadPrefs()
    setPrefs(loadedPrefs)
    document.documentElement.setAttribute('data-theme', loadedPrefs.theme)
    setReadIds(loadReadIds())
    setBookmarks(loadBookmarks())
  }, [])

  useEffect(() => {
    if (search.post) {
      setSelectedId(search.post)
    }
  }, [search.post])

  const bookmarkIds = useMemo(() => new Set(bookmarks.keys()), [bookmarks])

  const visibleItems = useMemo(() => {
    return data.items.filter((item) => {
      if (onlyBookmarks && !bookmarkIds.has(item.id)) return false
      if (prefs.hideRead && readIds.has(item.id) && item.id !== selectedId) return false
      return true
    })
  }, [data.items, onlyBookmarks, bookmarkIds, prefs.hideRead, readIds, selectedId])

  const activeItem = useMemo(() => {
    if (!visibleItems.length) return null
    return visibleItems.find((i) => i.id === selectedId) ?? visibleItems[0]
  }, [visibleItems, selectedId])

  const updatePrefs = useCallback((patch: Partial<ReaderPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch }
      savePrefs(next)
      return next
    })
  }, [])

  const markRead = useCallback((id: string) => {
    setReadIds((prev) => {
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      saveReadIds(next)
      return next
    })
  }, [])

  const toggleRead = useCallback((item: FeedItem) => {
    setReadIds((prev) => {
      const next = new Set(prev)
      if (next.has(item.id)) next.delete(item.id)
      else next.add(item.id)
      saveReadIds(next)
      return next
    })
  }, [])

  const toggleBookmark = useCallback((item: FeedItem) => {
    setBookmarks((prev) => {
      const next = new Map(prev)
      if (next.has(item.id)) {
        next.delete(item.id)
      } else {
        next.set(item.id, {
          id: item.id,
          title_zh: item.title_zh,
          url: item.url,
          saved_at: new Date().toISOString(),
        })
      }
      saveBookmarks(next)
      return next
    })
  }, [])

  const selectItem = useCallback(
    (item: FeedItem, scrollIntoView = false) => {
      setSelectedId(item.id)
      setMobileReading(true)
      markRead(item.id)
      if (scrollIntoView) {
        setScrollSignal((prev) => ({ id: item.id, seq: (prev?.seq ?? 0) + 1 }))
      }
      navigate({
        search: (prev) => ({ ...prev, post: item.id }),
        replace: true,
      })
    },
    [markRead, navigate],
  )

  const handleSelectType = (type: 'all' | 'show_hn' | 'ask_hn') => {
    setOnlyBookmarks(false)
    navigate({
      search: (prev) => ({
        ...prev,
        type: type === 'all' ? undefined : type,
        post: undefined,
      }),
    })
  }

  const handleSelectCategory = (cat: string) => {
    setOnlyBookmarks(false)
    navigate({
      search: (prev) => ({
        ...prev,
        cat: cat === 'all' ? undefined : cat,
        post: undefined,
      }),
    })
  }

  const handleSelectTag = (tag: string) => {
    setOnlyBookmarks(false)
    const nextTag = search.tag?.toLowerCase() === tag.toLowerCase() ? undefined : tag
    navigate({
      search: (prev) => ({
        ...prev,
        tag: nextTag,
        post: undefined,
      }),
    })
  }

  const handleSelectSort = (sort: SortMode) => {
    navigate({
      search: (prev) => ({
        ...prev,
        sort: sort === 'latest' ? undefined : sort,
      }),
    })
  }

  const handleResetAll = () => {
    setOnlyBookmarks(false)
    updatePrefs({ hideRead: false })
    setMobileReading(false)
    navigate({ search: {} })
  }

  const handlePickFromSearch = (item: FeedItem) => {
    setCmdOpen(false)
    setOnlyBookmarks(false)
    setSelectedId(item.id)
    setMobileReading(true)
    markRead(item.id)
    setScrollSignal((prev) => ({ id: item.id, seq: (prev?.seq ?? 0) + 1 }))
    navigate({ search: { post: item.id } })
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCmdOpen((v) => !v)
        setPopoverOpen(false)
        return
      }

      if (e.key === 'Escape') {
        if (cmdOpen) {
          setCmdOpen(false)
          return
        }
        if (popoverOpen) {
          setPopoverOpen(false)
          return
        }
      }

      if (cmdOpen) return

      const el = document.activeElement as HTMLElement | null
      const tagName = el?.tagName ?? ''
      if (tagName === 'INPUT' || tagName === 'TEXTAREA' || el?.isContentEditable) return
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return

      if (e.key === '/') {
        e.preventDefault()
        setCmdOpen(true)
        setPopoverOpen(false)
        return
      }

      if (!visibleItems.length) return
      const curIdx = activeItem ? visibleItems.findIndex((i) => i.id === activeItem.id) : 0

      if (e.key === 'j' || e.key === 'k') {
        const nextIdx = Math.max(
          0,
          Math.min(visibleItems.length - 1, curIdx + (e.key === 'j' ? 1 : -1)),
        )
        const target = visibleItems[nextIdx]
        if (target) selectItem(target, true)
      } else if (e.key === 'b' && activeItem) {
        toggleBookmark(activeItem)
      } else if (e.key === 'u' && activeItem) {
        toggleRead(activeItem)
      } else if (e.key === 'o' && activeItem?.url) {
        window.open(activeItem.url, '_blank', 'noopener,noreferrer')
      } else if (e.key === 'c' && activeItem) {
        window.open(activeItem.discussion_url, '_blank', 'noopener,noreferrer')
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [cmdOpen, popoverOpen, visibleItems, activeItem, selectItem, toggleBookmark, toggleRead])

  const activeIndex = activeItem
    ? visibleItems.findIndex((i) => i.id === activeItem.id) + 1
    : 0
  const posBadge = `${String(activeIndex).padStart(2, '0')} / ${String(visibleItems.length).padStart(2, '0')}`

  return (
    <div className="shell-c2c">
      <Masthead
        hnType={search.type ?? 'all'}
        category={search.cat ?? 'all'}
        tag={search.tag ?? null}
        sort={search.sort ?? 'latest'}
        onlyBookmarks={onlyBookmarks}
        hideRead={prefs.hideRead}
        wireDensity={prefs.wireDensity}
        theme={prefs.theme}
        popoverOpen={popoverOpen}
        setPopoverOpen={setPopoverOpen}
        categoryCounts={data.categoryCounts}
        typeCounts={data.typeCounts}
        bookmarkCount={bookmarks.size}
        posBadge={posBadge}
        onSelectType={handleSelectType}
        onSelectCategory={handleSelectCategory}
        onClearTag={() =>
          navigate({ search: (prev) => ({ ...prev, tag: undefined, post: undefined }) })
        }
        onToggleBookmarks={() => {
          setOnlyBookmarks((v) => {
            const next = !v
            if (next) {
              navigate({ search: {} })
            }
            return next
          })
        }}
        onToggleHideRead={() => updatePrefs({ hideRead: !prefs.hideRead })}
        onSelectSort={handleSelectSort}
        onOpenSearch={() => {
          setPopoverOpen(false)
          setCmdOpen(true)
        }}
        onToggleDensity={() =>
          updatePrefs({ wireDensity: prefs.wireDensity === 'rich' ? 'compact' : 'rich' })
        }
        onToggleTheme={() =>
          updatePrefs({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })
        }
        onResetAll={handleResetAll}
      />

      <div className="c2c-body">
        <div className={`c2c-split ${mobileReading ? 'mobile-reading' : ''}`}>
          <WireList
            items={visibleItems}
            selectedId={activeItem?.id ?? null}
            scrollSignal={scrollSignal}
            sort={search.sort ?? 'latest'}
            wireDensity={prefs.wireDensity}
            readIds={readIds}
            bookmarkIds={bookmarkIds}
            onSelect={(item) => selectItem(item, false)}
            onToggleBookmark={toggleBookmark}
            onResetFilters={handleResetAll}
          />

          <DeepSheet
            item={activeItem}
            activeTag={search.tag ?? null}
            isBookmarked={activeItem ? bookmarkIds.has(activeItem.id) : false}
            isRead={activeItem ? readIds.has(activeItem.id) : false}
            onToggleBookmark={toggleBookmark}
            onToggleRead={toggleRead}
            onSelectTag={handleSelectTag}
            onMobileBack={() => setMobileReading(false)}
          />
        </div>
      </div>

      <CommandSearch
        open={cmdOpen}
        initialItems={data.items}
        onClose={() => setCmdOpen(false)}
        onPick={handlePickFromSearch}
      />
    </div>
  )
}
