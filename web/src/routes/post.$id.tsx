import { Link, createFileRoute } from '@tanstack/react-router'
import { DeepSheet } from '~/components/DeepSheet'
import { SubpageMasthead } from '~/components/Masthead'
import { useReaderState } from '~/lib/local-state'
import { fetchItemById } from '~/lib/server-fns'

export const Route = createFileRoute('/post/$id')({
  loader: ({ params }) => fetchItemById({ data: { id: decodeURIComponent(params.id) } }),
  head: ({ loaderData }) => ({
    meta: loaderData
      ? [
          { title: `${loaderData.title_zh} — HN 深度电讯` },
          { name: 'description', content: loaderData.tldr_zh },
          { property: 'og:title', content: loaderData.title_zh },
          { property: 'og:description', content: loaderData.tldr_zh },
          { property: 'og:type', content: 'article' },
        ]
      : [{ title: '条目未找到 — HN 深度电讯' }],
  }),
  component: PostDetailPage,
})

function PostDetailPage() {
  const item = Route.useLoaderData()
  const { prefs, updatePrefs, readIds, toggleRead, bookmarkIds, toggleBookmark } = useReaderState(item?.id)

  return (
    <div className="shell-page">
      <SubpageMasthead
        backLabel="← 返回双栏电讯流"
        theme={prefs.theme}
        onToggleTheme={() => updatePrefs({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })}
        rightExtra={<Link to="/stats" className="nav-btn">状态</Link>}
      />
      <div className="c2c-single">
        <div className="c2c-single-inner">
          {item ? (
            <DeepSheet
              item={item}
              standalone
              isBookmarked={bookmarkIds.has(item.id)}
              isRead={readIds.has(item.id)}
              onToggleBookmark={toggleBookmark}
              onToggleRead={toggleRead}
            />
          ) : (
            <div className="empty-state">
              <div>未找到对应的 HN 条目。</div>
              <Link to="/" className="act-btn" style={{ marginTop: '12px' }}>返回首页</Link>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
