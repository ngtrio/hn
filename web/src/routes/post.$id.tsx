import { Link, createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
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
  const loaderItem = Route.useLoaderData()
  const [overrideItem, setOverrideItem] = useState<typeof loaderItem>(null)
  const item = overrideItem && overrideItem.id === loaderItem?.id ? overrideItem : loaderItem
  const { prefs, updatePrefs, toggleTheme, readIds, toggleRead } = useReaderState(item?.id)

  return (
    <div className="shell-page">
      <SubpageMasthead backLabel="← 返回双栏电讯流" theme={prefs.theme} onToggleTheme={toggleTheme} showStatsLink />
      <div className="c2c-single">
        <div className="c2c-single-inner">
          {item ? (
            <DeepSheet
              item={item}
              standalone
              isRead={readIds.has(item.id)}
              showEn={prefs.showEn}
              onToggleRead={toggleRead}
              onToggleShowEn={() => updatePrefs({ showEn: !prefs.showEn })}
              onItemUpdated={setOverrideItem}
            />
          ) : (
            <div className="empty-state">
              <div>未找到对应的 HN 条目。</div>
              <div className="empty-actions"><Link to="/" className="act-btn">返回首页</Link></div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
