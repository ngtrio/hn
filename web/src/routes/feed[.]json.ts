import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { listItems } from '~/lib/db'
import { buildJsonFeed } from '~/lib/feeds'

export const Route = createFileRoute('/feed.json')({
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
        const feed = buildJsonFeed(items, siteUrl)

        return new Response(JSON.stringify(feed, null, 2), {
          status: 200,
          headers: {
            'Content-Type': 'application/feed+json; charset=utf-8',
            'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
          },
        })
      },
    },
  },
})
