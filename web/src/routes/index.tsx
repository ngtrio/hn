import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DeepSheet } from '~/components/DeepSheet'
import { Masthead } from '~/components/Masthead'
import { WireList } from '~/components/WireList'
import { useReaderState } from '~/lib/local-state'
import { fetchFeedList } from '~/lib/server-fns'
import type { ChannelFilter, FeedItem, FeedListResult, SortMode } from '~/lib/types'

const PAGE_SIZE = 40

interface HomeSearchParams {
  type?: ChannelFilter
  cat?: string
  tag?: string
  sort?: SortMode
  date?: string
  post?: string
}

export const Route = createFileRoute('/')({
  validateSearch: (s: Record<string, unknown>): HomeSearchParams => {
    const legacyDeep = s.deep === true || s.deep === '1' || s.deep === 'true'
    const type: ChannelFilter | undefined =
      s.type === 'show_hn' || s.type === 'ask_hn' || s.type === 'deep'
        ? s.type
        : legacyDeep
          ? 'deep'
          : undefined
    return {
      type,
      cat: typeof s.cat === 'string' && s.cat !== 'all' ? s.cat : undefined,
      tag: typeof s.tag === 'string' && s.tag.trim() ? s.tag.trim() : undefined,
      sort: s.sort === 'score' || s.sort === 'comments' || s.sort === 'latest' ? s.sort : undefined,
      date: typeof s.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.date) ? s.date : undefined,
      post: typeof s.post === 'string' && s.post.trim() ? s.post.trim() : undefined,
    }
  },
  loaderDeps: ({ search }) => ({
    type: search.type, cat: search.cat, tag: search.tag, sort: search.sort, date: search.date,
  }),
  loader: ({ deps }) => fetchFeedList({ data: { ...deps, type: deps.type ?? 'all', sort: deps.sort ?? 'latest', limit: PAGE_SIZE } }),
  component: HomeReader,
})

function HomeReader() {
  const data = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: '/' })
  const { prefs, updatePrefs, toggleTheme, readIds, markRead, toggleRead } = useReaderState()

  const [mobileReading, setMobileReading] = useState(Boolean(search.post))
  const [scrollSignal, setScrollSignal] = useState<{ id: string; seq: number } | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(search.post ?? data.items[0]?.id ?? null)
  const [pages, setPages] = useState<{ base: FeedListResult; extra: FeedItem[]; nextCursor: string | null }>(() => ({
    base: data,
    extra: [],
    nextCursor: data.nextCursor,
  }))
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState(false)
  const [patchedItems, setPatchedItems] = useState<Record<string, FeedItem>>({})
  const loadSeqRef = useRef(0)

  const extraItems = pages.base === data ? pages.extra : []
  const nextCursor = pages.base === data ? pages.nextCursor : data.nextCursor
  const allItems = useMemo(() => {
    const raw = extraItems.length ? [...data.items, ...extraItems] : data.items
    return Object.keys(patchedItems).length ? raw.map((it) => patchedItems[it.id] ?? it) : raw
  }, [data.items, extraItems, patchedItems])

  useEffect(() => {
    loadSeqRef.current += 1
    setLoadingMore(false)
    setLoadMoreError(false)
  }, [data])

  useEffect(() => {
    if (search.post) setSelectedId(search.post)
  }, [search.post])

  const isDeep = search.type === 'deep'
  const visibleItems = useMemo(
    () => (isDeep ? allItems : allItems.filter((i) => !prefs.hideRead || !readIds.has(i.id) || i.id === selectedId)),
    [allItems, isDeep, prefs.hideRead, readIds, selectedId],
  )
  const activeItem = useMemo(
    () => (visibleItems.length ? visibleItems.find((i) => i.id === selectedId) ?? visibleItems[0] : null),
    [visibleItems, selectedId],
  )

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return
    const seq = ++loadSeqRef.current
    setLoadingMore(true)
    setLoadMoreError(false)
    try {
      const res = await fetchFeedList({
        data: {
          type: search.type ?? 'all',
          cat: search.cat,
          tag: search.tag,
          sort: search.sort ?? 'latest',
          date: search.date,
          cursor: nextCursor,
          limit: PAGE_SIZE,
        },
      })
      if (seq !== loadSeqRef.current) return
      setPages((prev) => {
        const prevExtra = prev.base === data ? prev.extra : []
        const seen = new Set([...data.items.map((i) => i.id), ...prevExtra.map((i) => i.id)])
        const appended = res.items.filter((i) => !seen.has(i.id))
        return { base: data, extra: [...prevExtra, ...appended], nextCursor: res.nextCursor }
      })
    } catch {
      if (seq === loadSeqRef.current) setLoadMoreError(true)
    } finally {
      if (seq === loadSeqRef.current) setLoadingMore(false)
    }
  }, [data, loadingMore, nextCursor, search.cat, search.date, search.sort, search.tag, search.type])

  const patchSearch = (patch: Partial<HomeSearchParams>) => navigate({ search: (prev) => ({ ...prev, ...patch }) })

  const selectItem = useCallback(
    (item: FeedItem, scrollIntoView = false) => {
      setSelectedId(item.id)
      setMobileReading(true)
      if (!isDeep) markRead(item.id)
      if (scrollIntoView) setScrollSignal((p) => ({ id: item.id, seq: (p?.seq ?? 0) + 1 }))
      navigate({ search: (prev) => ({ ...prev, post: item.id }), replace: true })
    },
    [isDeep, markRead, navigate],
  )

  const resetAll = () => {
    updatePrefs({ hideRead: false })
    setMobileReading(false)
    navigate({ search: {} })
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null
      if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable) return
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || !visibleItems.length) return

      const curIdx = activeItem ? visibleItems.findIndex((i) => i.id === activeItem.id) : 0
      if (e.key === 'j' || e.key === 'k') {
        if (e.key === 'j' && curIdx >= visibleItems.length - 1) {
          if (nextCursor && !loadingMore) void loadMore()
          return
        }
        const next = visibleItems[Math.max(0, Math.min(visibleItems.length - 1, curIdx + (e.key === 'j' ? 1 : -1)))]
        if (next) selectItem(next, true)
      } else if (e.key === 'u' && activeItem && !isDeep) toggleRead(activeItem)
      else if (e.key === 'o' && activeItem?.url) window.open(activeItem.url, '_blank', 'noopener,noreferrer')
      else if (e.key === 'c' && activeItem) window.open(activeItem.discussion_url, '_blank', 'noopener,noreferrer')
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [visibleItems, activeItem, isDeep, selectItem, toggleRead, nextCursor, loadingMore, loadMore])

  return (
    <div className="shell-c2c">
      <Masthead
        hnType={search.type ?? 'all'}
        theme={prefs.theme}
        onSelectType={(type) => patchSearch({ type: type === 'all' ? undefined : type, post: undefined })}
        onToggleTheme={toggleTheme}
        onResetAll={resetAll}
      />

      <div className="c2c-body">
        <div className={`c2c-split ${mobileReading ? 'mobile-reading' : ''}`}>
          <WireList
            items={visibleItems}
            selectedId={activeItem?.id ?? null}
            scrollSignal={scrollSignal}
            filter={search}
            isDeep={isDeep}
            prefs={prefs}
            readIds={readIds}
            hasMore={Boolean(nextCursor)}
            loadingMore={loadingMore}
            loadMoreError={loadMoreError}
            onSelect={(item) => selectItem(item, false)}
            onFilter={patchSearch}
            onUpdatePrefs={updatePrefs}
            onLoadMore={() => void loadMore()}
            onResetFilters={resetAll}
          />
          <DeepSheet
            item={activeItem}
            activeTag={search.tag ?? null}
            isRead={activeItem ? readIds.has(activeItem.id) : false}
            hideReadToggle={isDeep}
            showEn={prefs.showEn}
            onToggleRead={toggleRead}
            onToggleShowEn={() => updatePrefs({ showEn: !prefs.showEn })}
            onSelectTag={(tag) => patchSearch({ tag: search.tag?.toLowerCase() === tag.toLowerCase() ? undefined : tag, post: undefined })}
            onMobileBack={() => setMobileReading(false)}
            onItemUpdated={(fresh) => setPatchedItems((prev) => ({ ...prev, [fresh.id]: fresh }))}
          />
        </div>
      </div>
    </div>
  )
}
