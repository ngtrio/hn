import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { CommandSearch } from '~/components/CommandSearch'
import { DeepSheet } from '~/components/DeepSheet'
import { Masthead } from '~/components/Masthead'
import { WireList } from '~/components/WireList'
import { useReaderState } from '~/lib/local-state'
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
  validateSearch: (s: Record<string, unknown>): HomeSearchParams => ({
    type: s.type === 'show_hn' || s.type === 'ask_hn' ? s.type : undefined,
    cat: typeof s.cat === 'string' && s.cat !== 'all' ? s.cat : undefined,
    tag: typeof s.tag === 'string' && s.tag.trim() ? s.tag.trim() : undefined,
    sort: s.sort === 'score' || s.sort === 'comments' || s.sort === 'latest' ? s.sort : undefined,
    date: typeof s.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.date) ? s.date : undefined,
    q: typeof s.q === 'string' && s.q.trim() ? s.q.trim() : undefined,
    post: typeof s.post === 'string' && s.post.trim() ? s.post.trim() : undefined,
  }),
  loaderDeps: ({ search }) => ({
    type: search.type, cat: search.cat, tag: search.tag, sort: search.sort, date: search.date, q: search.q,
  }),
  loader: ({ deps }) => fetchFeedList({ data: { ...deps, type: deps.type ?? 'all', sort: deps.sort ?? 'latest', limit: 120 } }),
  component: HomeReader,
})

function HomeReader() {
  const data = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: '/' })
  const { prefs, updatePrefs, readIds, markRead, toggleRead, bookmarks, bookmarkIds, toggleBookmark } = useReaderState()

  const [onlyBookmarks, setOnlyBookmarks] = useState(false)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [cmdOpen, setCmdOpen] = useState(false)
  const [mobileReading, setMobileReading] = useState(Boolean(search.post))
  const [scrollSignal, setScrollSignal] = useState<{ id: string; seq: number } | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(search.post ?? data.items[0]?.id ?? null)

  useEffect(() => {
    if (search.post) setSelectedId(search.post)
  }, [search.post])

  const visibleItems = useMemo(
    () => data.items.filter((i) => (!onlyBookmarks || bookmarkIds.has(i.id)) && (!prefs.hideRead || !readIds.has(i.id) || i.id === selectedId)),
    [data.items, onlyBookmarks, bookmarkIds, prefs.hideRead, readIds, selectedId],
  )
  const activeItem = useMemo(
    () => (visibleItems.length ? visibleItems.find((i) => i.id === selectedId) ?? visibleItems[0] : null),
    [visibleItems, selectedId],
  )

  const patchSearch = (patch: Partial<HomeSearchParams>, clearBookmarks = false) => {
    if (clearBookmarks) setOnlyBookmarks(false)
    navigate({ search: (prev) => ({ ...prev, ...patch }) })
  }

  const selectItem = useCallback(
    (item: FeedItem, scrollIntoView = false) => {
      setSelectedId(item.id)
      setMobileReading(true)
      markRead(item.id)
      if (scrollIntoView) setScrollSignal((p) => ({ id: item.id, seq: (p?.seq ?? 0) + 1 }))
      navigate({ search: (prev) => ({ ...prev, post: item.id }), replace: true })
    },
    [markRead, navigate],
  )

  const resetAll = () => {
    setOnlyBookmarks(false)
    updatePrefs({ hideRead: false })
    setMobileReading(false)
    navigate({ search: {} })
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault(); setCmdOpen((v) => !v); setPopoverOpen(false); return
      }
      if (e.key === 'Escape') {
        if (cmdOpen) { setCmdOpen(false); return }
        if (popoverOpen) { setPopoverOpen(false); return }
      }
      if (cmdOpen) return

      const el = document.activeElement as HTMLElement | null
      if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable) return
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return

      if (e.key === '/') { e.preventDefault(); setCmdOpen(true); setPopoverOpen(false); return }
      if (!visibleItems.length) return
      const curIdx = activeItem ? visibleItems.findIndex((i) => i.id === activeItem.id) : 0

      if (e.key === 'j' || e.key === 'k') {
        const next = visibleItems[Math.max(0, Math.min(visibleItems.length - 1, curIdx + (e.key === 'j' ? 1 : -1)))]
        if (next) selectItem(next, true)
      } else if (e.key === 'b' && activeItem) toggleBookmark(activeItem)
      else if (e.key === 'u' && activeItem) toggleRead(activeItem)
      else if (e.key === 'o' && activeItem?.url) window.open(activeItem.url, '_blank', 'noopener,noreferrer')
      else if (e.key === 'c' && activeItem) window.open(activeItem.discussion_url, '_blank', 'noopener,noreferrer')
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [cmdOpen, popoverOpen, visibleItems, activeItem, selectItem, toggleBookmark, toggleRead])

  const activeIndex = activeItem ? visibleItems.findIndex((i) => i.id === activeItem.id) + 1 : 0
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
        onSelectType={(type) => patchSearch({ type: type === 'all' ? undefined : type, post: undefined }, true)}
        onSelectCategory={(cat) => patchSearch({ cat: cat === 'all' ? undefined : cat, post: undefined }, true)}
        onClearTag={() => patchSearch({ tag: undefined, post: undefined })}
        onToggleBookmarks={() => setOnlyBookmarks((v) => { if (!v) navigate({ search: {} }); return !v })}
        onToggleHideRead={() => updatePrefs({ hideRead: !prefs.hideRead })}
        onSelectSort={(sort) => patchSearch({ sort: sort === 'latest' ? undefined : sort })}
        onOpenSearch={() => { setPopoverOpen(false); setCmdOpen(true) }}
        onToggleDensity={() => updatePrefs({ wireDensity: prefs.wireDensity === 'rich' ? 'compact' : 'rich' })}
        onToggleTheme={() => updatePrefs({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })}
        onResetAll={resetAll}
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
            onResetFilters={resetAll}
          />
          <DeepSheet
            item={activeItem}
            activeTag={search.tag ?? null}
            isBookmarked={activeItem ? bookmarkIds.has(activeItem.id) : false}
            isRead={activeItem ? readIds.has(activeItem.id) : false}
            onToggleBookmark={toggleBookmark}
            onToggleRead={toggleRead}
            onSelectTag={(tag) => patchSearch({ tag: search.tag?.toLowerCase() === tag.toLowerCase() ? undefined : tag, post: undefined }, true)}
            onMobileBack={() => setMobileReading(false)}
          />
        </div>
      </div>

      <CommandSearch
        open={cmdOpen}
        initialItems={data.items}
        onClose={() => setCmdOpen(false)}
        onPick={(item) => {
          setCmdOpen(false); setOnlyBookmarks(false); setSelectedId(item.id); setMobileReading(true); markRead(item.id)
          setScrollSignal((p) => ({ id: item.id, seq: (p?.seq ?? 0) + 1 }))
          navigate({ search: { post: item.id } })
        }}
      />
    </div>
  )
}
