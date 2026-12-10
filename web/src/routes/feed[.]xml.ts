import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { listItems } from '~/lib/db'
import { buildAtomFeed } from '~/lib/feeds'

export const Route = createFileRoute('/feed.xml')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url)
        const typeParam = url.searchParams.get('type')
        const type =
          typeParam === 'show_hn' || typeParam === 'ask_hn' ? typeParam : 'all'
        const cat = url.searchParams.get('cat') ?? undefined
        const tag = url.searchParams.get('tag') ?? undefined

        const { items } = await listItems(env.DB, { type, cat, tag, limit: 50 })
        const siteUrl = env.SITE_URL || `${url.protocol}//${url.host}`
        const xml = buildAtomFeed(items, siteUrl)

        return new Response(xml, {
          status: 200,
          headers: {
            'Content-Type': 'application/atom+xml; charset=utf-8',
            'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
          },
        })
      },
    },
  },
})
