import { Link, createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { DeepSheet } from '~/components/DeepSheet'
import { SubpageMasthead } from '~/components/Masthead'
import { useReaderState } from '~/lib/local-state'
import { fetchItemById } from '~/lib/server-fns'
import { toItemId } from '~/lib/types'

export const Route = createFileRoute('/post/$id')({
  loader: ({ params }) => fetchItemById({ data: { id: toItemId(params.id) } }),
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
  const { prefs, updatePrefs, toggleTheme, readIds, toggleRead } = useReaderState(item?.id)
  const [sheetScrollTopSeq, setSheetScrollTopSeq] = useState(0)

  useEffect(() => {
    if (!item) return
    const onKeyDown = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null
      if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      if (e.key === 't') setSheetScrollTopSeq((n) => n + 1)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [item])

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
              scrollTopSignal={sheetScrollTopSeq}
              onToggleRead={toggleRead}
              onToggleShowEn={() => updatePrefs({ showEn: !prefs.showEn })}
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
